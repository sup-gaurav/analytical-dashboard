"""Scoring, tiering and exclusion rules (Section 1 tiers + Section 3.4).

Every number here comes from config/scoring.json so the dashboard can show the
same logic it was scored with.
"""
from __future__ import annotations

import re

from .common import CONFIG, load_json, norm, norm_company


def _rx(pattern: str):
    return re.compile(pattern, re.I)


class Scorer:
    def __init__(self, scoring: dict, employers: dict):
        self.cfg = scoring
        self.employers = {e["id"]: e for e in employers["employers"]}
        self.single, self.multi = {}, []
        for emp in employers["employers"]:
            target = self.employers[emp["same_as"]] if emp.get("same_as") else emp
            for alias in emp["aliases"]:
                key = norm(alias)
                if " " in key:
                    self.multi.append((re.compile(r"\b" + re.escape(key) + r"\b"), target))
                else:
                    self.single[key] = target
        role = scoring["role"]
        self.role_classes = [(name, role[name], [_rx(p) for p in role[name]["patterns"]]) for name in ("core", "risk", "strong", "adjacent", "weak") if name in role]
        self.skill_groups = [
            (name, grp, [(label, _rx(pat)) for label, pat in grp["terms"].items()])
            for name, grp in scoring["skills"].items() if isinstance(grp, dict)
        ]
        pen = scoring.get("penalties") or {}
        self.penalty_each = pen.get("each", 0)
        self.penalty_cap = pen.get("cap", 0)
        self.penalty_langs = [(label, _rx(pat)) for label, pat in (pen.get("languages") or {}).items()]
        sen = scoring["seniority"]
        self.levels = [(lvl, _rx(lvl["pattern"])) for lvl in sen["levels"]]
        self.overrides = [(_rx(o["pattern"]), o["level"]) for o in sen.get("overrides", [])]
        loc = scoring["location"]
        self.cities = []
        for group in ("primary", "secondary"):
            for city, pattern in loc[group]["cities"].items():
                self.cities.append((city, group, loc[group]["points"], _rx(pattern)))
        self.remote_rx, self.india_rx = _rx(loc["remote"]["pattern"]), _rx(loc["other_india"]["pattern"])
        self.exclusions = [
            (x, _rx(x["title"]), _rx(x["unless_title"]) if x.get("unless_title") else None)
            for x in scoring["exclusions"] if x.get("title")
        ]
        emp_cfg = scoring["employer"]
        self.fin_rx = _rx(emp_cfg["financial_hint"])
        self.top_tier = set(emp_cfg["top_tier_ids"])
        self.tier1_tiers = set(emp_cfg["tier1_firm_tiers"])
        exp_cfg = scoring.get("experience") or {}
        self.min_exp_years = exp_cfg.get("min_years", 8)
        self.min_range_floor = exp_cfg.get("min_range_floor", 6)
        self.max_exp_years = exp_cfg.get("max_plausible_years", 25)
        self.gcc_source_names = set()
        for src_emp in (load_json(CONFIG / "gcc_listing_sources.json", []) or []):
            nm = src_emp.get("name") or ""
            if nm:
                self.gcc_source_names.add(norm(nm))
                self.gcc_source_names.add(norm_company(nm))

    # ------------------------------------------------------------ experience
    _EXP_RANGE_RX = re.compile(
        r"\b(\d{1,2})\s*(?:\+|plus)?\s*(?:-|–|—|\bto\b)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?\.?)\b", re.I
    )
    _EXP_PLUS_RX = re.compile(
        r"\b(\d{1,2})\s*(?:\+|plus)\s*(?:years?|yrs?\.?)\b", re.I
    )
    _EXP_PREFIX_RX = re.compile(
        r"\b(?:minimum|min\.?|at least|over|more than|requiring|requires|required|experience\s*(?:of|is|:|-|—)?\s*(?:at least|minimum|min\.?|over)?)\s*(?:of\s+)?(\d{1,2})\s*\+?\s*(?:years?|yrs?\.?)\b",
        re.I,
    )
    _EXP_WORDS_RX = re.compile(
        r"\b(\d{1,2})\s*(?:years?|yrs?\.?)\s*(?:\+\s*)?(?:of\s+)?(?:[\w/&,-]+\s+){0,4}?(?:experience|exp\.?)\b", re.I
    )
    _EXP_CTX_RX = re.compile(
        r"\b(?:exp(?:erience)?|minimum|min\.?|at least|requir(?:ed|es|ing)|hands[- ]on|relevant|total|overall|professional|prior|proven)\b",
        re.I,
    )
    _EXP_IGNORE_BEFORE_RX = re.compile(
        r"(?:\bpast|\blast|\bprevious|\bover the|\bnext|\bwithin|\bheritage|\bhistory|\bfounded|\blegacy|\bfor over|\bcelebrat\w*|\bserving|\bfiscal)\s*$",
        re.I,
    )
    _EXP_IGNORE_AFTER_RX = re.compile(
        r"^\s*(?:of\s+)?(?:[\w-]+\s+){0,2}(?:heritage|history|legacy|roadmap|strategy|plan|vision|bond|term|period|warranty|lease|anniversary|old|track record|excellence|innovation)\b",
        re.I,
    )

    _EXP_WORD_NUM_MAP = {"eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "fifteen": 15}
    _EXP_WORD_NUM_RX = re.compile(
        r"\b(eight|nine|ten|eleven|twelve|fifteen)\s*\+?\s*(?:years?|yrs?\.?)\s*(?:of\s+)?(?:[\w/&,-]+\s+){0,4}?(?:experience|exp\.?)\b",
        re.I,
    )

    def extract_experience(self, text: str) -> dict | None:
        """Extract the primary required experience (min/max years) while ignoring non-experience phrases."""
        if not text:
            return None
        title_end = text.find("\n")
        if title_end < 0:
            title_end = len(text)
        candidates: list[tuple[int, int | None, str]] = []

        def consider(lo: int, hi: int | None, start: int, end: int, need_ctx: bool):
            if lo < 0 or lo > self.max_exp_years:
                return
            if lo == 0 and hi is None:
                return
            if hi is not None and (hi < lo or hi > self.max_exp_years):
                return
            before = text[max(0, start - 32):start]
            after = text[end:min(len(text), end + 36)]
            if self._EXP_IGNORE_BEFORE_RX.search(before) or self._EXP_IGNORE_AFTER_RX.search(after):
                return
            if need_ctx and start >= title_end:
                window = text[max(0, start - 45):min(len(text), end + 45)]
                if not self._EXP_CTX_RX.search(window):
                    return
            snippet = f"{lo}–{hi} yrs" if hi is not None else f"{lo}+ yrs"
            candidates.append((lo, hi, snippet))

        for m in self._EXP_RANGE_RX.finditer(text):
            consider(int(m.group(1)), int(m.group(2)), m.start(), m.end(), need_ctx=True)
        for m in self._EXP_PLUS_RX.finditer(text):
            # avoid double-counting upper bound of a range like "5-8+ years"
            if re.search(r"(?:-|–|—|\bto\b)\s*$", text[max(0, m.start() - 6):m.start()], re.I):
                continue
            consider(int(m.group(1)), None, m.start(), m.end(), need_ctx=False)
        for m in self._EXP_PREFIX_RX.finditer(text):
            consider(int(m.group(1)), None, m.start(), m.end(), need_ctx=False)
        for m in self._EXP_WORDS_RX.finditer(text):
            if re.search(r"(?:-|–|—|\bto\b)\s*$", text[max(0, m.start() - 6):m.start()], re.I):
                continue
            consider(int(m.group(1)), None, m.start(), m.end(), need_ctx=False)
        for m in self._EXP_WORD_NUM_RX.finditer(text):
            consider(self._EXP_WORD_NUM_MAP[m.group(1).lower()], None, m.start(), m.end(), need_ctx=False)

        if not candidates:
            return None
        best_min, best_max, best_text = max(candidates, key=lambda c: (c[0], c[1] if c[1] is not None else 0))
        return {"min": best_min, "max": best_max, "text": best_text}

    # ------------------------------------------------------------ employer
    def match_employer(self, company: str):
        full = norm(company)
        if not full:
            return None
        hit = self.single.get(full) or self.single.get(norm_company(company))
        if hit:
            return hit
        for rx, emp in self.multi:
            if rx.search(full):
                return emp
        return None

    # ------------------------------------------------------------ location
    def locate(self, location, assume_india: bool):
        if isinstance(location, str):
            text = location
        else:
            text = " ; ".join(str(x) for x in (location or []) if x)
        found = [(city, group, pts) for city, group, pts, rx in self.cities if rx.search(text)]
        if found:
            best = max(found, key=lambda f: f[2])
            return {"city": best[0], "cities": [f[0] for f in found], "group": best[1], "points": best[2], "india": True}
        loc = self.cfg["location"]
        india = bool(self.india_rx.search(text))
        if self.remote_rx.search(text) and (india or assume_india):
            return {"city": "Remote / hybrid", "cities": ["Remote / hybrid"], "group": "remote", "points": loc["remote"]["points"], "india": True}
        if india or (assume_india and not text.strip()) or assume_india:
            return {"city": "Other India", "cities": ["Other India"], "group": "other", "points": loc["other_india"]["points"], "india": True}
        return {"city": "Outside India", "cities": [], "group": "none", "points": 0, "india": False}

    # ------------------------------------------------------------ pieces
    def role_fit(self, title: str):
        low = norm(title).replace(" 9", " 9")
        raw = (title or "").lower()
        for name, cfg, patterns in self.role_classes:
            if any(p.search(raw) or p.search(low) for p in patterns):
                return name, cfg
        return None, None

    def skills(self, text: str):
        matched, points = {}, 0
        for name, grp, terms in self.skill_groups:
            hits = [label for label, rx in terms if rx.search(text)]
            matched[name] = hits
            points += min(grp["cap"], len(hits) * grp["each"])
        return points, matched

    def penalties(self, text: str):
        hits = [label for label, rx in self.penalty_langs if rx.search(text)]
        pts = min(self.penalty_cap, len(hits) * self.penalty_each)
        return pts, hits

    def seniority(self, title: str):
        low = (title or "").lower()
        for rx, index in self.overrides:
            if rx.search(low):
                return self.levels[index][0]
        for level, rx in self.levels:
            if rx.search(low):
                return level
        return None

    def freshness(self, age_hours, applicants):
        cfg = self.cfg["freshness"]
        pts = cfg["unknown_age_points"]
        if age_hours is not None:
            pts = next((b["points"] for b in cfg["age_points"] if age_hours <= b["max_hours"]), 0)
        bonus = cfg["unknown_applicant_points"]
        if applicants is not None:
            bonus = next((b["points"] for b in cfg["applicant_points"] if applicants <= b["max"]), 0)
        return min(self.cfg["weights"]["freshness"], pts + bonus)

    # ------------------------------------------------------------ main
    def title_exclusion(self, title: str, emp):
        low = (title or "").lower()
        for rule, rx, unless in self.exclusions:
            if not rx.search(low):
                continue
            if unless and unless.search(low):
                if rule.get("unless_top_tier_only") and not (emp and emp["id"] in self.top_tier):
                    return rule["id"]
                continue
            return rule["id"]
        return None

    def score(self, job: dict, age_hours=None):
        """Mutates and returns job with employer, location and score fields."""
        cfg, w = self.cfg, self.cfg["weights"]
        emp = self.match_employer(job.get("company", ""))
        title = job.get("title", "")
        desc = job.get("description") or ""
        place = self.locate(job.get("locations") or job.get("location", ""), job.get("assume_india", False))
        job.update(
            employer_id=emp["id"] if emp else None, category=emp["category"] if emp else None,
            tier=emp["tier"] if emp else None, city=place["city"], cities=place["cities"], city_group=place["group"],
        )
        cls, role_cfg = self.role_fit(title)
        if not cls and job.get("generic_candidate"):
            cls, role_cfg = "generic", cfg["role"]["generic"]
        if not cls:
            job["score"] = None
            job["excluded"] = "irrelevant"
            return job
        stored = job.get("skill_hits")
        if stored and len(desc) < 200:
            # description was read on an earlier scan; only its keyword hits are kept
            matched = stored
            skill_pts = sum(min(grp["cap"], len(stored.get(name, [])) * grp["each"]) for name, grp, _ in self.skill_groups)
            penalized = job.get("penalized_hits") or []
            penalty_pts = min(self.penalty_cap, len(penalized) * self.penalty_each)
            exp = job.get("exp_years") if "exp_years" in job else self.extract_experience(title + "\n" + (job.get("excerpt") or ""))
        else:
            combined = title + "\n" + desc
            skill_pts, matched = self.skills(combined)
            penalty_pts, penalized = self.penalties(combined)
            exp = self.extract_experience(title + "\n" + (desc or job.get("excerpt") or ""))
        core_hits = len(matched.get("sas", [])) + len(matched.get("core_stack", []))
        read = bool(stored) or len(desc) >= 200
        if cls == "generic":
            # e.g. "Manager" or "Assistant Vice President" at a target employer: only the description can classify it
            req = role_cfg.get("require")
            has_req = (req in matched.get("sas", []) or req in matched.get("core_stack", [])) if req else True
            enough = core_hits >= role_cfg["min_core_hits"] and has_req
            if not read or not enough:
                job["score"] = None
                job["excluded"] = "pending_description" if not read else "irrelevant"
                return job
        role_pts, cap = role_cfg["points"], role_cfg.get("cap", 100)
        if cls == "adjacent" and core_hits >= role_cfg["boost_core_hits"]:
            role_pts, cap = role_cfg["boost_points"], role_cfg["boost_cap"]
        title_only = len(desc) < 200 and not stored
        if title_only:
            skill_pts = round(w["skills"] * cfg["skills"]["title_only_scale"] * role_pts / w["role"])
        skill_pts = min(w["skills"], skill_pts)

        if emp:
            emp_pts = emp.get("points") or cfg["employer"]["tier_points"].get(emp["tier"], 10)
        elif norm(job.get("company", "")) in self.gcc_source_names or norm_company(job.get("company", "")) in self.gcc_source_names:
            emp_pts = 9
        else:
            emp_pts = cfg["employer"]["non_target_financial"] if self.fin_rx.search(job.get("company", "") + " " + (job.get("industries") or "")) else cfg["employer"]["non_target_other"]

        level = self.seniority(title)
        top_tier = bool(emp and emp["id"] in self.top_tier)
        tier1_firm = bool(emp and (emp["tier"] in self.tier1_tiers or top_tier))
        if level:
            sen_pts, sen_label, sen_cap = level["points"], level["label"], level.get("cap", 100)
            if tier1_firm and "tier1_points" in level:
                sen_pts, sen_cap = level["tier1_points"], level.get("tier1_cap", sen_cap)
            if top_tier and "top_tier_points" in level:
                sen_pts = level["top_tier_points"]
        else:
            sen_pts, sen_label, sen_cap = cfg["seniority"]["unknown_points"], "Not stated", cfg["seniority"]["unknown_cap"]
        cap = min(cap, sen_cap)
        if re.search(r"\bjunior\b|\bjr\b", title.lower()):
            cap = min(cap, cfg["junior_title_cap"])

        base = max(0, role_pts + skill_pts + emp_pts + sen_pts + place["points"] - penalty_pts)
        fresh = self.freshness(age_hours, job.get("applicants_n"))
        total = max(0, min(cap, base + fresh))

        li_sen = (job.get("seniority_level") or "").strip().lower()
        level_idx = next((i for i, (lvl, _) in enumerate(self.levels) if lvl is level), None)
        is_exec_or_avp = level_idx in (0, 1)
        is_senior_li = li_sen in ("director", "executive")

        exp_ok = bool(
            exp and (
                exp["min"] >= self.min_exp_years
                or (exp["max"] is not None and exp["max"] >= self.min_exp_years and exp["min"] >= self.min_range_floor)
            )
        )
        excluded = None
        if not place["india"]:
            excluded = "non_india"
        if not excluded:
            excluded = self.title_exclusion(title, emp)
        if not excluded and exp and not exp_ok:
            excluded = "low_experience"
        if not excluded and li_sen in ("entry level", "internship") and not is_exec_or_avp:
            excluded = "junior"
        if not excluded and (
            (level and level.get("require_min_exp"))
            or (level is None and cfg["seniority"].get("unknown_require_min_exp"))
        ):
            if not exp_ok and not is_senior_li:
                excluded = "analyst_level"
        if not excluded and li_sen == "associate" and level_idx not in (0, 1, 2, 3) and not exp_ok:
            excluded = "analyst_level"
        if (not excluded and cls == "adjacent" and read and core_hits < role_cfg["context_core_hits"]
                and not re.search(role_cfg["context_title"], title.lower())):
            excluded = "no_analytical_context"
        if not excluded and level and level.get("junior") and not top_tier:
            excluded = "junior_grade"
        if not excluded and total < cfg["threshold"]:
            excluded = "below_threshold"

        job["score"] = {
            "total": total, "base": base, "cap": cap, "role": role_pts, "skills": skill_pts, "penalty": penalty_pts,
            "employer": emp_pts, "seniority": sen_pts, "location": place["points"], "fresh": fresh,
            "role_class": role_cfg["label"] + (" (analytical context in description)" if cls == "adjacent" and role_pts > role_cfg["points"] else ""),
            "seniority_label": sen_label, "title_only": title_only,
        }
        job["matched"] = matched
        job["penalized"] = penalized
        job["exp_years"] = exp
        job["excluded"] = excluded
        job["band"] = self.band(total) if not excluded else None
        return job

    def is_generic_title(self, title: str) -> bool:
        """A bare grade such as '3562971-Manager' or 'Assistant Vice President'."""
        words = re.sub(r"[^a-z ]+", " ", (title or "").lower()).split()
        return 0 < len(words) <= self.cfg["role"]["generic"]["max_words"] and self.seniority(title) is not None and not self.role_fit(title)[0]

    def band(self, total):
        for band in self.cfg["bands"]:
            if total >= band["min"]:
                return band["label"]
        return None
