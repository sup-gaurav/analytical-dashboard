"""Employer career-portal adapters (Section 3.2 Platform 3).

Each adapter uses the vendor's public JSON job feed. An adapter that fails, is
blocked or returns an unexpected shape is reported as a coverage gap, never as
zero vacancies.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

from .common import Budget, Http, Throttled, clean_text, iso, now_utc, parse_iso, relative_bounds

INDIA = re.compile(
    r"india|mumbai|bengaluru|bangalore|pune|gurugram|gurgaon|delhi|noida|hyderabad|chennai|kolkata|"
    r"ahmedabad|gandhinagar|gift city|jaipur|kochi|coimbatore|indore|chandigarh|thane|powai|"
    r"telangana|karnataka|maharashtra|tamil nadu|haryana|uttar pradesh|west bengal|gujarat|kerala|rajasthan|\bIN\b",
    re.I,
)
GULF_TARGET = re.compile(
    r"\bdubai\b|abu dhabi|united arab emirates|\buae\b|\briyadh\b|\bjeddah\b|saudi arabia|"
    r"\bdoha\b|\bqatar\b|\bmuscat\b|\boman\b|\bmanama\b|\bbahrain\b|kuwait",
    re.I,
)
GULF_COUNTRIES = {"AE", "SA", "QA", "OM", "BH", "KW"}
REMOTE_OPEN = re.compile(
    r"worldwide|anywhere|global|all regions|apac|asia[\s-]*pacific|middle east|remote[\s,-]*india|india[\s,-]*remote|pan[\s-]*india",
    re.I,
)
REMOTE_RESTRICTED = re.compile(
    r"\b(us|u\.s\.|usa|united states|north america|americas|canada|uk|u\.k\.|united kingdom|"
    r"europe|eu|emea|latam|latin america|australia|anz|germany|france|spain|poland|ireland|"
    r"netherlands|brazil|mexico|japan|korea|china|singapore only)\b",
    re.I,
)
RELEVANT = re.compile(
    r"analyst|analytics|business intelligence|\bbi\b|insights|reporting|decision scien|data scien|"
    r"head of (data|credit|risk|bi|insights|reporting|pricing)|chief data|director.{0,15}data|vp.{0,15}data|vice president.{0,15}data|avp.{0,15}data|"
    r"data strategy|data governance|pricing|actuarial|economist|statistician|"
    r"consult|specialist|strateg|quantitative|forecast|\bmis\b|applied scientist|"
    r"credit|\brisk\b|ifrs|\becl\b|\bbasel\b|\bccar\b|stress test|scorecard|model (validat|develop)|"
    r"(statistical|pd|lgd|ead) model|underwriting|fraud",
    re.I,
)
WORKDAY_INDIA = "c4f78be1a8f14da0ab49ce1162348a5e"
WORKDAY_UAE = "7b4fa1f369bd4604ba3692682fcbe345"
_NOT_INDIA = re.compile(
    r"indiana|indianapolis|indian head|,\s*IN\b|^IN\s*-\s*(?!Hyderabad|Bengaluru|Bangalore|Mumbai|Pune|Chennai|Gurugram|Gurgaon|Noida|Delhi|Kolkata)",
    re.I,
)
_INDIA_EXPLICIT = re.compile(
    r"\bindia\b|mumbai|bengaluru|bangalore|pune|gurugram|gurgaon|delhi|noida|hyderabad|chennai|kolkata|"
    r"ahmedabad|gandhinagar|gift city|jaipur|kochi|coimbatore|indore|chandigarh|thane|powai|trivandrum|"
    r"thiruvananthapuram|visakhapatnam|vadodara|nagpur|bhubaneswar|mysuru|mysore|mangalore|navi mumbai|"
    r"telangana|karnataka|maharashtra|tamil nadu|haryana|uttar pradesh|west bengal|gujarat|kerala|rajasthan|\bIND\b",
    re.I,
)
_LEADERSHIP = re.compile(
    r"\b(vp|vice president|svp|evp|avp|director|head|chief|principal|senior manager|sr\.?\s*manager|manager|lead|partner)\b",
    re.I,
)
_SR_ANALYST = re.compile(r"\b(senior|sr\.?)\s+(\w+\s+){0,2}(analyst|consultant)\b", re.I)
_SKIP_DETAIL = re.compile(
    r"\b(intern|internship|trainee|apprentice|fresher|campus|software engineer|backend engineer|frontend engineer|full[\s-]*stack|devops|sre)\b",
    re.I,
)
_WORKMODE_REMOTE = re.compile(r"\b(remote|work from home|wfh|anywhere)\b", re.I)
_WORKMODE_HYBRID = re.compile(r"\bhybrid\b", re.I)


def _is_india(text: str) -> bool:
    if not text:
        return False
    if _NOT_INDIA.search(text) and not _INDIA_EXPLICIT.search(text):
        return False
    return bool(INDIA.search(text))


def is_target_location(text: str, allow_global_remote: bool = False) -> bool:
    """Match India, target Gulf hubs, or (when enabled) unrestricted global/APAC remote postings."""
    if not text:
        return False
    if _is_india(text) or GULF_TARGET.search(text):
        return True
    if not allow_global_remote:
        return False
    if REMOTE_OPEN.search(text):
        return True
    if _WORKMODE_REMOTE.search(text):
        if REMOTE_RESTRICTED.search(text):
            return False
        if re.fullmatch(r"\s*remote\s*", text, re.I):
            return True
    return False


def _detect_work_mode(title: str = "", location: str = "") -> str | None:
    text = f"{title} {location}"
    if _WORKMODE_REMOTE.search(text):
        return "remote"
    if _WORKMODE_HYBRID.search(text):
        return "hybrid"
    return None


def _prioritize_details(rows: list[dict], settings: dict) -> list[dict]:
    """Pick the rows whose description to read now: unread ones only, senior titles first.

    `_read_ids` holds postings read on earlier scans and `_tried_ids` those attempted without success,
    so the per-employer limit moves through the backlog instead of re-reading the same postings.
    `_wanted` rejects titles the scorer would discard: they are never archived, so they would take
    the same slots on every scan.
    """
    wanted = settings.get("_wanted") or (lambda title: True)
    read, tried = settings.get("_read_ids") or (), settings.get("_tried_ids") or ()

    def sid(r):
        return f"{r.get('platform')}:{r.get('job_id')}"

    def key(r):
        t = r.get("title") or ""
        grade = 0 if _LEADERSHIP.search(t) else 1 if _SR_ANALYST.search(t) else 2
        return sid(r) in tried, grade
    eligible = [r for r in rows if not _SKIP_DETAIL.search(r.get("title") or "") and sid(r) not in read and wanted(r.get("title") or "")]
    picked = sorted(eligible, key=key)[:settings.get("max_details_per_employer", 12)]
    for r in picked:
        r["detail_tried"] = True
    return picked


def _row(company, title, location, url, job_id, platform, **extra):
    row = {"company": company, "title": title or "", "location": location or "", "url": url, "job_id": str(job_id), "platform": platform}
    row.update({k: v for k, v in extra.items() if v not in (None, "")})
    return row


def _day_bounds(date_text: str, seen: datetime):
    """A date-only ATS field: the posting happened sometime during that UTC day."""
    dt = parse_iso(date_text[:10]) if date_text else None
    if not dt:
        return None
    latest = min(seen, dt + timedelta(hours=24))
    return dt + (latest - dt) / 2, dt, latest, "day"


def workday(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    host, site = cfg["host"], cfg["site"]
    tenant = host.split(".")[0]
    root = f"https://{host}/wday/cxs/{tenant}/{site}"
    wd_headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": f"https://{host}",
        "Referer": f"https://{host}/{site}",
    }
    search_terms = settings.get("workday_terms") or terms
    # A refused portal is tried again later in the same scan; `_progress` lets it continue instead of starting over.
    progress = settings.get("_progress")
    progress = {} if progress is None else progress
    seen_paths, rows, done = progress.setdefault("seen", {}), progress.setdefault("rows", []), progress.setdefault("done", set())

    def finish(state):
        return [{k: v for k, v in row.items() if k != "_detail"} for row in rows], state

    india_only = bool(cfg.get("india_only"))
    gulf_only = bool(cfg.get("gulf_only"))
    india_search = bool(cfg.get("india_search"))
    country_facet = cfg.get("country_facet") or "locationCountry"
    facet_ok = progress.get("facet_ok", not india_only and not india_search and not gulf_only)
    for term in search_terms:
        for page in range(settings.get("max_pages", 2)):
            if (term, page) in done:
                continue
            if budget.spent:
                return finish("budget_exhausted")
            query_text = f"{term} India" if (india_search or (not facet_ok and not india_only and not gulf_only)) else term
            body = {"appliedFacets": {}, "limit": 20, "offset": page * 20, "searchText": query_text}
            if facet_ok:
                facets = [WORKDAY_INDIA]
                if cfg.get("gulf_facet"):
                    facets.append(WORKDAY_UAE)
                body["appliedFacets"] = {country_facet: facets}
            try:
                resp = http.post(root + "/jobs", json=body, headers=wd_headers, retries=3)
                if resp.status_code in (400, 422) and facet_ok:
                    facet_ok = progress["facet_ok"] = False  # this tenant names its country facet differently
                    body["appliedFacets"] = {}
                    body["searchText"] = f"{term} India"
                    resp = http.post(root + "/jobs", json=body, headers=wd_headers, retries=3)
            except Throttled:
                return finish("throttled")  # keep the postings already read
            if resp.status_code != 200:
                return finish(f"http_{resp.status_code}")
            try:
                data = resp.json()
            except ValueError:
                return finish("throttled")
            postings = data.get("jobPostings")
            if not isinstance(postings, list):
                return finish("unexpected_response")
            def evidence(post):
                loc_t = post.get("locationsText") or ""
                path_t = (post.get("externalPath") or "").replace("-", " ").replace("_", " ")
                return _is_india(loc_t) or _is_india(path_t) or bool(GULF_TARGET.search(loc_t)) or bool(GULF_TARGET.search(path_t))

            # Trust the country facet only when most of what came back visibly is in India;
            # some tenants ignore an unknown facet and return every country.
            facet_works = facet_ok and postings and sum(map(evidence, postings)) >= 0.6 * len(postings)
            for post in postings:
                path = post.get("externalPath") or ""
                if not path or path in seen_paths:
                    continue
                location = post.get("locationsText") or ""
                in_target = india_only or gulf_only or facet_works or evidence(post)
                seen_paths[path] = True
                if not in_target or not RELEVANT.search(post.get("title") or ""):
                    continue
                if _is_india(location) or GULF_TARGET.search(location):
                    loc_out = location
                elif gulf_only:
                    loc_out = location
                else:
                    loc_out = (location + ", India").strip(", ")
                title = post.get("title") or ""
                rows.append(
                    _row(emp["name"], title, loc_out,
                         f"https://{host}/{site}{path}", (post.get("bulletFields") or [path.rsplit('_', 1)[-1]])[0],
                         "workday", posted_text=post.get("postedOn"),
                         work_mode=_detect_work_mode(title, loc_out), _detail=root + path)
                )
            done.add((term, page))
            if len(postings) < 20:
                done.update((term, p) for p in range(page, settings.get("max_pages", 2)))
                break
    for row in _prioritize_details(rows, settings):
        if budget.spent:
            break
        try:
            info = http.get(row["_detail"], headers={"Accept": "application/json"}).json().get("jobPostingInfo", {})
        except Throttled:
            break  # the list itself was read; the remaining descriptions wait for a later scan
        except Exception:  # detail is an enrichment; the listing itself stands
            continue
        row["description"] = clean_text(info.get("jobDescription", ""))
        row["start_date"] = info.get("startDate")
        if info.get("externalUrl"):
            row["url"] = info["externalUrl"]
        if info.get("location") and is_target_location(info["location"]):
            row["location"] = info["location"]
    return finish("ok")


def greenhouse(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    resp = http.get(f"https://boards-api.greenhouse.io/v1/boards/{cfg['board']}/jobs", params={"content": "true"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    rows = []
    for job in resp.json().get("jobs", []):
        title = job.get("title", "")
        location = (job.get("location") or {}).get("name", "")
        offices = " ".join(o.get("name", "") + " " + (o.get("location") or "") for o in job.get("offices") or [])
        if not RELEVANT.search(title) or not is_target_location(location + " " + offices, allow_global_remote=True):
            continue
        rows.append(
            _row(emp["name"], title, location, job.get("absolute_url"), job.get("id"), "greenhouse",
                 description=clean_text(clean_text(job.get("content", ""))),
                 posted_iso=job.get("first_published"), updated_iso=job.get("updated_at"),
                 work_mode=_detect_work_mode(title, location + " " + offices))
        )
    return rows, "ok"


def lever(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    resp = http.get(f"https://api.lever.co/v0/postings/{cfg['company']}", params={"mode": "json"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    rows = []
    for job in resp.json():
        title = job.get("text", "")
        cats = job.get("categories") or {}
        location = cats.get("location") or ""
        every = " ".join(cats.get("allLocations") or []) + " " + location + " " + (job.get("country") or "")
        if not RELEVANT.search(title) or not is_target_location(every, allow_global_remote=True):
            continue
        created = job.get("createdAt")
        rows.append(
            _row(emp["name"], title, location, job.get("hostedUrl"), job.get("id"), "lever",
                 description=clean_text((job.get("descriptionPlain") or "") + "\n" + (job.get("additionalPlain") or "")
                                        + "\n" + " ".join(clean_text(l.get("content", "")) for l in job.get("lists") or [])),
                 posted_iso=iso(datetime.fromtimestamp(created / 1000, timezone.utc)) if created else None,
                 apply_url=job.get("applyUrl"), work_mode=_detect_work_mode(title, every))
        )
    return rows, "ok"


def _smartrecruiters_desc(data: dict) -> str:
    sections = ((data.get("jobAd") or {}).get("sections") or {})
    parts = []
    for key in ("jobDescription", "qualifications", "additionalInformation", "companyDescription"):
        sec = sections.get(key)
        if isinstance(sec, dict) and sec.get("text"):
            parts.append(clean_text(sec["text"]))
    return "\n".join(p for p in parts if p)


def smartrecruiters(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    rows, seen = [], set()
    sr_terms = settings.get("ats_terms") or settings.get("workday_terms") or terms[:2]
    countries = cfg.get("countries") or ["in", "ae", "sa", "qa"]
    for country in countries:
        # Unfiltered pass first so roles without exact keyword hits aren't missed.
        if not budget.spent:
            resp = http.get(f"https://api.smartrecruiters.com/v1/companies/{cfg['company']}/postings",
                            params={"country": country, "limit": 100})
            if resp.status_code != 200:
                if country == countries[0]:
                    return rows, f"http_{resp.status_code}"
                continue
            for job in resp.json().get("content", []):
                jid = job.get("id")
                title = job.get("name", "")
                if not jid or jid in seen or not RELEVANT.search(title):
                    continue
                seen.add(jid)
                loc = job.get("location") or {}
                cname = "India" if country == "in" else (loc.get("country") or country.upper())
                place = ", ".join(x for x in [loc.get("city"), loc.get("region"), cname] if x)
                if loc.get("remote"):
                    place += " (Remote)"
                rows.append(_row(emp["name"], title, place,
                                 f"https://jobs.smartrecruiters.com/{cfg['company']}/{jid}", jid,
                                 "smartrecruiters", posted_iso=job.get("releasedDate"),
                                 work_mode="remote" if loc.get("remote") else _detect_work_mode(title, place)))
            if (resp.json().get("totalFound") or 0) <= 100:
                continue
        for term in sr_terms:
            if budget.spent:
                return rows, "budget_exhausted"
            resp = http.get(f"https://api.smartrecruiters.com/v1/companies/{cfg['company']}/postings",
                            params={"country": country, "q": term, "limit": 100})
            if resp.status_code != 200:
                return rows, f"http_{resp.status_code}"
            for job in resp.json().get("content", []):
                jid = job.get("id")
                title = job.get("name", "")
                if not jid or jid in seen or not RELEVANT.search(title):
                    continue
                seen.add(jid)
                loc = job.get("location") or {}
                cname = "India" if country == "in" else (loc.get("country") or country.upper())
                place = ", ".join(x for x in [loc.get("city"), loc.get("region"), cname] if x)
                if loc.get("remote"):
                    place += " (Remote)"
                rows.append(_row(emp["name"], title, place,
                                 f"https://jobs.smartrecruiters.com/{cfg['company']}/{jid}", jid,
                                 "smartrecruiters", posted_iso=job.get("releasedDate"),
                                 work_mode="remote" if loc.get("remote") else _detect_work_mode(title, place)))
    for row in _prioritize_details(rows, settings):
        if budget.spent:
            break
        try:
            dresp = http.get(f"https://api.smartrecruiters.com/v1/companies/{cfg['company']}/postings/{row['job_id']}")
            if dresp.status_code == 200:
                desc = _smartrecruiters_desc(dresp.json())
                if desc:
                    row["description"] = desc
        except Exception:
            continue
    return rows, "ok"


def ashby(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    resp = http.get(f"https://api.ashbyhq.com/posting-api/job-board/{cfg['board']}")
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    rows = []
    for job in resp.json().get("jobs", []):
        title = job.get("title", "")
        secs = " ".join((s.get("location") or "") for s in (job.get("secondaryLocations") or []))
        location = job.get("location") or ""
        combined_loc = location + " " + secs + (" Remote" if job.get("isRemote") else "")
        if not RELEVANT.search(title) or not is_target_location(combined_loc, allow_global_remote=True):
            continue
        rows.append(
            _row(emp["name"], title, location or secs or ("Remote" if job.get("isRemote") else ""), job.get("jobUrl"),
                 job.get("id") or job.get("jobUrl"), "ashby",
                 description=clean_text(job.get("descriptionPlain") or job.get("descriptionHtml") or ""),
                 posted_iso=job.get("publishedAt"), apply_url=job.get("applyUrl"),
                 work_mode="remote" if job.get("isRemote") else _detect_work_mode(title, combined_loc))
        )
    return rows, "ok"


def eightfold(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    host, domain = cfg["host"].rstrip("/"), cfg["domain"]
    api = cfg.get("api", "pcsx")
    ef_terms = settings.get("ats_terms") or settings.get("workday_terms") or ["analyst", "analytics"]
    rows, seen = [], set()
    for term in ef_terms:
        for start in (0, 20):
            if budget.spent:
                return rows, "budget_exhausted"
            if api == "v2":
                url = f"https://{host}/api/apply/v2/jobs"
                params = {"domain": domain, "query": term, "location": "India", "start": start, "num": 20}
            else:
                url = f"https://{host}/api/pcsx/search"
                params = {"domain": domain, "query": term, "location": "India", "start": start, "num": 20}
            resp = http.get(url, params=params, headers={"Accept": "application/json"})
            if resp.status_code != 200:
                return rows, f"http_{resp.status_code}"
            try:
                data = resp.json()
            except ValueError:
                return rows, "unexpected_response"
            positions = (data.get("data") or {}).get("positions") if api != "v2" else data.get("positions")
            if not isinstance(positions, list):
                return rows, "unexpected_response"
            for pos in positions:
                jid = str(pos.get("id") or pos.get("displayJobId") or pos.get("display_job_id") or "")
                title = pos.get("name") or pos.get("title") or ""
                locs = pos.get("locations") or []
                location = "; ".join(x for x in locs if isinstance(x, str)) if isinstance(locs, list) else str(locs)
                if not location:
                    location = pos.get("location") or ""
                if not jid or jid in seen or not RELEVANT.search(title) or not is_target_location(location):
                    continue
                seen.add(jid)
                link = pos.get("canonicalPositionUrl") or pos.get("positionUrl") or f"/careers/job/{jid}"
                if link.startswith("/"):
                    link = f"https://{host}{link}"
                ts = pos.get("postedTs") if api != "v2" else pos.get("t_create")
                posted_iso = iso(datetime.fromtimestamp(ts, timezone.utc)) if isinstance(ts, (int, float)) and ts > 0 else None
                desc = clean_text(pos.get("job_description") or "") if api == "v2" else ""
                rows.append(_row(emp["name"], title, location, link, jid, "eightfold",
                                 posted_iso=posted_iso, description=desc,
                                 work_mode=_detect_work_mode(title, location)))
            if len(positions) < 20:
                break
    if api != "v2":
        for row in _prioritize_details([r for r in rows if not r.get("description")], settings):
            if budget.spent:
                break
            try:
                dresp = http.get(
                    f"https://{host}/api/pcsx/position_details",
                    params={"position_id": row["job_id"], "domain": domain},
                    headers={"Accept": "application/json"},
                )
                if dresp.status_code == 200:
                    desc = clean_text(((dresp.json().get("data") or {}).get("jobDescription") or ""))
                    if desc:
                        row["description"] = desc
            except Exception:
                continue
    return rows, "ok"


def _extract_jsonld_date(markup: str) -> str | None:
    import json as _json
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(markup or "", "html.parser")
    for tag in soup.select('script[type="application/ld+json"]'):
        try:
            obj = _json.loads(tag.get_text() or "")
        except ValueError:
            continue
        if isinstance(obj, dict) and obj.get("@type") == "JobPosting" and obj.get("datePosted"):
            raw = str(obj["datePosted"]).strip()
            if re.match(r"^\d{4}-\d{2}-\d{2}", raw):
                return raw[:10]
    return None


def _extract_jsonld_desc(markup: str) -> str:
    import json as _json
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(markup or "", "html.parser")
    for tag in soup.select('script[type="application/ld+json"]'):
        try:
            obj = _json.loads(tag.get_text() or "")
        except ValueError:
            continue
        if isinstance(obj, dict) and obj.get("@type") == "JobPosting" and obj.get("description"):
            return clean_text(obj["description"])
    el = soup.select_one(".jobdescription") or soup.select_one('[itemprop="description"]')
    return clean_text(str(el)) if el else ""


def phenom(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    host = cfg["host"].rstrip("/")
    prefix = cfg.get("prefix", "/us/en")
    country = cfg.get("country", "us")
    lang = cfg.get("lang", "en_us")
    ph_terms = settings.get("ats_terms") or settings.get("workday_terms") or ["analyst", "analytics"]
    rows, seen = [], set()
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": f"https://{host}",
        "Referer": f"https://{host}{prefix}/search-results",
    }
    for term in ph_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        body = {
            "lang": lang, "deviceType": "desktop", "country": country, "pageName": "search-results",
            "ddoKey": "refineSearch", "from": 0, "jobs": True, "counts": False, "size": 50,
            "keywords": term, "global": True, "selected_fields": {"country": ["India", "United Arab Emirates", "Saudi Arabia", "Qatar"]},
        }
        resp = http.post(f"https://{host}/widgets", json=body, headers=headers)
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        jobs = ((resp.json().get("refineSearch") or {}).get("data") or {}).get("jobs")
        if not isinstance(jobs, list):
            return rows, "unexpected_response"
        for job in jobs:
            jid = str(job.get("jobId") or job.get("reqId") or "")
            title = job.get("title") or ""
            location = job.get("location") or job.get("cityStateCountry") or ""
            if not jid or jid in seen or not RELEVANT.search(title) or not is_target_location(location):
                continue
            seen.add(jid)
            seq = job.get("jobSeqNo") or jid
            link = job.get("applyUrl") or f"https://{host}{prefix}/job/{seq}"
            detail_url = f"https://{host}{prefix}/job/{seq}"
            raw_date = job.get("postedDate") or job.get("dateCreated") or ""
            posted_date = raw_date[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", raw_date) else None
            rows.append(_row(emp["name"], title, location, link, jid, "phenom",
                             posted_date=posted_date, description=clean_text(job.get("descriptionTeaser") or ""),
                             work_mode=_detect_work_mode(title, location), _detail_url=detail_url))
    short_rows = [r for r in rows if len(r.get("description") or "") < 250]
    for row in _prioritize_details(short_rows, settings):
        if budget.spent:
            break
        try:
            dresp = http.get(row["_detail_url"])
            if dresp.status_code == 200:
                desc = _extract_jsonld_desc(dresp.text)
                if len(desc) > len(row.get("description") or ""):
                    row["description"] = desc
        except Exception:
            continue
    for row in rows:
        row.pop("_detail_url", None)
    return rows, "ok"


def successfactors(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    from urllib.parse import urljoin
    from bs4 import BeautifulSoup
    from .common import stable_id

    host = cfg["host"].rstrip("/")
    path = cfg.get("path", "/search/")
    sf_terms = settings.get("ats_terms") or settings.get("workday_terms") or ["analyst", "analytics"]
    rows, seen = [], set()
    for term in sf_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        for startrow in (0, 25, 50):
            if budget.spent:
                return rows, "budget_exhausted"
            resp = http.get(f"https://{host}{path}", params={"q": term, "locationsearch": "India", "startrow": startrow})
            if resp.status_code != 200:
                if startrow == 0:
                    return rows, f"http_{resp.status_code}"
                break
            soup = BeautifulSoup(resp.text or "", "html.parser")
            trs = soup.select("tr.data-row")
            for tr in trs:
                a = tr.select_one("a.jobTitle-link")
                if not a or not a.get("href"):
                    continue
                title = a.get_text(" ", strip=True)
                link = urljoin(f"https://{host}", a["href"])
                loc_el = tr.select_one(".jobLocation")
                location = loc_el.get_text(" ", strip=True) if loc_el else "India"
                if link in seen or not RELEVANT.search(title) or not is_target_location(location):
                    continue
                seen.add(link)
                date_el = tr.select_one(".jobDate")
                date_txt = date_el.get_text(" ", strip=True) if date_el else ""
                posted_date = None
                for fmt in ("%b %d, %Y", "%d-%b-%Y", "%Y-%m-%d"):
                    try:
                        posted_date = datetime.strptime(date_txt, fmt).strftime("%Y-%m-%d")
                        break
                    except ValueError:
                        continue
                m_id = re.search(r"/(\d{5,})/?", link)
                jid = m_id.group(1) if m_id else stable_id(link)
                rows.append(_row(emp["name"], title, location, link, jid, "successfactors",
                                 posted_date=posted_date, posted_text=date_txt if not posted_date else None,
                                 work_mode=_detect_work_mode(title, location)))
            if len(trs) < 25:
                break
    for row in _prioritize_details(rows, settings):
        if budget.spent:
            break
        try:
            dresp = http.get(row["url"])
            if dresp.status_code == 200:
                desc = _extract_jsonld_desc(dresp.text)
                if desc:
                    row["description"] = desc
                if not row.get("posted_date"):
                    dt = _extract_jsonld_date(dresp.text)
                    if dt:
                        row["posted_date"] = dt
        except Exception:
            continue
    return rows, "ok"


def amazon(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    amz_terms = settings.get("ats_terms") or settings.get("workday_terms") or ["analyst", "analytics"]
    rows, seen = [], set()
    for term in amz_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        resp = http.get(
            "https://www.amazon.jobs/en/search.json",
            params={"normalized_country_code[]": "IND", "base_query": term, "result_limit": 100, "sort": "recent"},
            headers={"Accept": "application/json"},
        )
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        jobs = resp.json().get("jobs")
        if not isinstance(jobs, list):
            return rows, "unexpected_response"
        for job in jobs:
            jid = str(job.get("id_icims") or job.get("id") or "")
            title = job.get("title") or ""
            if not jid or jid in seen or not RELEVANT.search(title):
                continue
            seen.add(jid)
            location = job.get("normalized_location") or job.get("location") or "India"
            jpath = job.get("job_path") or f"/en/jobs/{jid}"
            link = jpath if jpath.startswith("http") else f"https://www.amazon.jobs{jpath}"
            date_txt = job.get("posted_date") or ""
            posted_date = None
            try:
                posted_date = datetime.strptime(date_txt, "%B %d, %Y").strftime("%Y-%m-%d")
            except ValueError:
                pass
            desc = clean_text(
                (job.get("description") or "") + "\n"
                + (job.get("basic_qualifications") or "") + "\n"
                + (job.get("preferred_qualifications") or "")
            )
            rows.append(_row(emp["name"], title, location, link, jid, "amazon",
                             posted_date=posted_date, posted_text=date_txt if not posted_date else None,
                             description=desc, work_mode=_detect_work_mode(title, location)))
    return rows, "ok"


def oracle(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    host, site = cfg["host"].rstrip("/"), cfg["site"]
    rows, seen = [], set()
    ora_terms = settings.get("ats_terms") or settings.get("workday_terms") or terms
    for term in ora_terms:
        for offset in (0, 50):
            if budget.spent:
                return rows, "budget_exhausted"
            finder = f'findReqs;siteNumber={site},facetsList=LOCATIONS;POSTING_DATES,limit=50,offset={offset},keyword="{term}",sortBy=POSTING_DATES_DESC'
            if cfg.get("location_id"):
                finder += f",locationId={cfg['location_id']}"
            resp = http.get(f"{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions",
                            params={"onlyData": "true", "expand": "requisitionList.secondaryLocations", "finder": finder},
                            allow_redirects=False)
            if resp.status_code != 200:
                if "outage" in (resp.headers.get("x-oracle-rats-data") or "").lower():
                    return rows, "site_down"  # Oracle's own notice that this employer's site is unavailable
                return rows, f"http_{resp.status_code}"
            items = resp.json().get("items") or []
            reqs = (items[0].get("requisitionList") if items else []) or []
            for req in reqs:
                rid = str(req.get("Id"))
                title = req.get("Title", "")
                location = req.get("PrimaryLocation") or ""
                country = (req.get("PrimaryLocationCountry") or "").upper()
                in_target = (
                    cfg.get("india_only") or cfg.get("location_id")
                    or country == "IN" or country in GULF_COUNTRIES
                    or is_target_location(location)
                )
                if rid in seen or not in_target or not RELEVANT.search(title):
                    continue
                seen.add(rid)
                rows.append(_row(emp["name"], title, location or "India",
                                 f"{host}/hcmUI/CandidateExperience/en/sites/{site}/job/{rid}", rid, "oracle",
                                 posted_date=req.get("PostedDate"),
                                 description=clean_text(req.get("ShortDescriptionStr") or ""),
                                 work_mode=_detect_work_mode(title, location)))
            if len(reqs) < 50:
                break
    short_rows = [r for r in rows if len(r.get("description") or "") < 250]
    for row in _prioritize_details(short_rows, settings):
        if budget.spent:
            break
        base = f"{host}/hcmRestApi/resources/latest"
        for url, params in (
            # The careers site reads a posting from the Details resource; the item URL is a fallback.
            (f"{base}/recruitingCEJobRequisitionDetails",
             {"onlyData": "true", "expand": "all", "finder": f'ById;Id="{row["job_id"]}",siteNumber={site}'}),
            (f"{base}/recruitingCEJobRequisitions/{row['job_id']}", {"onlyData": "true", "expand": "all"}),
        ):
            try:
                dresp = http.get(url, params=params)
                if dresp.status_code != 200:
                    continue
                d = dresp.json()
                d = (d.get("items") or [{}])[0] if "items" in d else d
                desc = clean_text("\n".join(str(d.get(k) or "") for k in (
                    "ExternalDescriptionStr", "ExternalQualificationsStr", "ExternalResponsibilitiesStr",
                )))
            except Exception:
                continue
            if len(desc) > len(row.get("description") or ""):
                row["description"] = desc
                break
    return rows, "ok"


def _extract_avature_desc(markup: str) -> str:
    from bs4 import BeautifulSoup

    desc = _extract_jsonld_desc(markup)
    if len(desc) >= 120:
        return desc
    soup = BeautifulSoup(markup or "", "html.parser")
    parts = [clean_text(str(el)) for el in soup.select(".article__content__view__field__value, .job-description")]
    joined = "\n".join(p for p in parts if len(p) > 40)
    return joined if len(joined) > len(desc) else desc


def avature(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    from urllib.parse import quote, urljoin
    from bs4 import BeautifulSoup
    from .common import stable_id

    host = cfg["host"].rstrip("/")
    path = cfg.get("path", "/en_US/careers/SearchJobs/").rstrip("/")
    suffix = (cfg.get("query_suffix") or "").strip()
    av_terms = list(settings.get("ats_terms") or ["analytics", "analyst"])
    if cfg.get("include_india_query") and "India" not in av_terms:
        av_terms.append("India")
    rows, seen = [], set()
    for term in av_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        query = f"{term} {suffix}".strip() if (suffix and term.lower() != suffix.lower()) else term
        resp = http.get(f"https://{host}{path}/{quote(query)}")
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        soup = BeautifulSoup(resp.text or "", "html.parser")
        for art in soup.select("article.article--result"):
            lnk = art.select_one("a[href*='JobDetail']") or art.select_one("h3 a") or art.select_one(".article__header__text__title a")
            if not lnk or not lnk.get("href"):
                continue
            title = lnk.get_text(" ", strip=True)
            link = urljoin(f"https://{host}", lnk["href"])
            card_txt = art.get_text(" ", strip=True)
            sub_el = art.select_one(".article__header__text__subtitle")
            location = sub_el.get_text(" ", strip=True) if sub_el else card_txt.replace(title, "").strip(" •|")
            m_id = re.search(r"(?:jobId=|/)(\d{4,})(?:$|[/?#])", link, re.I)
            jid = m_id.group(1) if m_id else stable_id(link)
            if jid in seen or link in seen or not RELEVANT.search(title) or not is_target_location(card_txt):
                continue
            seen.add(jid)
            seen.add(link)
            rows.append(_row(emp["name"], title, location[:160] or "India", link, jid, "avature",
                             work_mode=_detect_work_mode(title, card_txt)))
    for row in _prioritize_details(rows, settings):
        if budget.spent:
            break
        try:
            dresp = http.get(row["url"])
            if dresp.status_code == 200:
                desc = _extract_avature_desc(dresp.text)
                if desc:
                    row["description"] = desc
                if not row.get("posted_date"):
                    dt = _extract_jsonld_date(dresp.text)
                    if dt:
                        row["posted_date"] = dt
        except Exception:
            continue
    return rows, "ok"


def _parse_tb_date(text: str) -> str | None:
    clean = (text or "").strip().replace("Sept.", "Sep.").replace("Sept ", "Sep ")
    for fmt in ("%b. %d, %Y", "%b %d, %Y", "%B %d, %Y", "%m/%d/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(clean, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def talentbrew(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    from urllib.parse import quote, urljoin
    from bs4 import BeautifulSoup
    from .common import stable_id

    host = cfg["host"].rstrip("/")
    path = cfg.get("path", "/search-jobs/").rstrip("/")
    tb_terms = settings.get("ats_terms") or ["analytics", "analyst"]
    rows, seen = [], set()
    for term in tb_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        resp = http.get(f"https://{host}{path}/{quote(term)}/India")
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        soup = BeautifulSoup(resp.text or "", "html.parser")
        for a in soup.select("#search-results-list a[href*='/job/']"):
            href = a.get("href") or ""
            link = urljoin(f"https://{host}", href)
            title_el = a.select_one("h2, h3, .job-title")
            title = title_el.get_text(" ", strip=True) if title_el else a.get_text(" ", strip=True)
            loc_el = a.select_one(".job-location") or (a.parent.select_one(".job-location") if a.parent else None)
            location = loc_el.get_text(" ", strip=True) if loc_el else a.get_text(" ", strip=True)
            date_el = a.select_one(".job-date-posted") or (a.parent.select_one(".job-date-posted") if a.parent else None)
            posted_date = _parse_tb_date(date_el.get_text(" ", strip=True)) if date_el else None
            m_id = re.search(r"/(\d{5,})/?(?:[?#]|$)", link)
            jid = m_id.group(1) if m_id else stable_id(link)
            if jid in seen or link in seen or not RELEVANT.search(title) or not is_target_location(location + " " + link):
                continue
            seen.add(jid)
            seen.add(link)
            rows.append(_row(emp["name"], title, location[:160] or "India", link, jid, "talentbrew",
                             posted_date=posted_date, work_mode=_detect_work_mode(title, location)))
    for row in _prioritize_details(rows, settings):
        if budget.spent:
            break
        try:
            dresp = http.get(row["url"])
            if dresp.status_code == 200:
                desc = _extract_jsonld_desc(dresp.text)
                if len(desc) < 120:
                    sp = BeautifulSoup(dresp.text or "", "html.parser")
                    el = sp.select_one(".ats-description")
                    if el:
                        alt = clean_text(str(el))
                        if len(alt) > len(desc):
                            desc = alt
                if desc:
                    row["description"] = desc
                if not row.get("posted_date"):
                    dt = _extract_jsonld_date(dresp.text)
                    if dt:
                        row["posted_date"] = dt
        except Exception:
            continue
    return rows, "ok"


def workable(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    account = cfg["account"]
    url = f"https://apply.workable.com/api/v3/accounts/{account}/jobs"
    rows, seen, token = [], set(), None
    for _ in range(3):
        if budget.spent:
            return rows, "budget_exhausted"
        body = {"query": "", "location": [{"country": "India"}]}
        if token:
            body["token"] = token
        resp = http.post(url, json=body, headers={"Content-Type": "application/json", "Accept": "application/json"})
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        try:
            data = resp.json()
        except ValueError:
            return rows, "unexpected_response"
        results = data.get("results")
        if not isinstance(results, list):
            return rows, "unexpected_response"
        for item in results:
            jid = str(item.get("shortcode") or item.get("id") or "")
            title = item.get("title") or ""
            loc = item.get("location") or {}
            place = ", ".join(x for x in [loc.get("city"), loc.get("region"), loc.get("country")] if x) or "India"
            is_rem = bool(item.get("remote"))
            if not jid or jid in seen or not RELEVANT.search(title) or not is_target_location(place, allow_global_remote=is_rem):
                continue
            seen.add(jid)
            pub = item.get("published") or ""
            rows.append(_row(emp["name"], title, place, f"https://apply.workable.com/{account}/j/{jid}/", jid, "workable",
                             posted_iso=pub if "T" in pub else None,
                             posted_date=pub[:10] if pub and "T" not in pub else None,
                             work_mode="remote" if is_rem else _detect_work_mode(title, place)))
        token = data.get("nextPage")
        if not token:
            break
    for row in _prioritize_details(rows, settings):
        if budget.spent:
            break
        try:
            dresp = http.get(f"https://apply.workable.com/api/v2/accounts/{account}/jobs/{row['job_id']}", headers={"Accept": "application/json"})
            if dresp.status_code == 200:
                d = dresp.json()
                desc = clean_text("\n".join(str(d.get(k) or "") for k in ("description", "requirements", "benefits")))
                if desc:
                    row["description"] = desc
        except Exception:
            continue
    return rows, "ok"


def atlassian(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    import json as _json

    resp = http.get(cfg.get("url") or "https://www.atlassian.com/company/careers/all-jobs")
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    text = resp.text or ""
    idx = text.find('"careersGallery"')
    if idx < 0:
        return [], "unexpected_response"
    val_idx = text.find('"value":[', idx)
    if val_idx < 0:
        return [], "unexpected_response"
    try:
        items, _ = _json.JSONDecoder().raw_decode(text[val_idx + len('"value":'):])
    except ValueError:
        return [], "unexpected_response"
    if not isinstance(items, list):
        return [], "unexpected_response"
    rows, seen = [], set()
    for item in items:
        fields = (item.get("fields") or {}) if isinstance(item, dict) else {}
        title = fields.get("title") or ""
        jid = str(fields.get("id") or "")
        locs = fields.get("locations") or []
        loc_str = "; ".join(str(x) for x in locs if x)
        link = fields.get("applyUrl") or ""
        if not jid or jid in seen or not RELEVANT.search(title) or not is_target_location(loc_str, allow_global_remote=True):
            continue
        seen.add(jid)
        desc = clean_text("\n".join(str(fields.get(k) or "") for k in ("overview", "responsibilities", "qualifications")))
        rows.append(_row(emp["name"], title, loc_str[:160] or "Remote", link, jid, "atlassian",
                         description=desc, work_mode=_detect_work_mode(title, loc_str)))
    return rows, "ok"


def icims(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    from urllib.parse import urljoin
    from bs4 import BeautifulSoup
    from .common import stable_id

    host = cfg["host"].rstrip("/")
    rows, seen = [], set()
    for page in range(settings.get("max_pages", 2)):
        if budget.spent:
            return rows, "budget_exhausted"
        resp = http.get(f"https://{host}/jobs/search", params={"pr": page, "in_iframe": 1, "searchLocation": "India"})
        if resp.status_code != 200:
            if page == 0:
                return rows, f"http_{resp.status_code}"
            break
        soup = BeautifulSoup(resp.text or "", "html.parser")
        links = soup.select("a.iCIMS_Anchor[href*='/jobs/']")
        if not links:
            break
        for a in links:
            href = a.get("href") or ""
            link = urljoin(f"https://{host}", href)
            title = (a.select_one("h2, h3") or a).get_text(" ", strip=True)
            row_el = a.find_parent("div", class_="row") or a.parent
            loc_el = row_el.select_one(".header.left, .location") if row_el else None
            location = loc_el.get_text(" ", strip=True) if loc_el else (row_el.get_text(" ", strip=True) if row_el else "India")
            m_id = re.search(r"/jobs/(\d+)", link)
            jid = m_id.group(1) if m_id else stable_id(link)
            if jid in seen or not RELEVANT.search(title) or not is_target_location(location):
                continue
            seen.add(jid)
            rows.append(_row(emp["name"], title, location[:160] or "India", link, jid, "icims",
                             work_mode=_detect_work_mode(title, location)))
    for row in _prioritize_details(rows, settings):
        if budget.spent:
            break
        try:
            dresp = http.get(row["url"], params={"in_iframe": 1})
            if dresp.status_code == 200:
                desc = _extract_jsonld_desc(dresp.text)
                if desc:
                    row["description"] = desc
                dt = _extract_jsonld_date(dresp.text)
                if dt:
                    row["posted_date"] = dt
        except Exception:
            continue
    return rows, "ok"


def rippling(http: Http, emp: dict, cfg: dict, terms: list[str], settings: dict, budget: Budget):
    slug = cfg["board"]
    resp = http.get(f"https://api.rippling.com/platform/api/ats/v1/board/{slug}/jobs", headers={"Accept": "application/json"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    data = resp.json()
    items = data if isinstance(data, list) else (data.get("jobs") or [])
    rows, seen = [], set()
    for job in items:
        jid = str(job.get("uuid") or job.get("id") or "")
        title = job.get("name") or job.get("title") or ""
        loc = (job.get("workLocation") or {}).get("label") if isinstance(job.get("workLocation"), dict) else str(job.get("workLocation") or job.get("location") or "")
        if not jid or jid in seen or not RELEVANT.search(title) or not is_target_location(loc, allow_global_remote=True):
            continue
        seen.add(jid)
        link = job.get("url") or f"https://ats.rippling.com/{slug}/jobs/{jid}"
        rows.append(_row(emp["name"], title, loc or "India", link, jid, "rippling",
                         description=clean_text(str(job.get("description") or "")),
                         work_mode=_detect_work_mode(title, loc)))
    return rows, "ok"


from . import remote_feeds as _remote_feeds

ADAPTERS = {
    "workday": workday, "greenhouse": greenhouse, "lever": lever, "smartrecruiters": smartrecruiters,
    "oracle": oracle, "ashby": ashby, "eightfold": eightfold, "phenom": phenom,
    "successfactors": successfactors, "amazon": amazon,
    "avature": avature, "talentbrew": talentbrew, "workable": workable, "atlassian": atlassian,
    "icims": icims, "rippling": rippling,
    **_remote_feeds.REMOTE_ADAPTERS,
}


def posted_from_row(row: dict, seen: datetime):
    """Best ATS posting estimate -> (posted_at, earliest, latest, precision) or None."""
    stamp = parse_iso(row.get("posted_iso"))
    if stamp:
        return stamp, stamp, stamp, "hour"
    if row.get("posted_date"):
        return _day_bounds(row["posted_date"], seen)
    bounds = relative_bounds(row.get("posted_text", ""))
    if bounds:
        low, high, precision = bounds
        mid = (low + high) / 2
        return seen - timedelta(hours=mid), seen - timedelta(hours=high), seen - timedelta(hours=low), precision
    if row.get("start_date"):
        return _day_bounds(row["start_date"], seen)
    stamp = parse_iso(row.get("updated_iso"))
    if stamp:
        return stamp, None, stamp, "updated"
    return None


def scan_employer(http: Http, emp: dict, terms: list[str], settings: dict, budget: Budget):
    cfg = emp.get("ats") or {}
    if cfg.get("type") == "public_listings":
        from .public_listings import scan
        return scan(http, emp, settings, budget)
    adapter = ADAPTERS.get(cfg.get("type"))
    if not adapter:
        return [], {"state": "no_adapter"}
    started = now_utc()
    try:
        rows, state = adapter(http, emp, cfg, terms, settings, budget)
    except Exception as exc:  # network, JSON shape, throttling: all are gaps
        return [], {"state": "error", "error": f"{type(exc).__name__}: {exc}"[:160]}
    return rows, {"state": state, "returned": len(rows), "seconds": round((now_utc() - started).total_seconds(), 1)}
