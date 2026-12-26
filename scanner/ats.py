"""Employer career-portal adapters (Section 3.2 Platform 3).

Each adapter uses the vendor's public JSON job feed. An adapter that fails, is
blocked or returns an unexpected shape is reported as a coverage gap, never as
zero vacancies.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

from .common import Budget, Http, clean_text, iso, now_utc, parse_iso, relative_bounds

INDIA = re.compile(
    r"india|mumbai|bengaluru|bangalore|pune|gurugram|gurgaon|delhi|noida|hyderabad|chennai|kolkata|"
    r"ahmedabad|gandhinagar|gift city|jaipur|kochi|coimbatore|indore|chandigarh|thane|powai|\bIN\b",
    re.I,
)
RELEVANT = re.compile(
    r"analyst|analytics|business intelligence|\bbi\b|insights|reporting|decision scien|data scien|"
    r"head of data|chief data|director.{0,15}data|vp.{0,15}data|vice president.{0,15}data|"
    r"consult|specialist|strateg|quantitative|forecast|\bmis\b",
    re.I,
)
REMOTE_OPEN = re.compile(
    r"\b(remote|anywhere|worldwide|global|apac|asia|distributed|work from home|wfh)\b",
    re.I,
)
REMOTE_RESTRICTED = re.compile(
    r"\b(us|u\.s\.|usa|united states|north america|americas|canada|ontario|quebec|british columbia|alberta|"
    r"toronto|vancouver|montreal|uk|united kingdom|london|europe|\beu\b|emea(?!.*apac)|latam|latin america|"
    r"brazil|mexico|argentina|colombia|chile|peru|costa rica|australia|sydney|melbourne|new zealand|"
    r"germany|berlin|munich|france|paris|spain|madrid|barcelona|italy|netherlands|amsterdam|poland|"
    r"ireland|dublin|singapore|japan|tokyo|korea|china|hong kong|philippines|israel|south africa|"
    r"switzerland|zurich|sweden|austria|belgium|denmark|norway|finland|portugal|czech|romania|"
    r"new york|san francisco|seattle|austin|chicago|boston)\b|"
    r",\s*(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b",
    re.I,
)
WORKDAY_INDIA = "c4f78be1a8f14da0ab49ce1162348a5e"
_NOT_INDIA = re.compile(
    r"indiana|indianapolis|indian head|,\s*IN\b|^IN\s*-\s*(?!Hyderabad|Bengaluru|Bangalore|Mumbai|Pune|Chennai|Gurugram|Gurgaon|Noida|Delhi|Kolkata)",
    re.I,
)
_INDIA_EXPLICIT = re.compile(
    r"\bindia\b|mumbai|bengaluru|bangalore|pune|gurugram|gurgaon|delhi|noida|hyderabad|chennai|kolkata|"
    r"ahmedabad|gandhinagar|gift city|jaipur|kochi|coimbatore|indore|chandigarh|thane|powai|trivandrum|"
    r"thiruvananthapuram|visakhapatnam|vadodara|nagpur|bhubaneswar|mysuru|mysore|mangalore|navi mumbai|\bIND\b",
    re.I,
)
_LEADERSHIP = re.compile(
    r"\b(vp|vice president|svp|evp|avp|director|head|chief|principal|senior manager|sr\.?\s*manager|manager|lead|partner)\b",
    re.I,
)
_SKIP_DETAIL = re.compile(
    r"\b(intern|internship|trainee|apprentice|fresher|campus|software engineer|backend engineer|frontend engineer|full[\s-]*stack|devops|sre)\b",
    re.I,
)


def _is_india(text: str) -> bool:
    if not text:
        return False
    if _NOT_INDIA.search(text) and not _INDIA_EXPLICIT.search(text):
        return False
    return bool(INDIA.search(text))


def is_india_or_global_remote(text: str) -> str | None:
    if not text:
        return None
    if _is_india(text):
        return "india"
    if REMOTE_OPEN.search(text) and not REMOTE_RESTRICTED.search(text):
        return "remote_global"
    return None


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
    seen_paths, rows = {}, []
    india_only = bool(cfg.get("india_only"))
    india_search = bool(cfg.get("india_search"))
    country_facet = cfg.get("country_facet") or "locationCountry"
    facet_ok = not india_only and not india_search
    for term in search_terms:
        for page in range(settings.get("max_pages", 2)):
            if budget.spent:
                return rows, "budget_exhausted"
            query_text = f"{term} India" if (india_search or (not facet_ok and not india_only)) else term
            body = {"appliedFacets": {}, "limit": 20, "offset": page * 20, "searchText": query_text}
            if facet_ok:
                body["appliedFacets"] = {country_facet: [WORKDAY_INDIA]}
            resp = http.post(root + "/jobs", json=body, headers=wd_headers, retries=3)
            if resp.status_code in (400, 422) and facet_ok:
                facet_ok = False  # this tenant names its country facet differently
                body["appliedFacets"] = {}
                body["searchText"] = f"{term} India"
                resp = http.post(root + "/jobs", json=body, headers=wd_headers, retries=3)
            if resp.status_code != 200:
                return rows, f"http_{resp.status_code}"
            try:
                data = resp.json()
            except ValueError:
                return rows, "throttled"
            postings = data.get("jobPostings")
            if not isinstance(postings, list):
                return rows, "unexpected_response"
            def evidence(post):
                return _is_india(post.get("locationsText") or "") or _is_india((post.get("externalPath") or "").replace("-", " ").replace("_", " "))

            # Trust the country facet only when most of what came back visibly is in India;
            # some tenants ignore an unknown facet and return every country.
            facet_works = facet_ok and postings and sum(map(evidence, postings)) >= 0.6 * len(postings)
            for post in postings:
                path = post.get("externalPath") or ""
                if not path or path in seen_paths:
                    continue
                location = post.get("locationsText") or ""
                in_india = india_only or facet_works or evidence(post)
                seen_paths[path] = True
                if not in_india or not RELEVANT.search(post.get("title") or ""):
                    continue
                rows.append(
                    _row(emp["name"], post.get("title"), location if _is_india(location) else (location + ", India").strip(", "),
                         f"https://{host}/{site}{path}", (post.get("bulletFields") or [path.rsplit('_', 1)[-1]])[0],
                         "workday", posted_text=post.get("postedOn"), _detail=root + path)
                )
            if len(postings) < 20:
                break
    detail_rows = sorted(
        (r for r in rows if not _SKIP_DETAIL.search(r["title"])),
        key=lambda r: not bool(_LEADERSHIP.search(r["title"])),
    )
    for row in detail_rows[: settings.get("max_details_per_employer", 12)]:
        if budget.spent:
            break
        try:
            info = http.get(row["_detail"], headers={"Accept": "application/json"}).json().get("jobPostingInfo", {})
        except Exception:  # detail is an enrichment; the listing itself stands
            continue
        row["description"] = clean_text(info.get("jobDescription", ""))
        row["start_date"] = info.get("startDate")
        if info.get("externalUrl"):
            row["url"] = info["externalUrl"]
        if info.get("location") and _is_india(info["location"]):
            row["location"] = info["location"]
    for row in rows:
        row.pop("_detail", None)
    return rows, "ok"


def greenhouse(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    resp = http.get(f"https://boards-api.greenhouse.io/v1/boards/{cfg['board']}/jobs", params={"content": "true"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    rows = []
    for job in resp.json().get("jobs", []):
        location = (job.get("location") or {}).get("name", "")
        offices = " ".join(o.get("name", "") + " " + (o.get("location") or "") for o in job.get("offices") or [])
        loc_text = f"{location} {offices}".strip()
        loc_kind = is_india_or_global_remote(loc_text)
        if not RELEVANT.search(job.get("title", "")) or not loc_kind:
            continue
        wm = "remote" if (loc_kind == "remote_global" or REMOTE_OPEN.search(loc_text)) else None
        out_loc = location if loc_kind == "india" or re.search(r"remote", location, re.I) else f"{location} (Global Remote)".strip()
        rows.append(
            _row(emp["name"], job.get("title"), out_loc, job.get("absolute_url"), job.get("id"), "greenhouse",
                 description=clean_text(clean_text(job.get("content", ""))),
                 posted_iso=job.get("first_published"), updated_iso=job.get("updated_at"), work_mode=wm)
        )
    return rows, "ok"


def lever(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    resp = http.get(f"https://api.lever.co/v0/postings/{cfg['company']}", params={"mode": "json"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    rows = []
    for job in resp.json():
        cats = job.get("categories") or {}
        location = cats.get("location") or ""
        every = " ".join(cats.get("allLocations") or []) + " " + location + " " + (job.get("country") or "")
        loc_kind = is_india_or_global_remote(every)
        if not RELEVANT.search(job.get("text", "")) or not loc_kind:
            continue
        wm = "remote" if (loc_kind == "remote_global" or REMOTE_OPEN.search(every) or (job.get("workplaceType") or "").lower() == "remote") else None
        out_loc = location if loc_kind == "india" or re.search(r"remote", location, re.I) else f"{location} (Global Remote)".strip()
        created = job.get("createdAt")
        rows.append(
            _row(emp["name"], job.get("text"), out_loc, job.get("hostedUrl"), job.get("id"), "lever",
                 description=clean_text((job.get("descriptionPlain") or "") + "\n" + (job.get("additionalPlain") or "")
                                        + "\n" + " ".join(clean_text(l.get("content", "")) for l in job.get("lists") or [])),
                 posted_iso=iso(datetime.fromtimestamp(created / 1000, timezone.utc)) if created else None,
                 apply_url=job.get("applyUrl"), work_mode=wm)
        )
    return rows, "ok"


def smartrecruiters(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    rows, seen = [], set()
    sr_terms = settings.get("ats_terms") or settings.get("workday_terms") or terms[:2]
    for term in sr_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        resp = http.get(f"https://api.smartrecruiters.com/v1/companies/{cfg['company']}/postings",
                        params={"country": "in", "q": term, "limit": 100})
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        for job in resp.json().get("content", []):
            if job.get("id") in seen or not RELEVANT.search(job.get("name", "")):
                continue
            seen.add(job.get("id"))
            loc = job.get("location") or {}
            place = ", ".join(x for x in [loc.get("city"), loc.get("region"), "India"] if x)
            is_rem = bool(loc.get("remote"))
            rows.append(_row(emp["name"], job.get("name"), place + (" (Remote)" if is_rem else ""),
                             f"https://jobs.smartrecruiters.com/{cfg['company']}/{job.get('id')}", job.get("id"),
                             "smartrecruiters", posted_iso=job.get("releasedDate"),
                             work_mode="remote" if is_rem else None))
    detail_rows = sorted(
        (r for r in rows if not _SKIP_DETAIL.search(r["title"])),
        key=lambda r: not bool(_LEADERSHIP.search(r["title"])),
    )
    for row in detail_rows[: settings.get("max_details_per_employer", 5)]:
        if budget.spent:
            break
        try:
            detail = http.get(
                f"https://api.smartrecruiters.com/v1/companies/{cfg['company']}/postings/{row['job_id']}",
                headers={"Accept": "application/json"},
            ).json()
            secs = ((detail.get("jobAd") or {}).get("sections") or {})
            parts = [clean_text((secs.get(k) or {}).get("text") or "") for k in ("jobDescription", "qualifications", "additionalInformation")]
            desc = "\n".join(p for p in parts if p)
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
        secs = " ".join((s.get("location") or "") for s in (job.get("secondaryLocations") or []))
        location = job.get("location") or ""
        loc_text = f"{location} {secs}".strip()
        loc_kind = is_india_or_global_remote(loc_text)
        if not RELEVANT.search(job.get("title", "")) or not loc_kind:
            continue
        wm = "remote" if (loc_kind == "remote_global" or job.get("isRemote") or REMOTE_OPEN.search(loc_text)) else None
        out_loc = (location or secs) if loc_kind == "india" or re.search(r"remote", location, re.I) else f"{location or secs} (Global Remote)".strip()
        rows.append(
            _row(emp["name"], job.get("title"), out_loc, job.get("jobUrl"),
                 job.get("id") or job.get("jobUrl"), "ashby",
                 description=clean_text(job.get("descriptionPlain") or job.get("descriptionHtml") or ""),
                 posted_iso=job.get("publishedAt"), apply_url=job.get("applyUrl"), work_mode=wm)
        )
    return rows, "ok"


def eightfold(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    host, domain = cfg["host"].rstrip("/"), cfg["domain"]
    api = cfg.get("api", "pcsx")
    ef_terms = settings.get("ats_terms") or settings.get("workday_terms") or ["analyst", "analytics"]
    rows, seen = [], set()
    for term in ef_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        if api == "v2":
            url = f"https://{host}/api/apply/v2/jobs"
            params = {"domain": domain, "query": term, "location": "India", "start": 0, "num": 20}
        else:
            url = f"https://{host}/api/pcsx/search"
            params = {"domain": domain, "query": term, "location": "India", "start": 0, "num": 20}
        resp = http.get(url, params=params, headers={"Accept": "application/json"})
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        data = resp.json()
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
            if not jid or jid in seen or not RELEVANT.search(title) or not _is_india(location):
                continue
            seen.add(jid)
            link = pos.get("canonicalPositionUrl") or pos.get("positionUrl") or f"/careers/job/{jid}"
            if link.startswith("/"):
                link = f"https://{host}{link}"
            ts = pos.get("postedTs") if api != "v2" else pos.get("t_create")
            posted_iso = iso(datetime.fromtimestamp(ts, timezone.utc)) if isinstance(ts, (int, float)) and ts > 0 else None
            desc = clean_text(pos.get("job_description") or "") if api == "v2" else ""
            wm = "remote" if REMOTE_OPEN.search(location) else None
            rows.append(_row(emp["name"], title, location, link, jid, "eightfold", posted_iso=posted_iso, description=desc, work_mode=wm))
    if api != "v2":
        detail_rows = sorted(
            (r for r in rows if not r.get("description") and not _SKIP_DETAIL.search(r["title"])),
            key=lambda r: not bool(_LEADERSHIP.search(r["title"])),
        )
        for row in detail_rows[: settings.get("max_details_per_employer", 5)]:
            if budget.spent:
                break
            try:
                d = http.get(
                    f"https://{host}/api/pcsx/position_details",
                    params={"position_id": row["job_id"], "domain": domain},
                    headers={"Accept": "application/json"},
                ).json()
                desc = clean_text(((d.get("data") or {}).get("jobDescription") or (d.get("data") or {}).get("job_description") or ""))
                if desc:
                    row["description"] = desc
            except Exception:
                continue
    return rows, "ok"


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
            "ddoKey": "refineSearch", "from": 0, "jobs": True, "counts": False, "size": 25,
            "keywords": term, "global": True, "selected_fields": {"country": ["India"]},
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
            if not jid or jid in seen or not RELEVANT.search(title) or not INDIA.search(location):
                continue
            seen.add(jid)
            seq = job.get("jobSeqNo") or jid
            link = job.get("applyUrl") or f"https://{host}{prefix}/job/{seq}"
            raw_date = job.get("postedDate") or job.get("dateCreated") or ""
            posted_date = raw_date[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", raw_date) else None
            rows.append(_row(emp["name"], title, location, link, jid, "phenom",
                             posted_date=posted_date, description=clean_text(job.get("descriptionTeaser") or "")))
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
        resp = http.get(f"https://{host}{path}", params={"q": term, "locationsearch": "India"})
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        soup = BeautifulSoup(resp.text or "", "html.parser")
        for tr in soup.select("tr.data-row"):
            a = tr.select_one("a.jobTitle-link")
            if not a or not a.get("href"):
                continue
            title = a.get_text(" ", strip=True)
            link = urljoin(f"https://{host}", a["href"])
            loc_el = tr.select_one(".jobLocation")
            location = loc_el.get_text(" ", strip=True) if loc_el else "India"
            if link in seen or not RELEVANT.search(title) or not INDIA.search(location):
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
                             posted_date=posted_date, posted_text=date_txt if not posted_date else None))
    return rows, "ok"


def amazon(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    amz_terms = settings.get("ats_terms") or settings.get("workday_terms") or ["analyst", "analytics"]
    rows, seen = [], set()
    for term in amz_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        resp = http.get(
            "https://www.amazon.jobs/en/search.json",
            params={"normalized_country_code[]": "IND", "base_query": term, "result_limit": 25, "sort": "recent"},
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
            desc = clean_text((job.get("description") or "") + "\n" + (job.get("basic_qualifications") or ""))
            rows.append(_row(emp["name"], title, location, link, jid, "amazon",
                             posted_date=posted_date, posted_text=date_txt if not posted_date else None, description=desc))
    return rows, "ok"


def oracle(http: Http, emp: dict, cfg: dict, terms, settings, budget: Budget):
    host, site = cfg["host"].rstrip("/"), cfg["site"]
    rows, seen = [], set()
    ora_terms = settings.get("ats_terms") or settings.get("workday_terms") or terms
    for term in ora_terms:
        if budget.spent:
            return rows, "budget_exhausted"
        finder = f'findReqs;siteNumber={site},facetsList=LOCATIONS;POSTING_DATES,limit=50,keyword="{term}",sortBy=POSTING_DATES_DESC'
        if cfg.get("location_id"):
            finder += f",locationId={cfg['location_id']}"
        resp = http.get(f"{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions",
                        params={"onlyData": "true", "expand": "requisitionList.secondaryLocations", "finder": finder})
        if resp.status_code != 200:
            return rows, f"http_{resp.status_code}"
        items = resp.json().get("items") or []
        for req in (items[0].get("requisitionList") if items else []) or []:
            rid = str(req.get("Id"))
            location = req.get("PrimaryLocation") or ""
            country = req.get("PrimaryLocationCountry") or ""
            in_india = cfg.get("india_only") or cfg.get("location_id") or country == "IN" or INDIA.search(location)
            if rid in seen or not in_india or not RELEVANT.search(req.get("Title", "")):
                continue
            seen.add(rid)
            rows.append(_row(emp["name"], req.get("Title"), location or "India",
                             f"{host}/hcmUI/CandidateExperience/en/sites/{site}/job/{rid}", rid, "oracle",
                             posted_date=req.get("PostedDate"), description=clean_text(req.get("ShortDescriptionStr") or "")))
    return rows, "ok"


from . import remote_feeds as _remote_feeds

ADAPTERS = {
    "workday": workday, "greenhouse": greenhouse, "lever": lever, "smartrecruiters": smartrecruiters,
    "oracle": oracle, "ashby": ashby, "eightfold": eightfold, "phenom": phenom,
    "successfactors": successfactors, "amazon": amazon,
    "himalayas": _remote_feeds.himalayas, "jobicy": _remote_feeds.jobicy,
    "weworkremotely": _remote_feeds.weworkremotely, "remoteok": _remote_feeds.remoteok,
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
