"""Public remote job-board API adapters (India & Worldwide/APAC remote-eligible).

All adapters enforce strict India or unrestricted worldwide/APAC location checks
and pass full descriptions so the core 8+ yrs / SAS / Python / SQL / Excel scorer
can evaluate every candidate honestly without relaxing any constraint.
"""
from __future__ import annotations

import email.utils
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

from .common import Budget, Http, clean_text, iso, stable_id

HIMALAYAS_QUERIES = [
    {"q": "analytics", "country": "India"},
    {"q": "data analyst", "country": "India"},
    {"q": "business intelligence", "country": "India"},
    {"q": "data science", "country": "India"},
    {"q": "analytics manager", "country": "India"},
    {"q": "director analytics", "country": "India"},
    {"q": "head of data", "country": "India"},
    {"q": "reporting", "country": "India"},
    {"q": "analytics", "worldwide": "true"},
    {"q": "data analyst", "worldwide": "true"},
    {"q": "business intelligence", "worldwide": "true"},
    {"q": "head of data", "worldwide": "true"},
]

JOBICY_QUERIES = [
    {"count": 50, "industry": "data-science"},
    {"count": 50, "tag": "analytics"},
    {"count": 50, "tag": "business-intelligence"},
]


def _ts_iso(val) -> str | None:
    if isinstance(val, (int, float)) and val > 0:
        return iso(datetime.fromtimestamp(val, timezone.utc))
    return None


def himalayas(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    from .ats import RELEVANT, _row

    seen, rows = set(), []
    queries = cfg.get("queries") or HIMALAYAS_QUERIES
    pages = int(cfg.get("pages", 2))
    any_ok = False
    last_err = None
    for q in queries:
        if budget.spent:
            return rows, "budget_exhausted" if any_ok else "budget_exhausted"
        for page in range(pages):
            params = {**q, "limit": 20, "offset": page * 20}
            try:
                resp = http.get("https://himalayas.app/jobs/api/search", params=params, headers={"Accept": "application/json"})
            except Exception as exc:
                last_err = f"{type(exc).__name__}: {exc}"[:120]
                break
            if resp.status_code != 200:
                last_err = f"http_{resp.status_code}"
                break
            any_ok = True
            try:
                batch = resp.json().get("jobs") or []
            except ValueError:
                break
            if not batch:
                break
            for job in batch:
                title = job.get("title") or ""
                if not RELEVANT.search(title):
                    continue
                locs = job.get("locationRestrictions") or []
                is_india = any("india" in str(x).lower() for x in locs)
                is_worldwide = not locs
                if not (is_india or is_worldwide):
                    continue
                gid = str(job.get("guid") or job.get("applicationLink") or stable_id(job.get("companyName", ""), title))
                if gid in seen:
                    continue
                seen.add(gid)
                url = job.get("applicationLink") or job.get("guid") or ""
                if not url:
                    continue
                loc_str = "Remote - India" if is_india else "Remote - Worldwide (India-eligible)"
                desc = clean_text(job.get("description") or job.get("excerpt") or "")
                seniority = ", ".join(x for x in (job.get("seniority") or []) if isinstance(x, str))
                rows.append(
                    _row(
                        job.get("companyName") or emp["name"],
                        title,
                        loc_str,
                        url,
                        stable_id(gid),
                        "himalayas",
                        posted_iso=_ts_iso(job.get("pubDate")),
                        description=desc,
                        apply_url=job.get("applicationLink") or url,
                        seniority_level=seniority,
                        work_mode="remote",
                    )
                )
            if len(batch) < 20:
                break
    return rows, ("ok" if any_ok else (last_err or "error"))


def jobicy(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    from .ats import RELEVANT, _row, is_india_or_global_remote

    seen, rows = set(), []
    queries = cfg.get("queries") or JOBICY_QUERIES
    any_ok = False
    last_err = None
    for params in queries:
        if budget.spent:
            return rows, "budget_exhausted"
        try:
            resp = http.get("https://jobicy.com/api/v2/remote-jobs", params=params, headers={"Accept": "application/json"})
        except Exception as exc:
            last_err = f"{type(exc).__name__}: {exc}"[:120]
            continue
        if resp.status_code != 200:
            last_err = f"http_{resp.status_code}"
            continue
        any_ok = True
        try:
            jobs = resp.json().get("jobs") or []
        except ValueError:
            continue
        for job in jobs:
            title = clean_text(job.get("jobTitle") or "")
            geo = job.get("jobGeo") or ""
            loc_kind = is_india_or_global_remote(geo)
            if not loc_kind or not RELEVANT.search(title):
                continue
            jid = str(job.get("id") or job.get("url") or stable_id(job.get("companyName", ""), title))
            if jid in seen:
                continue
            seen.add(jid)
            loc_str = geo if loc_kind == "india" else f"{geo} (Global Remote)".strip()
            pub_raw = job.get("pubDate") or ""
            posted_iso = None
            if pub_raw:
                try:
                    dt = datetime.fromisoformat(str(pub_raw).strip().replace("Z", "+00:00"))
                    posted_iso = iso(dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc))
                except ValueError:
                    try:
                        posted_iso = iso(email.utils.parsedate_to_datetime(str(pub_raw)))
                    except Exception:
                        pass
            desc = clean_text(job.get("jobDescription") or job.get("jobExcerpt") or "")
            rows.append(
                _row(
                    clean_text(job.get("companyName") or emp["name"]),
                    title,
                    loc_str,
                    job.get("url") or "",
                    jid,
                    "jobicy",
                    posted_iso=posted_iso,
                    description=desc,
                    seniority_level=job.get("jobLevel") or "",
                    work_mode="remote",
                )
            )
    return rows, ("ok" if any_ok else (last_err or "error"))


def weworkremotely(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    from .ats import RELEVANT, _row, is_india_or_global_remote

    resp = http.get("https://weworkremotely.com/remote-jobs.rss", headers={"Accept": "application/rss+xml,application/xml,text/xml"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    try:
        root = ET.fromstring(resp.text or "")
    except ET.ParseError:
        return [], "unexpected_response"
    rows, seen = [], set()
    for item in root.findall(".//item"):
        raw_title = (item.findtext("title") or "").strip()
        region = (item.findtext("region") or "").strip()
        link = (item.findtext("link") or "").strip()
        if not raw_title or not link or link in seen:
            continue
        if ":" in raw_title:
            company, title = [x.strip() for x in raw_title.split(":", 1)]
        else:
            company, title = emp["name"], raw_title
        loc_kind = is_india_or_global_remote(region)
        if not loc_kind or not RELEVANT.search(title):
            continue
        seen.add(link)
        pub_iso = None
        pub_raw = (item.findtext("pubDate") or "").strip()
        if pub_raw:
            try:
                dt = email.utils.parsedate_to_datetime(pub_raw)
                pub_iso = iso(dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc))
            except Exception:
                pass
        loc_str = region if loc_kind == "india" else f"{region} (Global Remote)".strip()
        desc = clean_text(item.findtext("description") or "")
        jid = stable_id(link)
        rows.append(
            _row(
                company,
                title,
                loc_str,
                link,
                jid,
                "weworkremotely",
                posted_iso=pub_iso,
                description=desc,
                work_mode="remote",
            )
        )
    return rows, "ok"


def remoteok(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    from .ats import RELEVANT, _row, is_india_or_global_remote

    resp = http.get("https://remoteok.com/api", headers={"Accept": "application/json"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    try:
        raw = resp.json()
    except ValueError:
        return [], "unexpected_response"
    if not isinstance(raw, list):
        return [], "unexpected_response"
    rows, seen = [], set()
    for job in raw:
        if not isinstance(job, dict) or not job.get("position"):
            continue
        title = job.get("position") or ""
        loc = (job.get("location") or "").strip()
        if loc:
            loc_kind = is_india_or_global_remote(loc)
            if not loc_kind:
                continue
        else:
            loc_kind = "remote_global"
        if not RELEVANT.search(title):
            continue
        jid = str(job.get("id") or job.get("url") or stable_id(job.get("company", ""), title))
        if jid in seen:
            continue
        seen.add(jid)
        loc_str = loc if loc_kind == "india" else (f"{loc} (Global Remote)" if loc else "Remote - Worldwide (India-eligible)")
        posted_iso = None
        if job.get("date"):
            try:
                dt = datetime.fromisoformat(str(job["date"]).strip().replace("Z", "+00:00"))
                posted_iso = iso(dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc))
            except ValueError:
                pass
        elif job.get("epoch"):
            posted_iso = _ts_iso(job.get("epoch"))
        desc = clean_text(job.get("description") or "")
        url = job.get("apply_url") or job.get("url") or ""
        if url.startswith("/"):
            url = f"https://remoteok.com{url}"
        rows.append(
            _row(
                job.get("company") or emp["name"],
                title,
                loc_str,
                url,
                jid,
                "remoteok",
                posted_iso=posted_iso,
                description=desc,
                apply_url=job.get("apply_url") or url,
                work_mode="remote",
            )
        )
    return rows, "ok"
