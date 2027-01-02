"""Daily scan orchestration: the six phases of Section 3.3.

  1 LinkedIn company scans     4 Career-portal (ATS) checks
  2 LinkedIn skill searches    5 Deduplication, enrichment and ranking
  3 Naukri.com                 6 Scoring, top-10 digest and publication
"""
from __future__ import annotations

import argparse
import glob
import gzip
import json
import os
import re
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit

from . import ats, linkedin, naukri
from .common import (CONFIG, DATA, STATE, Budget, Http, age_hours, iso, load_json, norm, norm_company, norm_title,
                     norm_url, now_utc, parse_iso, posted_estimate, save_json, stable_id)
from .descriptions import save_descriptions
from .scoring import Scorer

PRECISION_RANK = {"hour": 3, "day": 2, "coarse": 1, "updated": 0, None: -1}
ARCHIVE = STATE / "archive.json"
WORKDAY_LOCAL = STATE / "workday_local.json.gz"  # written by scanner.workday_local on the owner's computer


IDS_RULE = 2  # bump to re-resolve LinkedIn company ids after the matching rule changes

class Scan:
    def __init__(self, args):
        self.args = args
        self.employers = load_json(CONFIG / "gcc_employers.json") or load_json(CONFIG / "employers.json")
        self.scoring = load_json(CONFIG / "scoring.json")
        self.search = load_json(CONFIG / "search.json")
        self.scorer = Scorer(self.scoring, self.employers)
        self.archive = load_json(ARCHIVE, {}) or {}
        self.archive.setdefault("jobs", {})
        self.archive.setdefault("sources", {})
        self.archive.setdefault("learned", {})
        self.archive.setdefault("history", [])
        for job in self.archive["jobs"].values():
            # First scan only: company scans matched on keywords alone, so one listing was credited to dozens of
            # employers' queries. Those credits are wrong; drop them.
            for src in job.get("sources", {}).values():
                company_runs = [v for v in src.get("via", []) if v.startswith("C")]
                if len(company_runs) > 10:
                    src["via"] = [v for v in src["via"] if not v.startswith("C")]
        self.started = now_utc()
        self.phases, self.queries, self.ats_status = [], [], {}
        self.observations = []
        self.sources = {}
        self.funnel = {}
        self.windows = self.scoring["windows"]
        self.li_http = Http(
            min_gap=float(os.environ.get("LI_MIN_GAP", 2.0)),
            max_gap=float(os.environ.get("LI_MAX_GAP", 3.6)),
            retry_throttled=True,
            default_retries=5,
            clear_cookies_on_throttle=True,
            throttle_backoff=(2.5, 4.5, 7.5, 12.0, 18.0),
        )
        self.guard = linkedin.ThrottleGuard(waits=(12, 30), cooloff=90, max_strikes=6)
        self.detail_guard = linkedin.ThrottleGuard(waits=(10, 25), cooloff=60, max_strikes=6)
        self.secondary_used = False
        self.details = {"read": 0, "failed": 0, "unread": 0}
        self.touched = set()
        self.deferred_daily = 0
        self.dropped_titles = {}
        try:
            self.local_workday = self.load_ats_shard(WORKDAY_LOCAL) if WORKDAY_LOCAL.exists() else None
        except (OSError, EOFError, ValueError) as exc:  # a damaged file must not stop the scan
            print(f"Ignoring {WORKDAY_LOCAL.name}: {exc}", flush=True)
            self.local_workday = None

    # ------------------------------------------------------------ helpers
    @staticmethod
    def load_ats_shard(path):
        opener = gzip.open if Path(path).suffix == ".gz" else open
        with opener(path, "rt", encoding="utf-8") as handle:
            shard = json.load(handle)
        if shard.get("schema") != 1:
            raise ValueError(f"Unsupported ATS shard: {path}")
        return shard

    def phase(self, number, name):
        entry = {"id": number, "name": name, "state": "running", "started": iso(now_utc())}
        self.phases.append(entry)
        entry["_t"] = time.monotonic()
        print(f"\n== Phase {number}: {name}", flush=True)
        return entry

    def close(self, entry, state, **detail):
        entry["state"] = state
        entry["seconds"] = round(time.monotonic() - entry.pop("_t"), 1)
        entry.update(detail)
        print(f"   -> {state} in {entry['seconds']}s {detail}", flush=True)

    def observe(self, row, seen_at, estimate, via, window=None, assume_india=False, targeted=False):
        self.observations.append({**row, "seen_at": seen_at, "estimate": estimate, "via": via, "window": window,
                                  "assume_india": assume_india, "targeted": targeted})

    def prepare_companies(self, queries):
        """Prepare searches without HTTP; a cache miss uses the existing keyword fallback."""
        resolved = 0
        for q in queries:
            entry = self.archive["learned"].get(q["employer_id"], {})
            hits = entry.get("linkedin_ids") if entry.get("ids_rule") == IDS_RULE else None
            if hits:
                q.update(company_ids=[h["id"] for h in hits], keywords=linkedin.or_terms(self.search["linkedin"]["company_terms"]),
                         mode="company_filter", company_names=[h["name"] for h in hits])
                resolved += 1
            else:
                q["mode"] = "keyword"
        return resolved

    def refresh_company_ids(self, queries, budget):
        """Best-effort cache maintenance for future scans, after all LinkedIn job reads."""
        stats = {"attempted": 0, "refreshed": 0}
        employers = {e["id"]: e for e in self.employers["employers"]}
        stale = self.started - timedelta(days=30)
        # pages that share an employer's name but are not the employer (stadiums, fan pages, foreign branches)
        reject = re.compile(self.search["linkedin"].get("company_name_reject") or r"(?!)", re.I)
        for q in queries:
            if budget.spent or self.guard.aborted or stats["attempted"] >= 15:
                break
            emp = employers[q["employer_id"]]
            entry = self.archive["learned"].setdefault(emp["id"], {})
            checked = parse_iso(entry.get("ids_at")) if entry.get("ids_rule") == IDS_RULE else None
            if not checked or checked < stale:
                names = list(dict.fromkeys([emp["query"], emp["name"]]))
                accept = lambda label, emp=emp: (not reject.search(label or "")  # noqa: E731
                                                 and (self.scorer.match_employer(label) or {}).get("id") == emp["id"])
                stats["attempted"] += 1
                try:
                    hits = linkedin.resolve_company_ids(self.li_http, names, accept)
                except linkedin.Throttled as exc:
                    self.guard.events += 1
                    stats["stopped"] = str(exc)
                    break
                except ConnectionError as exc:
                    stats["stopped"] = str(exc)[:160]
                    break
                entry["linkedin_ids"], entry["ids_at"], entry["ids_rule"] = hits, iso(self.started), IDS_RULE
                stats["refreshed"] += 1
        return stats

    _GULF_COUNTRY_MAP = {
        "emirates-nbd": "United Arab Emirates", "first-abu-dhabi-bank": "United Arab Emirates",
        "abu-dhabi-commercial-bank": "United Arab Emirates", "dubai-islamic-bank": "United Arab Emirates",
        "abu-dhabi-islamic-bank": "United Arab Emirates", "mashreq": "United Arab Emirates",
        "commercial-bank-of-dubai": "United Arab Emirates",
        "national-bank-of-kuwait": "Kuwait", "boubyan-bank": "Kuwait", "gulf-bank-kuwait": "Kuwait",
        "qnb": "Qatar", "commercial-bank-qatar": "Qatar", "qib": "Qatar", "doha-bank": "Qatar",
        "bank-albilad": "Saudi Arabia", "saudi-national-bank": "Saudi Arabia", "al-rajhi-bank": "Saudi Arabia",
        "riyad-bank": "Saudi Arabia", "saudi-british-bank": "Saudi Arabia", "arab-national-bank": "Saudi Arabia",
        "ncb-saudi": "Saudi Arabia",
        "bank-muscat": "Oman", "national-bank-of-oman": "Oman", "sohar-international": "Oman",
        "bbahrain": "Bahrain", "national-bank-bahrain": "Bahrain", "bahrain-islamic-bank": "Bahrain",
    }

    _REMOTE_RX = re.compile(r"\b(remote|work from home|wfh|anywhere)\b", re.I)
    _HYBRID_RX = re.compile(r"\bhybrid\b", re.I)

    @classmethod
    def detect_work_mode(cls, obj: dict) -> str | None:
        explicit = (obj.get("work_mode") or "").strip().lower()
        if explicit in ("remote", "hybrid"):
            return explicit
        locs = obj.get("locations") or []
        text = " ".join([
            str(obj.get("title") or ""),
            str(obj.get("location") or ""),
            " ".join(str(x) for x in locs if x),
        ])
        if cls._REMOTE_RX.search(text):
            return "remote"
        if cls._HYBRID_RX.search(text):
            return "hybrid"
        desc = str(obj.get("description") or obj.get("excerpt") or "")[:1200]
        if re.search(r"\b(100%\s*remote|fully remote|remote[- ]first|work from home|wfh|remote position|remote role)\b", desc, re.I):
            return "remote"
        if re.search(r"\b(hybrid model|hybrid work|hybrid role|hybrid working|days?.{0,10}(in[- ]office|onsite))\b", desc, re.I):
            return "hybrid"
        return None

    @staticmethod
    def _merge_work_mode(a: str | None, b: str | None) -> str | None:
        rank = {"remote": 2, "hybrid": 1}
        if rank.get(b, 0) > rank.get(a, 0):
            return b
        return a if a in rank else (b if b in rank else None)

    # ------------------------------------------------------------ LinkedIn
    def linkedin_queries(self):
        li = self.search["linkedin"]
        company, skill = [], []
        for emp in self.employers["employers"]:
            if emp.get("same_as"):
                continue
            loc = self._GULF_COUNTRY_MAP.get(emp["id"], "India") if emp.get("category") == "C" and emp["id"] != "dbs" else "India"
            company.append({"id": f"C{emp['n']:02d}", "kind": "company", "label": emp["name"], "employer_id": emp["id"],
                            "keywords": linkedin.company_keywords(emp["query"], li["company_terms"]),
                            "location": loc, "max_pages": li["max_pages_company"]})
        for q in li["skill_queries"]:
            for index, location in enumerate(q.get("locations") or ["India"]):
                entry = {"id": q["id"] + (chr(97 + index) if q.get("locations") else ""), "kind": "skill", "label": q["label"],
                         "set": q["set"], "keywords": q["keywords"], "location": location, "max_pages": li["max_pages_skill"]}
                if q.get("workplace_type"):
                    entry["workplace_type"] = str(q["workplace_type"])
                skill.append(entry)
        # Shards slice this list by position, so the order may depend only on the committed archive, never on the clock.
        reads = self.archive.get("search_reads", {})
        previous = parse_iso(self.archive["history"][-1].get("started")) if self.archive["history"] else None

        def due(q):
            last = parse_iso(reads.get(q["id"]))
            return q["employer_id"] not in self._GULF_COUNTRY_MAP or not last or not previous or previous - last >= timedelta(hours=16)

        planned = len(company)
        company = [q for q in company if due(q)]  # Gulf banks return little, so they are searched about once a day
        self.deferred_daily = planned - len(company)
        # Longest unread first; a batch cut short by throttling is then first in line next time.
        company.sort(key=lambda q: (reads.get(q["id"]) or "", q["employer_id"] in self._GULF_COUNTRY_MAP))
        skill.sort(key=lambda q: reads.get(q["id"]) or "")
        company = company[self.args.employer_start:self.args.employer_end]
        skill = skill[self.args.skill_start:self.args.skill_end]
        if self.args.max_queries:
            company, skill = company[: self.args.max_queries], skill[: max(1, self.args.max_queries // 3)]
        return company, skill

    def run_linkedin(self, queries, hours, budget):
        seconds, done = int(hours * 3600), 0
        for q in queries:
            record = {k: q[k] for k in ("id", "kind", "label", "keywords", "location", "mode", "company_names", "workplace_type") if k in q}
            record.update(employer_id=q.get("employer_id"), set=q.get("set"), window_hours=hours)
            if self.guard.aborted or budget.spent:
                record.update(state="skipped_throttled" if self.guard.aborted else "skipped_budget", returned=0)
                self.queries.append(record)
                continue
            seen_at = now_utc()
            progress = {}  # pages read so far, kept across retries

            def call_search(q=q, progress=progress):
                extra = {"workplace_type": q["workplace_type"]} if q.get("workplace_type") else {}
                return linkedin.search(self.li_http, q["keywords"], q["location"], seconds, q["max_pages"], budget,
                                       q.get("company_ids"), resume=progress, **extra)
            try:
                result = self.guard.run(call_search, budget)
                failure = {"state": "throttled"}
            except ConnectionError as exc:
                result, failure = None, {"state": "network_error", "error": str(exc)[:160]}
            if result is None:
                cards = progress.get("cards") or []
                if cards:
                    failure = {**failure, "state": "partial", "stopped": failure["state"]}
                status = {**failure, "pages": progress.get("pages", 0), "returned": len(cards), "capped": False}
            else:
                cards, status = result
            record.update(status)
            for card in cards:
                estimate = posted_estimate(seen_at, linkedin.card_bounds(card), hours)
                extra = {"work_mode": "remote"} if q.get("workplace_type") == "2" else {}
                self.observe({**card, "platform": "linkedin", **extra}, seen_at, estimate, q["id"], window=hours, assume_india=True,
                             targeted=q.get("mode") == "company_filter")
            done += int(status["state"] == "ok")
            self.queries.append(record)
            print(f"   {record['id']} {record['label'][:34]:34} {hours}h -> {record.get('state')} {record.get('returned', 0)}", flush=True)
        return done

    def search_counts(self, planned):
        records = self.queries[-planned:] if planned else []
        states = Counter(r["state"] for r in records)
        skipped = sum(n for state, n in states.items() if state.startswith("skipped_"))
        return {"attempted": planned - skipped, "outcomes": dict(states)}

    def qualified_in_window(self, hours):
        """Roles from this run that clear the threshold inside the window, after descriptions were read."""
        count = 0
        for key in self.touched:
            job = self.archive["jobs"][key]
            best = self.best_posted(job)
            age = age_hours(parse_iso(best["posted_at"]), self.started) if best else None
            if age is None or age > hours:
                continue
            probe = self.scorer.score(dict(job), age)
            count += bool(probe["score"] and not probe["excluded"])
        return count

    # ------------------------------------------------------------ ATS
    # Measured from GitHub's servers (27 Dec 2026): after about three minutes Workday lets one to three
    # requests through, then refuses again. So: one request, wait, continue where the portal stopped.
    CLUSTER_PAUSE = 170
    CLUSTER_MAX_REFUSALS = 12  # in a row; then the cluster is left alone for the rest of the scan
    READ_STATES = ("ok", "capped")  # "capped": the portal was read, but it lists only part of its postings
    WORKDAY_REREAD_HOURS = 10  # skips the next six-hourly scan, leaving its few Workday requests for unread portals

    @staticmethod
    def _is_workday_target(emp: dict) -> bool:
        a = emp.get("ats") or {}
        return a.get("type") == "workday" or a.get("format") == "workday_sitemap"

    @staticmethod
    def _round_robin_workday(targets: list[dict]) -> list[dict]:
        """Interleave Workday targets across clusters (wd1, wd5, wd3, ...) before slicing."""
        from collections import defaultdict, deque

        buckets: dict[str, deque] = defaultdict(deque)
        for emp in targets:
            host = (emp.get("ats") or {}).get("host") or ""
            if not host and (emp.get("ats") or {}).get("url"):
                host = urlsplit(emp["ats"]["url"]).netloc
            key = Http._pace_key(host)
            buckets[key].append(emp)
        ordered: list[dict] = []
        keys = sorted(buckets.keys(), key=lambda k: -len(buckets[k]))
        while any(buckets[k] for k in keys):
            for k in keys:
                if buckets[k]:
                    ordered.append(buckets[k].popleft())
        return ordered

    def ats_source(self, employer_id: str) -> dict:
        """When a portal was last tried and last read, counting a local Workday scan not yet merged."""
        key = "ats:" + employer_id
        known = [self.archive["sources"].get(key) or {}, ((self.local_workday or {}).get("sources") or {}).get(key) or {}]
        return {f: max(filter(None, (s.get(f) for s in known)), default=None) for f in ("last_ok", "last_try")}

    def recently_read(self, emp: dict) -> bool:
        last = parse_iso(self.ats_source(emp["id"])["last_ok"])
        return bool(last) and age_hours(last, self.started) <= self.WORKDAY_REREAD_HOURS

    def ats_targets(self) -> list[dict]:
        targets = [e for e in self.employers["employers"] if e.get("ats") and not e.get("same_as")]
        # Discovery only: new sources must not change employer scoring or LinkedIn queries.
        targets.extend(load_json(CONFIG / "gcc_listing_sources.json", []))
        mode = getattr(self.args, "ats_mode", "all") or "all"
        if mode == "workday":
            targets = [e for e in targets if self._is_workday_target(e)]
            rotate = getattr(self.args, "workday_rotate", 0) or 0
            if rotate:
                targets = [e for e in targets if not self.recently_read(e)]
                targets.sort(key=lambda e: self.ats_source(e["id"]).get("last_try") or "")
                targets = targets[:rotate]
            targets = self._round_robin_workday(targets)
        elif mode == "non_workday":
            targets = [e for e in targets if not self._is_workday_target(e)]
        start = getattr(self.args, "ats_start", 0) or 0
        end = getattr(self.args, "ats_end", None)
        targets = targets[start:end]
        if self.args.max_queries:
            targets = targets[: self.args.max_queries]
        return targets

    def run_ats(self, budget):
        targets = self.ats_targets()
        if not targets:
            return
        import threading
        settings = dict(self.search["ats"])
        terms = settings["search_terms"]
        shared_pace = ({}, {}, threading.Lock())
        settings["_wanted"] = lambda title: bool(self.scorer.role_fit(title)[0]) and not self.scorer.title_exclusion(title, None)
        settings["_read_ids"], settings["_tried_ids"] = set(), set()
        for job in self.archive["jobs"].values():
            read = bool(job.get("skill_hits")) or (job.get("desc_chars") or 0) >= 200
            for sid, source in job["sources"].items():
                if read:
                    settings["_read_ids"].add(sid)
                elif source.get("detail_try"):
                    settings["_tried_ids"].add(sid)

        progress: dict[str, dict] = {}
        if getattr(self.args, "workday_rotate", 0):
            settings["max_details_per_employer"] = 2  # where requests are scarce, reading more portals comes first
        env_cap = os.environ.get("MAX_DETAILS_PER_PORTAL")
        if env_cap and env_cap.isdigit() and int(env_cap) > 0:
            settings["max_details_per_employer"] = int(env_cap)

        def work(emp):
            is_wd = self._is_workday_target(emp)
            # A refused Workday request is not repeated here: read_cluster() waits for the whole cluster instead.
            http = Http(min_gap=1.5 if is_wd else 0.25, max_gap=2.3 if is_wd else 0.55, timeout=20,
                        retry_throttled=not is_wd, shared_pace=shared_pace)
            seen_at = now_utc()
            rows, status = ats.scan_employer(http, emp, terms, {**settings, "_progress": progress.setdefault(emp["id"], {})}, budget)
            return emp, rows, status, seen_at, http.requests

        groups: dict[str, list[dict]] = {}
        for emp in targets:
            if self._is_workday_target(emp):
                groups.setdefault(Http._pace_key(self._ats_host(emp)), []).append(emp)
        with ThreadPoolExecutor(max_workers=16 + len(groups)) as pool:
            clusters = [pool.submit(self.read_cluster, group, work, budget) for group in groups.values()]
            for result in pool.map(work, [e for e in targets if not self._is_workday_target(e)]):
                self.record_portal(*result)
            for future in clusters:
                for result in future.result():
                    self.record_portal(*result)

    @staticmethod
    def _ats_host(emp: dict) -> str:
        a = emp.get("ats") or {}
        return a.get("host") or urlsplit(a.get("url") or "").netloc

    def read_cluster(self, emps: list[dict], work, budget) -> list[tuple]:
        """Read one Workday cluster in turn. The limit is shared by the whole cluster, so after a refusal
        nothing more is sent to it until a pause has passed. A portal that is partly read keeps its turn;
        one that gave nothing goes to the back."""
        queue, results, refusals, made = list(emps), {}, 0, Counter()
        pause = float(os.environ.get("WD_CLUSTER_PAUSE", self.CLUSTER_PAUSE))
        while queue:
            emp = queue.pop(0)
            result = work(emp)
            made[emp["id"]] += result[4]
            results[emp["id"]] = (*result[:4], made[emp["id"]])
            status = result[2]
            if "429" not in f"{status.get('state')} {status.get('error')}" and status.get("state") != "throttled":
                refusals = 0
                continue
            answered = result[4] > 1 and emp["ats"]["type"] == "workday"  # only this reader can continue where it stopped
            queue.insert(0 if answered else len(queue), emp)
            refusals = 1 if answered else refusals + 1
            if refusals >= self.CLUSTER_MAX_REFUSALS or budget.left < pause + 30:
                break
            time.sleep(pause)
        for emp in queue:
            results.setdefault(emp["id"], (emp, [], {"state": "waiting", "coverage_limit": "due, but Workday refused this scan before its turn"}, now_utc(), 0))
        return list(results.values())

    def record_portal(self, emp, rows, status, seen_at, requests_made):
        status.update(name=emp["name"], type=emp["ats"]["type"], requests=requests_made,
                      previously_verified=bool(emp["ats"].get("verified")))
        self.ats_status[emp["id"]] = status
        key = "ats:" + emp["id"]
        src = self.archive["sources"].setdefault(key, {})
        if requests_made:
            src["last_try"] = iso(seen_at)
        if status["state"] in self.READ_STATES:
            src.setdefault("first_ok", iso(seen_at))
            src["last_ok"] = iso(seen_at)
        for row in rows:
            self.observe(row, seen_at, ats.posted_from_row(row, seen_at), key, assume_india=True)
        print(f"   {emp['name'][:30]:30} {emp['ats']['type']:15} {status['state']} {status.get('returned', '')} {status.get('error', '')}", flush=True)

    def portal_counts(self) -> dict:
        """Portals contacted in this scan and how many answered; portals that were not due are not failures."""
        tried = [s for s in self.ats_status.values() if s["state"] not in ("not_due", "not_configured", "waiting", "skipped_missing_shard")]
        ok = sum(1 for s in tried if s["state"] in self.READ_STATES)
        missing = any(s["state"] in ("waiting", "skipped_missing_shard") for s in self.ats_status.values())
        return {"tried": len(tried), "ok": ok, "not_due": sum(1 for s in self.ats_status.values() if s["state"] in ("not_due", "not_configured")),
                "state": "not_run" if not self.ats_status else "failed" if not ok else "partial" if ok < len(tried) or missing else "ok"}

    def write_ats_shard(self, path: Path):
        payload = {
            "schema": 1,
            "started": iso(self.started),
            "ats_status": self.ats_status,
            "sources": {k: v for k, v in self.archive["sources"].items() if k.startswith("ats:")},
            "observations": self.observations,
        }
        path.parent.mkdir(parents=True, exist_ok=True)
        with (gzip.open if path.suffix == ".gz" else open)(path, "wt", encoding="utf-8") as handle:
            handle.write(json.dumps(payload, default=datetime.isoformat))

    def read_ats_shards(self, pattern: str):
        directory = Path(pattern)
        paths = directory.glob("*.json") if directory.is_dir() else map(Path, glob.glob(pattern))
        seen = set()
        loaded = 0
        for path in sorted(paths):
            self.add_ats_shard(self.load_ats_shard(path), seen)
            loaded += 1
        return loaded

    def add_ats_shard(self, shard: dict, seen: set):
        self.ats_status.update(shard.get("ats_status") or {})
        for k, v in (shard.get("sources") or {}).items():
            cur = self.archive["sources"].setdefault(k, {})
            if v.get("first_ok") and (not cur.get("first_ok") or v["first_ok"] < cur["first_ok"]):
                cur["first_ok"] = v["first_ok"]
            for field in ("last_ok", "last_try"):
                if v.get(field) and (not cur.get(field) or v[field] > cur[field]):
                    cur[field] = v[field]
        for row in shard.get("observations") or []:
            key = (row["via"], row["platform"], row["job_id"])
            if key in seen:
                continue
            seen.add(key)
            row["seen_at"] = parse_iso(row["seen_at"])
            if row["estimate"]:
                *dates, precision = row["estimate"]
                row["estimate"] = (*map(parse_iso, dates), precision)
            self.observations.append(row)

    def add_local_workday(self) -> int:
        """Merge the owner's local Workday scan once, while it is recent. Returns the portals it read."""
        shard, started = self.local_workday, parse_iso((self.local_workday or {}).get("started"))
        if not started or self.archive.get("workday_local") == shard["started"] or age_hours(started, self.started) > 48:
            return 0
        read = {k: v for k, v in (shard.get("ats_status") or {}).items() if v.get("state") in self.READ_STATES}
        self.add_ats_shard({**shard, "ats_status": read}, set())
        self.archive["workday_local"] = shard["started"]
        return len(read)

    def list_unscanned_portals(self):
        """Every configured portal stays visible under coverage, including those outside this scan's rotation."""
        targets = [e for e in self.employers["employers"] if e.get("ats") and not e.get("same_as")]
        for emp in targets + (load_json(CONFIG / "gcc_listing_sources.json", []) or []):
            if emp["id"] in self.ats_status:
                continue
            last = self.ats_source(emp["id"])["last_ok"]
            state = ("skipped_missing_shard" if not self._is_workday_target(emp)
                     else "not_due" if self.recently_read(emp) else "waiting")  # waiting: due, but this scan had no place for it
            self.ats_status[emp["id"]] = {
                "state": state,
                "name": emp["name"], "type": emp["ats"]["type"],
                "coverage_limit": f"not in this scan's rotation; last read {last}" if last else "not in this scan's rotation; not read yet",
            }

    # ------------------------------------------------------------ merge
    def _non_root_url(self, url: str) -> str:
        nu = norm_url(url)
        if not nu:
            return ""
        try:
            path = urlsplit(nu).path
        except ValueError:
            return ""
        return nu if path not in ("", "/") else ""

    def company_key_for(self, company: str):
        emp = self.scorer.match_employer(company or "")
        return emp, (emp["id"] if emp else norm_company(company or ""))

    _BARE_GRADE_WORDS = {
        "analyst", "associate", "assistant", "deputy", "senior", "sr", "snr", "junior", "jr",
        "lead", "leader", "team", "manager", "mgr", "director", "vp", "avp", "svp", "evp", "dvp",
        "vice", "president", "head", "chief", "principal", "partner", "specialist", "expert",
        "consultant", "advisor", "officer", "executive", "staff", "managing", "general",
        "gm", "dgm", "agm", "md", "group", "i", "ii", "iii", "iv", "v", "l", "grade", "level", "band", "role",
    }

    @staticmethod
    def _is_bare_generic_title(title: str) -> bool:
        words = re.sub(r"[^a-z]+", " ", (title or "").lower()).split()
        return 0 < len(words) <= 5 and all(w in Scan._BARE_GRADE_WORDS for w in words)

    def _boilerplate_sigs(self, jobs_iter) -> dict[str, set[str]]:
        """Detect 180-char normalized opening prefixes shared across >=2 distinct titles at the same company."""
        seen: dict[tuple[str, str], set[str]] = {}
        for j in jobs_iter:
            norm_desc = norm(j.get("description") or j.get("excerpt") or "")
            if len(norm_desc) < 60:
                continue
            _, ckey = self.company_key_for(j.get("company_raw") or j.get("company") or "")
            sig = stable_id(norm_desc[:180])
            seen.setdefault((ckey, sig), set()).add(norm_title(j.get("title", "")))
        by_co: dict[str, set[str]] = {}
        for (ckey, sig), titles in seen.items():
            if len(titles) >= 2:
                by_co.setdefault(ckey, set()).add(sig)
        return by_co

    def role_key_for(self, company_key: str, title: str, text: str = "", *, unique_id: str = "", boilerplate_sigs: set[str] | None = None) -> tuple[str, bool]:
        if self._is_bare_generic_title(title):
            norm_desc = norm(text or "")
            if len(norm_desc) >= 60:
                prefix_sig = stable_id(norm_desc[:180])
                if boilerplate_sigs and prefix_sig in boilerplate_sigs:
                    return f"{company_key}|generic|id:{unique_id}", False
                return f"{company_key}|generic|{stable_id(norm_title(title) + '|' + norm_desc[:180])}", True
            return f"{company_key}|generic|id:{unique_id}", False
        nt = norm_title(title)
        if nt:
            return f"{company_key}|{nt}", True
        return f"{company_key}|id:{unique_id}", False

    def _merge_locations(self, existing_locs, new_locs, assume_india: bool) -> tuple[str, list[str]]:
        unique, seen_low = [], set()
        for raw in list(existing_locs or []) + list(new_locs or []):
            loc = (raw or "").strip()
            if not loc:
                continue
            low = loc.lower()
            if low in seen_low:
                continue
            seen_low.add(low)
            unique.append(loc)
        if not unique:
            return "", []
        def rank(loc: str):
            place = self.scorer.locate(loc, assume_india)
            return (place["points"], int(place["group"] == "primary"), int(place["group"] == "secondary"), int(bool(place["india"])))
        ranked = sorted(unique, key=rank, reverse=True)
        return ranked[0], ranked

    @staticmethod
    def _union_skill_hits(a: dict | None, b: dict | None) -> dict | None:
        if not a and not b:
            return None
        out = {}
        for src in (a or {}, b or {}):
            for k, vals in src.items():
                bucket = out.setdefault(k, [])
                for v in vals or []:
                    if v not in bucket:
                        bucket.append(v)
        return out

    @staticmethod
    def _union_list(a, b):
        out = []
        for item in list(a or []) + list(b or []):
            if item not in out:
                out.append(item)
        return out

    def _merge_source_entry(self, cur: dict, incoming: dict):
        for v in incoming.get("via") or []:
            if v not in cur.setdefault("via", []):
                cur["via"].append(v)
        if incoming.get("first_seen") and (not cur.get("first_seen") or incoming["first_seen"] < cur["first_seen"]):
            cur["first_seen"] = incoming["first_seen"]
        if incoming.get("last_seen") and (not cur.get("last_seen") or incoming["last_seen"] > cur["last_seen"]):
            cur["last_seen"] = incoming["last_seen"]
        if incoming.get("via_run") and (not cur.get("via_run") or incoming["via_run"] > cur["via_run"]):
            cur["via_run"] = incoming["via_run"]
        if incoming.get("url"):
            cur["url"] = norm_url(incoming["url"]) or incoming["url"]
        if incoming.get("reposted"):
            cur["reposted"] = True
        inc_dt = parse_iso(incoming.get("posted_at"))
        cur_dt = parse_iso(cur.get("posted_at"))
        if inc_dt and (not cur_dt or inc_dt < cur_dt):
            for f in ("posted_at", "posted_earliest", "posted_latest", "precision", "posted_text"):
                if incoming.get(f) not in (None, ""):
                    cur[f] = incoming[f]

    def _merge_job_records(self, dst: dict, src: dict, src_key: str):
        canon_id = dst["id"]
        alt = set(dst.get("alt_ids") or [])
        alt.add(src_key)
        alt.update(src.get("alt_ids") or [])
        alt.discard(canon_id)
        dst["alt_ids"] = sorted(alt)

        if src.get("first_seen") and (not dst.get("first_seen") or src["first_seen"] < dst["first_seen"]):
            dst["first_seen"] = src["first_seen"]
        if src.get("last_seen") and (not dst.get("last_seen") or src["last_seen"] > dst["last_seen"]):
            dst["last_seen"] = src["last_seen"]
        dst["assume_india"] = bool(dst.get("assume_india") or src.get("assume_india"))

        dst_gen = bool(dst.get("generic_candidate"))
        src_gen = bool(src.get("generic_candidate"))
        if dst_gen and not src_gen and src.get("title"):
            dst["title"] = src["title"]
        dst["generic_candidate"] = dst_gen and src_gen

        primary_loc, all_locs = self._merge_locations(
            dst.get("locations") or [dst.get("location")],
            src.get("locations") or [src.get("location")],
            dst["assume_india"],
        )
        dst["location"] = primary_loc
        dst["locations"] = all_locs

        dst_sources = dst.setdefault("sources", {})
        for sid, s in (src.get("sources") or {}).items():
            clean_s = dict(s)
            if clean_s.get("url"):
                clean_s["url"] = norm_url(clean_s["url"]) or clean_s["url"]
            if sid not in dst_sources:
                dst_sources[sid] = clean_s
            else:
                self._merge_source_entry(dst_sources[sid], clean_s)

        if len(src.get("description") or "") > len(dst.get("description") or ""):
            dst["description"] = src["description"]
        if len(src.get("excerpt") or "") > len(dst.get("excerpt") or ""):
            dst["excerpt"] = src["excerpt"]
        dst_dc = dst.get("desc_chars") or len(dst.get("description") or "")
        src_dc = src.get("desc_chars") or len(src.get("description") or "")
        if max(dst_dc, src_dc):
            dst["desc_chars"] = max(dst_dc, src_dc)

        merged_skills = self._union_skill_hits(dst.get("skill_hits"), src.get("skill_hits"))
        if merged_skills is not None:
            dst["skill_hits"] = merged_skills
        merged_pen = self._union_list(dst.get("penalized_hits"), src.get("penalized_hits"))
        if merged_pen:
            dst["penalized_hits"] = merged_pen
        d_exp, s_exp = dst.get("exp_years"), src.get("exp_years")
        if s_exp and (not d_exp or (s_exp["min"], s_exp.get("max") or 0) > (d_exp["min"], d_exp.get("max") or 0)):
            dst["exp_years"] = s_exp

        for field in ("apply_url", "badge", "seniority_level", "employment_type", "job_function", "industries",
                      "applicants_text", "applicants_n", "detail_at"):
            if dst.get(field) in (None, "") and src.get(field) not in (None, ""):
                dst[field] = src[field]
        wm = self._merge_work_mode(dst.get("work_mode"), src.get("work_mode"))
        if wm:
            dst["work_mode"] = wm
        dst["reposted"] = bool(dst.get("reposted") or src.get("reposted"))
        if "closed" in dst or "closed" in src:
            dst["closed"] = bool(dst.get("closed")) and bool(src.get("closed"))

    def dedup_archive(self):
        """Collapse duplicate archive jobs by (1) source ID, (2) normalized URL, (3) mergeable role_key."""
        new_jobs: dict[str, dict] = {}
        id_remap: dict[str, str] = {}
        by_sid: dict[str, str] = {}
        by_url: dict[str, str] = {}
        by_role_key: dict[str, str] = {}

        def resolve(k: str) -> str:
            seen = set()
            while k in id_remap and id_remap[k] != k and k not in seen:
                seen.add(k)
                k = id_remap[k]
            return k

        boilerplate_by_co = self._boilerplate_sigs(self.archive["jobs"].values())
        ordered = sorted(
            self.archive["jobs"].items(),
            key=lambda kv: (kv[1].get("first_seen") or "9999", kv[0]),
        )
        for key, job in ordered:
            job["id"] = key
            for s in (job.get("sources") or {}).values():
                if s.get("url"):
                    s["url"] = norm_url(s["url"]) or s["url"]
            primary_loc, all_locs = self._merge_locations(
                job.get("locations") or [job.get("location")], [], bool(job.get("assume_india"))
            )
            job["location"] = primary_loc
            job["locations"] = all_locs

            _, company_key = self.company_key_for(job.get("company_raw") or job.get("company") or "")
            text = job.get("description") or job.get("excerpt") or ""
            rkey, mergeable = self.role_key_for(
                company_key, job.get("title", ""), text,
                unique_id=key, boilerplate_sigs=boilerplate_by_co.get(company_key),
            )
            sids = list((job.get("sources") or {}).keys())
            nurls = [nu for s in (job.get("sources") or {}).values() if (nu := self._non_root_url(s.get("url", "")))]

            matches = []
            for sid in sids:
                if sid in by_sid:
                    ck = resolve(by_sid[sid])
                    if ck in new_jobs and ck not in matches:
                        matches.append(ck)
            for nu in nurls:
                if nu in by_url:
                    ck = resolve(by_url[nu])
                    if ck in new_jobs and ck not in matches:
                        matches.append(ck)
            if mergeable and rkey in by_role_key:
                ck = resolve(by_role_key[rkey])
                if ck in new_jobs and ck not in matches:
                    matches.append(ck)

            if matches:
                canon_key = min(matches, key=lambda ck: (new_jobs[ck].get("first_seen") or "9999", ck))
                for other_ck in matches:
                    if other_ck == canon_key:
                        continue
                    other_job = new_jobs.pop(other_ck)
                    self._merge_job_records(new_jobs[canon_key], other_job, other_ck)
                    id_remap[other_ck] = canon_key
                self._merge_job_records(new_jobs[canon_key], job, key)
                id_remap[key] = canon_key

                canon_job = new_jobs[canon_key]
                _, c_company_key = self.company_key_for(canon_job.get("company_raw") or canon_job.get("company") or "")
                c_text = canon_job.get("description") or canon_job.get("excerpt") or ""
                c_rkey, c_mergeable = self.role_key_for(
                    c_company_key, canon_job.get("title", ""), c_text,
                    unique_id=canon_key, boilerplate_sigs=boilerplate_by_co.get(c_company_key),
                )
                canon_job["role_key"] = c_rkey
                for sid in (canon_job.get("sources") or {}):
                    by_sid[sid] = canon_key
                for s in (canon_job.get("sources") or {}).values():
                    if nu := self._non_root_url(s.get("url", "")):
                        by_url[nu] = canon_key
                if c_mergeable:
                    by_role_key[c_rkey] = canon_key
            else:
                job["role_key"] = rkey
                job["alt_ids"] = sorted({a for a in (job.get("alt_ids") or []) if a != key})
                new_jobs[key] = job
                id_remap[key] = key
                for sid in sids:
                    by_sid[sid] = key
                for nu in nurls:
                    by_url[nu] = key
                if mergeable:
                    by_role_key[rkey] = key

        self.archive["jobs"] = new_jobs
        if hasattr(self, "touched") and self.touched:
            self.touched = {resolve(k) for k in self.touched if resolve(k) in new_jobs}

    def merge(self):
        """Phase 5: cross-platform dedup. LinkedIn is the source of truth for posting time."""
        self.dedup_archive()
        jobs, now = self.archive["jobs"], iso(self.started)
        by_sid: dict[str, str] = {}
        by_url: dict[str, str] = {}
        by_role_key: dict[str, str] = {}
        boilerplate_by_co = self._boilerplate_sigs(jobs.values())
        for k, j in jobs.items():
            for sid, s in (j.get("sources") or {}).items():
                by_sid[sid] = k
                if nu := self._non_root_url(s.get("url", "")):
                    by_url[nu] = k
            _, ck = self.company_key_for(j.get("company_raw") or j.get("company") or "")
            rk, mg = self.role_key_for(
                ck, j.get("title", ""), j.get("description") or j.get("excerpt") or "",
                unique_id=k, boilerplate_sigs=boilerplate_by_co.get(ck),
            )
            j["role_key"] = rk
            if mg:
                by_role_key[rk] = k

        touched = set()
        skipped = 0
        self.dropped_titles = {}
        for obs in self.observations:
            emp, company_key = self.company_key_for(obs["company"])
            generic = False
            if not self.scorer.role_fit(obs["title"])[0]:
                # A bare grade title from an employer-restricted analytical search is kept for a description read;
                # anything else with no analytical signal in the title is never archived.
                generic = bool(obs.get("targeted") and emp and self.scorer.is_generic_title(obs["title"]))
                if not generic:
                    skipped += 1
                    self.dropped_titles.setdefault((norm_title(obs["title"]), company_key), {
                        "title": obs["title"], "company": obs["company"], "platform": obs["platform"], "via": obs["via"], "url": obs.get("url")})
                    continue
            sid = f"{obs['platform']}:{obs['job_id']}"
            clean_url = norm_url(obs.get("url") or "") or (obs.get("url") or "")
            nurl = self._non_root_url(clean_url)
            rkey, mergeable = self.role_key_for(
                company_key, obs["title"], obs.get("description") or "",
                unique_id=str(obs["job_id"]), boilerplate_sigs=boilerplate_by_co.get(company_key),
            )
            key = by_sid.get(sid) or (by_url.get(nurl) if nurl else None) or (by_role_key.get(rkey) if mergeable else None)
            if not key:
                key = stable_id(rkey)
            job = jobs.get(key)
            if not job:
                job = jobs[key] = {
                    "id": key, "role_key": rkey, "alt_ids": [],
                    "title": obs["title"], "company": emp["name"] if emp else obs["company"],
                    "company_raw": obs["company"], "location": obs["location"],
                    "locations": [obs["location"]] if obs.get("location") else [],
                    "first_seen": now, "sources": {},
                }
            touched.add(key)
            if generic and "generic_candidate" not in job:
                job["generic_candidate"] = True
            elif not generic:
                job["generic_candidate"] = False
            job["last_seen"] = now
            job["assume_india"] = bool(job.get("assume_india") or obs["assume_india"])
            primary_loc, all_locs = self._merge_locations(
                job.get("locations") or [job.get("location")],
                [obs["location"]] if obs.get("location") else [],
                job["assume_india"],
            )
            job["location"] = primary_loc
            job["locations"] = all_locs

            src = job["sources"].setdefault(sid, {"platform": obs["platform"], "job_id": obs["job_id"], "url": clean_url,
                                                  "first_seen": now, "via": []})
            if src.get("via_run") != now:
                # the queries listed against a source are the ones that returned it in the latest scan that saw it
                src["via"], src["via_run"] = [], now
            src["last_seen"] = now
            if obs.get("detail_tried"):
                src["detail_try"] = now
            src["url"] = clean_url
            src["posted_text"] = obs.get("posted_text") or obs.get("posted_date") or obs.get("posted_iso") or ""
            if obs["via"] not in src["via"]:
                src["via"].append(obs["via"])
            if obs.get("window"):
                src["window_hours"] = min(obs["window"], src.get("window_hours") or obs["window"])
            if obs["estimate"]:
                self.update_posted(src, obs["estimate"])
            if obs["platform"] == "linkedin":
                if not generic or job.get("generic_candidate"):
                    job["title"] = obs["title"]
                if obs.get("badge"):
                    job["badge"] = obs["badge"]
                if emp and obs.get("company_slug"):
                    self.archive["learned"].setdefault(emp["id"], {})["linkedin_slug"] = obs["company_slug"]
            if obs.get("apply_url"):
                job["apply_url"] = obs["apply_url"]
            obs_wm = self.detect_work_mode(obs)
            merged_wm = self._merge_work_mode(job.get("work_mode"), obs_wm)
            if merged_wm:
                job["work_mode"] = merged_wm
            if obs.get("description") and len(obs["description"]) > max(job.get("desc_chars", 0), len(job.get("description") or "")):
                job["description"] = obs["description"]

            by_sid[sid] = key
            if nurl:
                by_url[nurl] = key
            if mergeable:
                by_role_key[rkey] = key
                job["role_key"] = rkey
        self.funnel["irrelevant_titles"] = skipped
        self.touched = touched
        return touched

    def compact(self):
        """Keep keyword hits and an excerpt, not full descriptions, so the archive stays small."""
        for job in self.archive["jobs"].values():
            desc = job.get("description") or ""
            if len(desc) >= 200:
                combined = job["title"] + "\n" + desc
                job["skill_hits"] = self._union_skill_hits(job.get("skill_hits"), self.scorer.skills(combined)[1])
                job["penalized_hits"] = self._union_list(job.get("penalized_hits"), self.scorer.penalties(combined)[1])
                new_exp = self.scorer.extract_experience(combined)
                cur_exp = job.get("exp_years")
                if new_exp and (not cur_exp or (new_exp["min"], new_exp.get("max") or 0) > (cur_exp["min"], cur_exp.get("max") or 0)):
                    job["exp_years"] = new_exp
                job["desc_chars"], job["excerpt"] = max(job.get("desc_chars") or 0, len(desc)), desc[:700]
                self.__dict__.setdefault("full_text", {})[job["id"]] = desc
                del job["description"]

    @staticmethod
    def update_posted(src, estimate):
        posted, earliest, latest, precision = estimate
        old = parse_iso(src.get("posted_at"))
        if old:
            inside = (earliest is None or old >= earliest - timedelta(minutes=5)) and old <= latest + timedelta(minutes=5)
            if inside and PRECISION_RANK.get(src.get("precision"), -1) >= PRECISION_RANK.get(precision, -1):
                return  # the earlier, finer reading still agrees with what the source shows now
            if not inside and latest > old + timedelta(hours=12):
                src["reposted"] = True  # source now shows it as newer than first recorded
        src.update(posted_at=iso(posted), posted_earliest=iso(earliest), posted_latest=iso(latest), precision=precision)

    def best_posted(self, job):
        """Earliest LinkedIn posting date first (so reposts don't reset freshness), else finest earliest source."""
        dated = [s for s in job["sources"].values() if parse_iso(s.get("posted_at"))]
        if not dated:
            return None
        li_dated = [s for s in dated if s["platform"] == "linkedin"]
        if li_dated:
            return min(li_dated, key=lambda s: (parse_iso(s["posted_at"]), -PRECISION_RANK.get(s.get("precision"), -1)))
        return min(dated, key=lambda s: (-PRECISION_RANK.get(s.get("precision"), -1), parse_iso(s["posted_at"])))

    def repost_status(self, job) -> tuple[bool, str | None]:
        """Detect reposts across multiple LinkedIn dates (>24h apart) or old ATS (>14d before LinkedIn)."""
        dated = [(s, parse_iso(s.get("posted_at"))) for s in job["sources"].values()]
        dated = [(s, dt) for s, dt in dated if dt is not None]
        original_dt = min((dt for _, dt in dated), default=None)
        li_dts = [dt for s, dt in dated if s["platform"] == "linkedin"]
        ats_dts = [dt for s, dt in dated if s["platform"] not in ("linkedin", "naukri")]
        li_reposted = len(li_dts) >= 2 and (max(li_dts) - min(li_dts)) > timedelta(hours=24)
        ats_reposted = bool(li_dts and ats_dts and (max(li_dts) - min(ats_dts)) > timedelta(days=14))
        is_reposted = bool(
            job.get("reposted")
            or any(s.get("reposted") for s in job["sources"].values())
            or li_reposted
            or ats_reposted
        )
        return is_reposted, iso(original_dt)

    # ------------------------------------------------------------ enrich
    def enrich(self, budget):
        """Read LinkedIn descriptions for the most promising unread roles (including analyst_level & near-threshold)."""
        candidates = []
        recent = self.windows["retain_days"] * 24
        for key, job in self.archive["jobs"].items():
            if key not in self.touched:
                seen = self.best_posted(job)
                if not seen or age_hours(parse_iso(seen["posted_at"]), self.started) > recent:
                    continue
            if job.get("detail_at") or job.get("skill_hits") or len(job.get("description") or "") >= 200:
                continue
            li = next((s for s in job["sources"].values() if s["platform"] == "linkedin"), None)
            if not li:
                continue
            best = self.best_posted(job)
            age = age_hours(parse_iso(best["posted_at"]), self.started) if best else None
            probe = self.scorer.score(dict(job), age)
            stale_7d = age is None or age > 168
            if probe["excluded"] == "pending_description":
                candidates.append((0, stale_7d, -40, key, li["job_id"]))
                continue
            if not probe["score"] or probe["excluded"] in (
                "non_india", "junior", "low_experience", "engineering",
                "non_analytical", "junior_grade", "irrelevant", "no_analytical_context",
            ):
                continue
            base = probe["score"]["base"]
            if probe["excluded"] is None:
                candidates.append((0, stale_7d, -base, key, li["job_id"]))
            elif probe["excluded"] == "below_threshold" and base >= 45:
                candidates.append((0, stale_7d, -base, key, li["job_id"]))
            elif probe["excluded"] == "analyst_level":
                sen = probe["score"].get("seniority_label") or ""
                bucket = 1 if sen in ("Senior Analyst / Consultant", "Not stated") else 2
                candidates.append((bucket, stale_7d, -base, key, li["job_id"]))
            elif probe["excluded"] == "below_threshold" and base >= 35:
                candidates.append((2, stale_7d, -base, key, li["job_id"]))
        candidates.sort()
        limit = max(0, self.args.max_details - self.details["read"])
        read = failed = 0
        for _, _, _, key, job_id in candidates[:limit]:
            if budget.spent or self.detail_guard.aborted:
                break
            detail = self.detail_guard.run(lambda job_id=job_id: linkedin.fetch_detail(self.li_http, job_id), budget)
            if detail is None:
                failed += 1
                continue
            job = self.archive["jobs"][key]
            job["detail_at"] = iso(now_utc())
            for field in ("description", "seniority_level", "employment_type", "job_function", "industries",
                          "applicants_text", "applicants_n", "apply_url", "closed"):
                if detail.get(field) not in (None, ""):
                    job[field] = detail[field][:8000] if field == "description" else detail[field]
            wm = self._merge_work_mode(job.get("work_mode"), self.detect_work_mode(job))
            if wm:
                job["work_mode"] = wm
            if detail.get("reposted"):
                job["reposted"] = True
            read += 1
        self.details["read"] += read
        self.details["failed"] += failed
        self.details["unread"] = max(0, len(candidates) - read)
        return dict(self.details)

    # ------------------------------------------------------------ publish
    def publish(self, finished=True):
        now = now_utc()
        self.compact()
        self.dedup_archive()
        jobs = self.archive["jobs"]
        cutoff = now - timedelta(days=self.windows["retain_days"])
        for key in [k for k, j in jobs.items() if (parse_iso(j.get("last_seen")) or now) < cutoff]:
            del jobs[key]
        out, dropped = [], 0
        for job in jobs.values():
            best = self.best_posted(job)
            posted = parse_iso(best["posted_at"]) if best else None
            is_reposted, original_posted_at = self.repost_status(job)
            scored = self.scorer.score(dict(job), age_hours(posted, now))
            if not scored["score"]:
                dropped += 1
                continue
            if scored["excluded"] and scored["score"]["role"] < 28:
                dropped += 1
                continue
            platforms = sorted({s["platform"] for s in job["sources"].values()})
            ats_only = "linkedin" not in platforms and "naukri" not in platforms
            source_keys = {v for s in job["sources"].values() for v in s["via"] if v.startswith("ats:")}
            new_to_source = any(
                (self.archive["sources"].get(k, {}).get("first_ok") or "") < job["first_seen"] for k in source_keys
            )
            _, ckey = self.company_key_for(job.get("company_raw") or job.get("company") or "")
            role_key = job.get("role_key") or self.role_key_for(
                ckey, job.get("title", ""), job.get("description") or job.get("excerpt") or "",
                unique_id=job["id"],
            )[0]
            out.append({
                "id": job["id"], "role_key": role_key, "alt_ids": job.get("alt_ids") or [],
                "title": job["title"], "company": job["company"],
                "company_raw": job.get("company_raw") if job.get("company_raw") != job["company"] else None,
                "employer_id": scored["employer_id"], "category": scored["category"], "tier": scored["tier"],
                "location": job["location"], "locations": job.get("locations") or ([job["location"]] if job.get("location") else []),
                "city": scored["city"], "cities": scored["cities"], "city_group": scored["city_group"],
                "posted_at": best["posted_at"] if best else None, "original_posted_at": original_posted_at,
                "posted_earliest": best.get("posted_earliest") if best else None,
                "posted_latest": best.get("posted_latest") if best else None, "precision": best.get("precision") if best else None,
                "posted_source": best["platform"] if best else None, "posted_text": best.get("posted_text") if best else None,
                "first_seen": job["first_seen"], "last_seen": job["last_seen"], "in_latest_scan": job["id"] in getattr(self, "touched", set()),
                "platforms": platforms, "ats_only": ats_only, "new_to_source": new_to_source,
                "reposted": is_reposted, "work_mode": self.detect_work_mode(job),
                "sources": [{"platform": s["platform"], "url": s["url"], "posted_text": s.get("posted_text"), "via": s["via"]}
                            for s in job["sources"].values()],
                "apply_url": job.get("apply_url"), "applicants_text": job.get("applicants_text"), "applicants_n": job.get("applicants_n"),
                "badge": job.get("badge"), "seniority_level": job.get("seniority_level"), "employment_type": job.get("employment_type"),
                "closed": bool(job.get("closed")), "excerpt": job.get("excerpt") or (job.get("description") or "")[:700],
                "desc_chars": job.get("desc_chars") or len(job.get("description") or ""),
                "score": scored["score"], "matched": scored["matched"], "penalized": scored.get("penalized", []), "exp_years": scored.get("exp_years"), "excluded": scored["excluded"], "band": scored["band"],
            })
        out.sort(key=lambda j: (j["excluded"] is not None, -(j["score"]["total"]), j["posted_at"] or ""))
        primary, secondary = self.windows["primary_hours"], self.windows["secondary_hours"]

        def within(job, hours):
            posted = parse_iso(job["posted_at"])
            return posted is not None and age_hours(posted, now) <= hours

        qualified = [j for j in out if not j["excluded"] and not j["closed"]]
        q30, q72 = [j for j in qualified if within(j, primary)], [j for j in qualified if within(j, secondary)]
        if finished:
            for field, roles in (("qualified_primary", q30), ("qualified_secondary", q72)):
                for status in self.ats_status.values():
                    if status.get("listings_read"):
                        status[field] = 0
                for job in roles:
                    if not job["in_latest_scan"]:
                        continue
                    keys = {v[4:] for s in jobs[job["id"]]["sources"].values()
                            if s.get("via_run") == iso(self.started) for v in s["via"] if v.startswith("ats:")}
                    for key in keys:
                        status = self.ats_status.get(key, {})
                        if status.get("listings_read"):
                            status[field] += 1
        self.funnel.update(
            observations=len(self.observations) if finished else self.funnel.get("observations", 0), roles_in_archive=len(jobs), published=len(out), dropped_low_relevance=dropped,
            qualified_total=len(qualified), qualified_primary=len(q30), qualified_secondary=len(q72),
            tier1_primary=sum(1 for j in q30 if j["band"] == "Tier 1"), tier2_primary=sum(1 for j in q30 if j["band"] == "Tier 2"),
            tier3_primary=sum(1 for j in q30 if j["band"] == "Tier 3"),
        )
        li_queries = [q for q in self.queries if q["kind"] in ("company", "skill")]
        li_ok = sum(1 for q in li_queries if q.get("state") == "ok")
        portals = self.portal_counts()
        ats_ok = portals["ok"]
        if finished:  # an offline rescore must preserve the original source counters
            self.sources.setdefault("linkedin", {}).update(
                queries=len(li_queries), ok=li_ok, capped=sum(1 for q in li_queries if q.get("capped")),
                throttle_events=self.guard.events, aborted=self.guard.aborted, requests=self.li_http.requests,
                state="not_run" if not li_queries else "ok" if li_ok == len(li_queries) else "partial" if li_ok else "failed",
            )
        day_ago = iso(now - timedelta(hours=24))
        self.sources["ats"] = {"configured": len(self.ats_status), "ok": ats_ok, "tried": portals["tried"], "not_due": portals["not_due"],
                               "read_24h": sum(1 for k in self.ats_status if (self.archive["sources"].get("ats:" + k, {}).get("last_ok") or "") >= day_ago),
                               "state": portals["state"]}
        run_id = os.environ.get("GITHUB_RUN_ID")
        repo = os.environ.get("GITHUB_REPOSITORY")
        status = {
            "schema": 1, "state": "complete" if finished else "running", "started": iso(self.started), "finished": iso(now) if finished else None,
            "duration_seconds": round((now - self.started).total_seconds()), "trigger": os.environ.get("SCAN_TRIGGER") or os.environ.get("GITHUB_EVENT_NAME") or "local",
            "run_id": run_id, "run_url": f"https://github.com/{repo}/actions/runs/{run_id}" if run_id and repo else None,
            "secondary_window_used": self.secondary_used, "phases": [{k: v for k, v in p.items() if not k.startswith("_")} for p in self.phases],
            "sources": self.sources, "funnel": self.funnel, "queries": self.queries, "ats": self.ats_status,
            "coverage_note": "Counts reflect what public, logged-out sources returned to this runner. A failed, capped or blocked source is a gap, not zero vacancies.",
        }
        if finished:
            reads = self.archive.setdefault("search_reads", {})
            reads.update({q["id"]: iso(self.started) for q in li_queries if q.get("state") in ("ok", "partial")})
            save_json(DATA / "dropped_titles.json", {"scan_started": iso(self.started), "titles": sorted(
                self.dropped_titles.values(), key=lambda d: (d["company"].lower(), d["title"].lower()))}, indent=1)
            self.archive["history"] = (self.archive["history"] + [{
                "started": status["started"], "duration_seconds": status["duration_seconds"], "trigger": status["trigger"],
                "qualified_primary": len(q30), "qualified_secondary": len(q72), "linkedin_ok": li_ok, "linkedin_queries": len(li_queries),
                "ats_ok": ats_ok, "observations": len(self.observations),
            }])[-45:]
        status["history"] = self.archive["history"]
        save_json(DATA / "jobs.json", {"generated_at": iso(now), "scan_started": iso(self.started), "jobs": out})
        save_descriptions(DATA / "descriptions.json", out, self.__dict__.get("full_text", {}))
        save_json(DATA / "status.json", status, indent=1)
        save_json(DATA / "config.json", self.site_config())
        save_json(ARCHIVE, self.archive)
        from .digest import write_digest
        write_digest(out, status, self.scoring, now)
        return status

    def site_config(self):
        learned = self.archive.get("learned", {})
        employers = []
        for emp in self.employers["employers"]:
            entry = {k: emp.get(k) for k in ("n", "id", "name", "category", "tier", "focus", "conditional", "query", "careers_url", "same_as", "note")}
            entry["ats_type"] = (emp.get("ats") or {}).get("type")
            known = learned.get(emp.get("same_as") or emp["id"], {})
            entry["linkedin_slug"] = known.get("linkedin_slug")
            entry["linkedin_ids"] = [h["id"] for h in known.get("linkedin_ids") or []]
            terms = self.search["linkedin"]["company_terms"]
            entry["linkedin_keywords"] = linkedin.or_terms(terms) if entry["linkedin_ids"] else linkedin.company_keywords(emp["query"], terms)
            employers.append(entry)
        return {"categories": self.employers["categories"], "tiers": self.employers["tiers"], "employers": employers,
                "scoring": self.scoring, "search": self.search}

    # ------------------------------------------------------------ run
    def write_shard(self, path):
        guard = {k: getattr(self.guard, k) for k in ("aborted", "cooled", "strikes", "events")}
        payload = {"schema": 1, "guard": guard, "started": iso(self.started), "requests": self.li_http.requests,
                   "queries": self.queries, "observations": self.observations}
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload, default=datetime.isoformat), encoding="utf-8")

    def read_shards(self, pattern):
        directory = Path(pattern)
        paths = directory.glob('*.json') if directory.is_dir() else map(Path, glob.glob(pattern))
        outcomes, seen, aborted_flags = {}, set(), []
        for path in sorted(paths):
            shard = json.loads(path.read_text(encoding="utf-8"))
            if shard.get("schema") != 1:
                raise ValueError(f"Unsupported LinkedIn shard: {path}")
            fresh = [q for q in shard["queries"] if q["id"] not in outcomes]
            if not fresh:
                continue
            self.li_http.requests += shard["requests"]
            guard = shard["guard"]
            aborted_flags.append(bool(guard.get("aborted")))
            self.guard.cooled |= guard["cooled"]
            self.guard.events = max(self.guard.events, guard["events"])
            self.guard.strikes = guard["strikes"]
            outcomes.update((q["id"], q) for q in fresh)
            for row in shard["observations"]:
                key = (row["via"], row["job_id"])
                if key in seen:
                    continue
                seen.add(key)
                row["seen_at"] = parse_iso(row["seen_at"])
                if row["estimate"]:
                    *dates, precision = row["estimate"]
                    row["estimate"] = (*map(parse_iso, dates), precision)
                self.observations.append(row)
        self.guard.aborted = bool(aborted_flags) and all(aborted_flags)
        return outcomes

    def run(self):
        args = self.args
        if args.init or args.rescore:
            self.touched = set()
            status = load_json(DATA / "status.json")
            if args.rescore and status and status.get("state") == "complete":
                self.phases, self.queries, self.ats_status = status.get("phases", []), status.get("queries", []), status.get("ats", {})
                self.sources, self.funnel = status.get("sources", {}), status.get("funnel", {})
                self.started = parse_iso(status.get("started")) or self.started
                self.guard.events = self.sources.get("linkedin", {}).get("throttle_events", 0)
                self.touched = {j["id"] for j in (load_json(DATA / "jobs.json", {}) or {}).get("jobs", []) if j.get("in_latest_scan")}
                self.publish_rescore(status)
            else:
                save_json(DATA / "config.json", self.site_config())
                if not (DATA / "status.json").exists():
                    save_json(DATA / "status.json", {"schema": 1, "state": "never_run", "history": []}, indent=1)
                    save_json(DATA / "jobs.json", {"generated_at": None, "jobs": []})
            return

        if getattr(args, "ats_shard_out", None):
            with Budget(args.ats_minutes * 60) as ats_budget:
                self.run_ats(ats_budget)
            self.write_ats_shard(args.ats_shard_out)
            return

        company, skill = self.linkedin_queries()
        primary = float(getattr(args, "window_hours", None) or self.windows["primary_hours"])
        secondary = self.windows["secondary_hours"]
        li_budget = Budget(args.linkedin_minutes * 60)
        detail_budget = Budget(args.detail_minutes * 60)

        outcomes = self.read_shards(args.linkedin_shards_in) if args.linkedin_shards_in else None
        if args.linkedin_shard_out and os.environ.get("LINKEDIN_PRIOR_GUARD"):
            prior = json.loads(os.environ["LINKEDIN_PRIOR_GUARD"])
            for key in ("aborted", "cooled", "strikes", "events"):
                setattr(self.guard, key, prior[key])
            self.guard.reopen()

        def primary_search(queries):
            if outcomes is None:
                return self.run_linkedin(queries, primary, li_budget)
            for q in queries:
                self.queries.append(outcomes.get(q["id"], {**q, "window_hours": primary, "state": "skipped_missing_shard", "returned": 0}))
            return sum(outcomes.get(q["id"], {}).get("state") == "ok" for q in queries)

        p1 = self.phase(1, "LinkedIn skill searches")
        with li_budget:
            done = primary_search(skill)
        self.close(p1, "ok" if done == len(skill) else "partial" if done else "failed", queries=len(skill), completed=done, window_hours=primary,
                   **self.search_counts(len(skill)))

        p2 = self.phase(2, "LinkedIn company scans")
        with li_budget:
            resolved = self.prepare_companies(company)
            done = primary_search(company)
        self.close(p2, "ok" if done == len(company) else "partial" if done else "failed", queries=len(company), completed=done,
                   window_hours=primary, company_filter=resolved, keyword_fallback=len(company) - resolved,
                   searched_daily=self.deferred_daily, **self.search_counts(len(company)))

        if args.linkedin_shard_out:
            self.write_shard(args.linkedin_shard_out)
            return

        self.merge()
        with detail_budget:
            self.enrich(detail_budget)
        found = self.qualified_in_window(primary)
        self.funnel["qualified_primary_before_supplement"] = found
        if found < self.windows["secondary_trigger_below"] and not args.no_secondary:
            self.secondary_used = True
            p2b = self.phase("2b", f"Secondary window ({secondary}h) volume supplement")
            if outcomes is not None:
                # Sharded run: scan executes on a fresh VM, so reset the guard and focus on high-yield skill queries.
                self.guard = linkedin.ThrottleGuard(waits=(12, 30), cooloff=90, max_strikes=6)
                supp_queries = skill
            else:
                supp_queries = skill + company
            with li_budget:
                done = self.run_linkedin(supp_queries, secondary, li_budget)
            self.close(p2b, "ok" if done == len(supp_queries) else "partial" if done else "failed",
                       reason=f"only {found} roles cleared the threshold in {primary}h", queries=len(supp_queries), completed=done,
                       **self.search_counts(len(supp_queries)))

        p3 = self.phase(3, "Naukri.com")
        rows, nk = naukri.scan(Http(min_gap=1, max_gap=2), self.search.get("naukri", {}).get("skill_searches"))
        seen_at = now_utc()
        for row in rows:
            bounds = row.pop("_bounds", None)
            self.observe(row, seen_at, posted_estimate(seen_at, bounds, 24), "naukri", assume_india=True)
        self.sources["naukri"] = nk
        self.close(p3, "ok" if nk["state"] == "ok" else "manual", **{("source_state" if k == "state" else k): v for k, v in nk.items()})

        p4 = self.phase(4, "Career-portal (ATS) checks")
        if getattr(args, "ats_shards_in", None):
            shards_loaded = self.read_ats_shards(args.ats_shards_in)
            local_read = self.add_local_workday()
            self.list_unscanned_portals()
            counts = self.portal_counts()
            self.close(p4, counts["state"], portals=len(self.ats_status), contacted=counts["tried"], responded=counts["ok"], shards=shards_loaded, local_workday=local_read)
        else:
            with Budget(args.ats_minutes * 60) as ats_budget:
                self.run_ats(ats_budget)
            counts = self.portal_counts()
            self.close(p4, counts["state"], portals=len(self.ats_status), contacted=counts["tried"], responded=counts["ok"])

        p5 = self.phase(5, "Deduplication, enrichment and ranking")
        touched = self.merge()
        with detail_budget:
            detail = self.enrich(detail_budget)
        with li_budget, Budget(min(60, li_budget.left)) as lookup_budget:
            refresh = self.refresh_company_ids(company, lookup_budget)
        self.sources["linkedin"] = {"details": detail, "id_refresh": refresh}
        self.close(p5, "ok" if not detail["failed"] and not detail["unread"] else "partial", unique_roles=len(touched), descriptions=detail)

        p6 = self.phase(6, "Scoring, top-10 digest and publication")
        self.close(p6, "ok")
        status = self.publish()
        print("\nFunnel:", status["funnel"], flush=True)

    def publish_rescore(self, previous):
        status = self.publish(finished=False)
        for field in ("state", "finished", "duration_seconds", "trigger", "run_id", "run_url", "secondary_window_used"):
            status[field] = previous.get(field)
        status["rescored_at"] = iso(now_utc())
        save_json(DATA / "status.json", status, indent=1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--init", action="store_true", help="write site config and an empty state without scanning")
    parser.add_argument("--rescore", action="store_true", help="re-apply scoring to the archive without any network calls")
    parser.add_argument("--max-queries", type=int, default=0, help="limit queries per phase (smoke test")
    parser.add_argument("--max-details", type=int, default=int(os.environ.get("MAX_DETAILS", 450)))
    parser.add_argument("--no-secondary", action="store_true")
    parser.add_argument("--window-hours", type=float, default=None, help="override LinkedIn primary lookback window in hours")
    parser.add_argument("--linkedin-minutes", type=float, default=float(os.environ.get("LINKEDIN_MINUTES", 40)))
    parser.add_argument("--detail-minutes", type=float, default=float(os.environ.get("DETAIL_MINUTES", 22)))
    parser.add_argument("--ats-minutes", type=float, default=float(os.environ.get("ATS_MINUTES", 20)))
    parser.add_argument("--ats-mode", choices=("all", "workday", "non_workday"), default="all")
    parser.add_argument("--ats-start", type=int, default=0)
    parser.add_argument("--ats-end", type=int, default=None)
    parser.add_argument("--workday-rotate", type=int, default=0, metavar="N",
                        help="with --ats-mode workday: scan only the N portals untried for longest, skipping any read in the last 20 hours")
    for kind in ("employer", "skill"):
        parser.add_argument(f"--{kind}-start", type=int, default=0, help="inclusive index")
        parser.add_argument(f"--{kind}-end", type=int, default=None, help="exclusive index")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--linkedin-shard-out", type=Path)
    modes.add_argument("--linkedin-shards-in", metavar="GLOB_OR_DIR")
    ats_modes = parser.add_mutually_exclusive_group()
    ats_modes.add_argument("--ats-shard-out", type=Path)
    ats_modes.add_argument("--ats-shards-in", metavar="GLOB_OR_DIR")
    args = parser.parse_args()
    for kind in ("employer", "skill"):
        start, end = getattr(args, f"{kind}_start"), getattr(args, f"{kind}_end")
        if start < 0 or (end is not None and end < start):
            parser.error(f"{kind} range must satisfy 0 <= start <= end")
    if args.ats_start < 0 or (args.ats_end is not None and args.ats_end < args.ats_start):
        parser.error("ats range must satisfy 0 <= start <= end")
    if (args.linkedin_shard_out or args.linkedin_shards_in or args.ats_shard_out or args.ats_shards_in) and (args.init or args.rescore):
        parser.error("shard modes cannot be combined with --init or --rescore")
    Scan(args).run()


if __name__ == "__main__":
    main()
