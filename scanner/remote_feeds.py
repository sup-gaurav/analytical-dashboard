"""Public zero-auth remote job API/RSS feed adapters with strict India/Gulf/Global geo filtering."""
from __future__ import annotations

import html
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from xml.etree import ElementTree

from .common import Budget, Http, clean_text, iso, stable_id

_HIMALAYAS_TERMS = (
    "analytics",
    "head of analytics",
    "director analytics",
    "analytics manager",
    "vp analytics",
    "business intelligence",
    "sas",
    "reporting",
    "data analyst",
    "business analyst",
    "credit risk",
    "decision science",
    "pricing",
    "insights",
)
_JOBICY_TAGS = ("analytics", "data", "business", "finance")
_WWR_FEEDS = (
    "https://weworkremotely.com/categories/remote-management-and-finance-jobs.rss",
    "https://weworkremotely.com/categories/remote-product-jobs.rss",
    "https://weworkremotely.com/categories/remote-programming-jobs.rss",
    "https://weworkremotely.com/categories/remote-all-other-remote-jobs.rss",
)
_EXPLICIT_OPEN = re.compile(
    r"worldwide|anywhere|global|all regions|all countries|apac|asia[\s-]*pacific|middle east|remote[\s,-]*india|india[\s,-]*remote|pan[\s-]*india",
    re.I,
)
_RESTRICTED_REGION = re.compile(
    r"\b(us|u\.s\.|usa|united states|north america|americas|canada|uk|u\.k\.|united kingdom|"
    r"europe|eu|emea|latam|latin america|australia|anz|germany|france|spain|poland|ireland|"
    r"netherlands|brazil|mexico|japan|korea|china|singapore only)\b",
    re.I,
)


def is_eligible_remote_geo(location_text: str, restrictions: list[str] | None = None) -> bool:
    """Return True iff the remote job is eligible in India, target Gulf hubs, or unrestricted global/APAC."""
    from . import ats

    loc = (location_text or "").strip()
    restr = [str(r).strip() for r in (restrictions or []) if str(r).strip()]
    combined = " ; ".join(x for x in ([loc] + restr) if x)

    # Explicit India or Gulf target always passes (unless US Indiana without explicit India)
    if restr:
        if any(ats._is_india(r) or ats.GULF_TARGET.search(r) for r in restr):
            return True
        if any(_EXPLICIT_OPEN.search(r) for r in restr):
            return True
        return False

    if not combined:
        # Empty restriction on an explicitly worldwide remote board -> treat as open
        return True

    if ats._is_india(combined) or ats.GULF_TARGET.search(combined):
        return True
    # Multi-region listings (e.g. "APAC, EMEA, USA") explicitly cover India/Gulf.
    if _EXPLICIT_OPEN.search(combined) or re.fullmatch(r"\s*remote\s*", loc, re.I):
        return True
    if _RESTRICTED_REGION.search(combined):
        return False
    # Any other single-country/unknown region (e.g., "Philippines", "Time zone: CST") is rejected conservatively
    return False


def _epoch_iso(value) -> str | None:
    try:
        ts = float(value)
        if ts > 1e12:
            ts /= 1000.0
        if ts > 0:
            return iso(datetime.fromtimestamp(ts, timezone.utc))
    except (TypeError, ValueError):
        pass
    return None


def _rfc2822_iso(value: str | None) -> str | None:
    if not value:
        return None
    try:
        dt = parsedate_to_datetime(value)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return iso(dt)
    except (TypeError, ValueError, IndexError):
        return None


def _loc_label(location_text: str, restrictions: list[str] | None = None) -> str:
    from . import ats

    restr = [str(r).strip() for r in (restrictions or []) if str(r).strip()]
    for item in restr + ([location_text] if location_text else []):
        if ats._is_india(item):
            return f"Remote, {item}" if "remote" not in item.lower() else item
        if ats.GULF_TARGET.search(item):
            return f"Remote, {item}" if "remote" not in item.lower() else item
    if location_text and location_text.strip():
        loc = location_text.strip()
        return loc if "remote" in loc.lower() else f"Remote, {loc}"
    return "Remote, Worldwide"


def himalayas(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    from . import ats

    rows, seen = [], set()
    urls: list[tuple[str, dict]] = []
    # Targeted India/Worldwide/UAE search using `page` (Himalayas ignores `offset` on /search).
    for q in _HIMALAYAS_TERMS:
        max_p = 5 if q in ("analytics", "analytics manager", "director analytics") else 2
        for page in range(1, max_p + 1):
            urls.append(("https://himalayas.app/jobs/api/search", {"q": q, "country": "India", "limit": 20, "page": page}))
    urls.extend([
        ("https://himalayas.app/jobs/api/search", {"q": "analytics", "worldwide": "true", "limit": 20, "page": 1}),
        ("https://himalayas.app/jobs/api/search", {"q": "analytics", "worldwide": "true", "limit": 20, "page": 2}),
        ("https://himalayas.app/jobs/api/search", {"q": "analytics", "country": "United Arab Emirates", "limit": 20, "page": 1}),
        ("https://himalayas.app/jobs/api/search", {"q": "analytics", "country": "Saudi Arabia", "limit": 20, "page": 1}),
        ("https://himalayas.app/jobs/api/search", {"q": "analytics", "country": "Qatar", "limit": 20, "page": 1}),
    ])
    ok_calls = 0
    for url, params in urls:
        if budget.spent:
            return rows, "budget_exhausted"
        try:
            resp = http.get(url, params=params, headers={"Accept": "application/json"})
        except Exception:
            continue
        if resp.status_code != 200:
            continue
        try:
            data = resp.json()
        except ValueError:
            continue
        jobs = data.get("jobs") if isinstance(data, dict) else None
        if not isinstance(jobs, list):
            continue
        ok_calls += 1
        if not jobs:
            continue
        for job in jobs:
            title = html.unescape(str(job.get("title") or "")).strip()
            if not title or not ats.RELEVANT.search(title):
                continue
            restr = job.get("locationRestrictions")
            if not isinstance(restr, list):
                restr = []
            loc_str = ", ".join(str(x) for x in restr if x) or "Worldwide"
            if not is_eligible_remote_geo(loc_str, restr):
                continue
            link = str(job.get("applicationLink") or job.get("guid") or "").strip()
            jid = str(job.get("guid") or link or stable_id(title, str(job.get("companyName") or "")))
            dedup = jid.lower()
            if dedup in seen or (link and link.lower() in seen):
                continue
            seen.add(dedup)
            if link:
                seen.add(link.lower())
            company = html.unescape(str(job.get("companyName") or "")).strip() or "Unknown"
            desc = clean_text(str(job.get("description") or job.get("excerpt") or ""))
            posted_iso = _epoch_iso(job.get("pubDate"))
            rows.append(ats._row(
                company, title, _loc_label(loc_str, restr), link, stable_id(jid), "himalayas",
                description=desc, posted_iso=posted_iso, work_mode="remote", apply_url=link,
            ))
    if not ok_calls:
        return [], "error"
    return rows, "ok"


def remotive(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    from . import ats

    rows, seen = [], set()
    queries = (
        {"category": "data", "limit": 100},
        {"category": "finance-legal", "limit": 100},
        {"search": "analytics", "limit": 100},
    )
    ok_calls = 0
    for params in queries:
        if budget.spent:
            return rows, "budget_exhausted"
        try:
            resp = http.get("https://remotive.com/api/remote-jobs", params=params, headers={"Accept": "application/json"})
        except Exception:
            continue
        if resp.status_code != 200:
            continue
        try:
            data = resp.json()
        except ValueError:
            continue
        jobs = data.get("jobs") if isinstance(data, dict) else None
        if not isinstance(jobs, list):
            continue
        ok_calls += 1
        for job in jobs:
            title = html.unescape(str(job.get("title") or "")).strip()
            if not title or not ats.RELEVANT.search(title):
                continue
            loc = str(job.get("candidate_required_location") or "").strip()
            if not is_eligible_remote_geo(loc):
                continue
            jid = str(job.get("id") or "")
            link = str(job.get("url") or "").strip()
            if not jid or jid in seen:
                continue
            seen.add(jid)
            company = html.unescape(str(job.get("company_name") or "")).strip() or "Unknown"
            desc = clean_text(str(job.get("description") or ""))
            pub = str(job.get("publication_date") or "").strip()
            posted_iso = pub if "T" in pub else (f"{pub[:10]}T00:00:00Z" if len(pub) >= 10 else None)
            rows.append(ats._row(
                company, title, _loc_label(loc), link, jid, "remotive",
                description=desc, posted_iso=posted_iso, work_mode="remote", apply_url=link,
            ))
    if not ok_calls:
        return [], "error"
    return rows, "ok"


def jobicy(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    from . import ats

    rows, seen = [], set()
    ok_calls = 0
    for tag in _JOBICY_TAGS:
        if budget.spent:
            return rows, "budget_exhausted"
        try:
            resp = http.get(
                "https://jobicy.com/api/v2/remote-jobs",
                params={"count": 50, "tag": tag},
                headers={"Accept": "application/json"},
            )
        except Exception:
            continue
        if resp.status_code != 200:
            continue
        try:
            data = resp.json()
        except ValueError:
            continue
        jobs = data.get("jobs") if isinstance(data, dict) else None
        if not isinstance(jobs, list):
            continue
        ok_calls += 1
        for job in jobs:
            title = html.unescape(str(job.get("jobTitle") or "")).strip()
            if not title or not ats.RELEVANT.search(title):
                continue
            geo = str(job.get("jobGeo") or "").strip()
            if not is_eligible_remote_geo(geo):
                continue
            jid = str(job.get("id") or "")
            link = str(job.get("url") or "").strip()
            if not jid or jid in seen:
                continue
            seen.add(jid)
            company = html.unescape(str(job.get("companyName") or "")).strip() or "Unknown"
            desc = clean_text(str(job.get("jobDescription") or job.get("jobExcerpt") or ""))
            pub = str(job.get("pubDate") or "").strip()
            posted_iso = None
            if pub:
                norm_pub = pub.replace(" ", "T")
                posted_iso = norm_pub if norm_pub.endswith("Z") or "+" in norm_pub[10:] else f"{norm_pub}Z"
            rows.append(ats._row(
                company, title, _loc_label(geo), link, jid, "jobicy",
                description=desc, posted_iso=posted_iso, work_mode="remote", apply_url=link,
            ))
    if not ok_calls:
        return [], "error"
    return rows, "ok"


def _parse_wwr_rss(markup: bytes | str) -> list[dict]:
    items = []
    root = ElementTree.fromstring(markup)
    for item in root.findall(".//item"):
        raw_title = html.unescape((item.findtext("title") or "").strip())
        if ": " in raw_title:
            company, title = raw_title.split(": ", 1)
        elif ":" in raw_title:
            company, title = raw_title.split(":", 1)
        else:
            company, title = "Unknown", raw_title
        region = html.unescape((item.findtext("region") or "").strip())
        link = (item.findtext("link") or "").strip()
        guid = (item.findtext("guid") or link).strip()
        pub_date = (item.findtext("pubDate") or "").strip()
        desc = clean_text(item.findtext("description") or "")
        items.append({
            "company": company.strip() or "Unknown",
            "title": title.strip(),
            "region": region,
            "link": link,
            "guid": guid,
            "posted_iso": _rfc2822_iso(pub_date),
            "description": desc,
        })
    return items


def weworkremotely(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    from . import ats

    rows, seen = [], set()
    ok_calls = 0
    for feed_url in _WWR_FEEDS:
        if budget.spent:
            return rows, "budget_exhausted"
        try:
            resp = http.get(feed_url)
        except Exception:
            continue
        if resp.status_code != 200:
            continue
        try:
            parsed = _parse_wwr_rss(resp.content if hasattr(resp, "content") and resp.content else resp.text)
        except Exception:
            continue
        ok_calls += 1
        for item in parsed:
            title = item["title"]
            if not title or not ats.RELEVANT.search(title):
                continue
            if not is_eligible_remote_geo(item["region"]):
                continue
            jid = stable_id(item["guid"] or item["link"] or f"{item['company']}|{title}")
            if jid in seen:
                continue
            seen.add(jid)
            rows.append(ats._row(
                item["company"], title, _loc_label(item["region"]), item["link"], jid, "weworkremotely",
                description=item["description"], posted_iso=item["posted_iso"],
                work_mode="remote", apply_url=item["link"],
            ))
    if not ok_calls:
        return [], "error"
    return rows, "ok"


def remoteok(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    from . import ats

    resp = http.get("https://remoteok.com/api", headers={"Accept": "application/json"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    try:
        data = resp.json()
    except ValueError:
        return [], "unexpected_response"
    if not isinstance(data, list):
        return [], "unexpected_response"
    rows, seen = [], set()
    for job in data[1:]:
        if not isinstance(job, dict):
            continue
        title = html.unescape(str(job.get("position") or "")).strip()
        if not title or not ats.RELEVANT.search(title):
            continue
        loc = str(job.get("location") or "").strip()
        if not is_eligible_remote_geo(loc):
            continue
        jid = str(job.get("id") or "")
        if not jid or jid in seen:
            continue
        seen.add(jid)
        company = html.unescape(str(job.get("company") or "")).strip() or "Unknown"
        link = str(job.get("url") or job.get("apply_url") or "").strip()
        apply_url = str(job.get("apply_url") or link).strip()
        desc = clean_text(str(job.get("description") or ""))
        posted_iso = _epoch_iso(job.get("epoch")) or (str(job.get("date")) if job.get("date") else None)
        rows.append(ats._row(
            company, title, _loc_label(loc), link, jid, "remoteok",
            description=desc, posted_iso=posted_iso, work_mode="remote", apply_url=apply_url,
        ))
    return rows, "ok"


def workingnomads(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    from . import ats

    resp = http.get("https://www.workingnomads.com/api/exposed_jobs/", headers={"Accept": "application/json"})
    if resp.status_code != 200:
        return [], f"http_{resp.status_code}"
    try:
        data = resp.json()
    except ValueError:
        return [], "unexpected_response"
    if not isinstance(data, list):
        return [], "unexpected_response"
    rows, seen = [], set()
    for job in data:
        if not isinstance(job, dict):
            continue
        title = html.unescape(str(job.get("title") or "")).strip()
        if not title or not ats.RELEVANT.search(title):
            continue
        loc = str(job.get("location") or "").strip()
        if not is_eligible_remote_geo(loc):
            continue
        link = str(job.get("url") or "").strip()
        company = html.unescape(str(job.get("company_name") or "")).strip() or "Unknown"
        jid = stable_id(link or f"{company}|{title}")
        if jid in seen:
            continue
        seen.add(jid)
        desc = clean_text(str(job.get("description") or ""))
        pub = str(job.get("pub_date") or "").strip()
        posted_iso = pub if "T" in pub else (f"{pub[:10]}T00:00:00Z" if len(pub) >= 10 else None)
        rows.append(ats._row(
            company, title, _loc_label(loc), link, jid, "workingnomads",
            description=desc, posted_iso=posted_iso, work_mode="remote", apply_url=link,
        ))
    return rows, "ok"


def arbeitnow(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    from . import ats

    rows, seen = [], set()
    ok_calls = 0
    for page in (1, 2, 3):
        if budget.spent:
            return rows, "budget_exhausted"
        try:
            resp = http.get("https://www.arbeitnow.com/api/job-board-api", params={"page": page}, headers={"Accept": "application/json"})
        except Exception:
            continue
        if resp.status_code != 200:
            if page == 1:
                return [], f"http_{resp.status_code}"
            break
        try:
            data = resp.json()
        except ValueError:
            continue
        jobs = data.get("data") if isinstance(data, dict) else None
        if not isinstance(jobs, list):
            continue
        ok_calls += 1
        if not jobs:
            break
        for job in jobs:
            if not isinstance(job, dict):
                continue
            title = html.unescape(str(job.get("title") or "")).strip()
            if not title or not ats.RELEVANT.search(title):
                continue
            loc = str(job.get("location") or "").strip()
            is_rem = bool(job.get("remote"))
            if is_rem and not loc:
                loc = "Remote"
            if not is_eligible_remote_geo("Remote" if is_rem and not ats._is_india(loc) and not ats.GULF_TARGET.search(loc) else loc):
                continue
            if not is_rem and not ats._is_india(loc) and not ats.GULF_TARGET.search(loc):
                continue
            slug = str(job.get("slug") or "")
            link = str(job.get("url") or "").strip()
            jid = slug or stable_id(link or title)
            if not jid or jid in seen:
                continue
            seen.add(jid)
            company = html.unescape(str(job.get("company_name") or "")).strip() or "Unknown"
            desc = clean_text(str(job.get("description") or ""))
            posted_iso = _epoch_iso(job.get("created_at"))
            rows.append(ats._row(
                company, title, _loc_label(loc if not is_rem else (loc or "Remote")), link, jid, "arbeitnow",
                description=desc, posted_iso=posted_iso,
                work_mode="remote" if is_rem else None, apply_url=link,
            ))
    if not ok_calls:
        return [], "error"
    return rows, "ok"


def adzuna(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    import os
    from . import ats

    app_id = os.environ.get("ADZUNA_APP_ID", "").strip()
    app_key = os.environ.get("ADZUNA_APP_KEY", "").strip()
    if not app_id or not app_key:
        return [], "not_configured"
    queries = ("VP Director Analytics", "Head of Analytics SAS", "Senior Manager Analytics SQL Python", "Credit Risk Analytics Manager")
    rows, seen, ok_calls = [], set(), 0
    for q in queries:
        if budget.spent:
            return rows, "budget_exhausted"
        try:
            resp = http.get(
                "https://api.adzuna.com/v1/api/jobs/in/search/1",
                params={"app_id": app_id, "app_key": app_key, "what": q, "results_per_page": 30, "content-type": "application/json"},
                headers={"Accept": "application/json"},
            )
        except Exception:
            continue
        if resp.status_code != 200:
            continue
        try:
            results = resp.json().get("results") or []
        except ValueError:
            continue
        ok_calls += 1
        for job in results:
            jid = str(job.get("id") or "")
            title = html.unescape(str(job.get("title") or "")).strip()
            if not jid or jid in seen or not ats.RELEVANT.search(title):
                continue
            seen.add(jid)
            company = html.unescape(str((job.get("company") or {}).get("display_name") or "Unknown")).strip()
            loc = str((job.get("location") or {}).get("display_name") or "India").strip()
            link = str(job.get("redirect_url") or "").strip()
            desc = clean_text(str(job.get("description") or ""))
            posted_iso = str(job.get("created") or "").strip() or None
            rows.append(ats._row(company, title, loc, link, jid, "adzuna", description=desc, posted_iso=posted_iso, apply_url=link))
    if not ok_calls:
        return [], "error"
    return rows, "ok"


def jooble(http: Http, emp: dict, cfg: dict, terms, settings: dict, budget: Budget):
    import os
    from . import ats

    api_key = os.environ.get("JOOBLE_API_KEY", "").strip()
    if not api_key:
        return [], "not_configured"
    queries = (("analytics director", "India"), ("sas analytics manager", "India"), ("credit risk analytics", "India"), ("analytics manager", "Dubai"))
    rows, seen, ok_calls = [], set(), 0
    for kw, loc in queries:
        if budget.spent:
            return rows, "budget_exhausted"
        try:
            resp = http.post(f"https://jooble.org/api/{api_key}", json={"keywords": kw, "location": loc, "page": 1}, headers={"Content-Type": "application/json", "Accept": "application/json"})
        except Exception:
            continue
        if resp.status_code != 200:
            continue
        try:
            jobs = resp.json().get("jobs") or []
        except ValueError:
            continue
        ok_calls += 1
        for job in jobs:
            link = str(job.get("link") or "").strip()
            jid = str(job.get("id") or stable_id(link))
            title = html.unescape(str(job.get("title") or "")).strip()
            if not jid or jid in seen or not ats.RELEVANT.search(title):
                continue
            seen.add(jid)
            company = html.unescape(str(job.get("company") or "Unknown")).strip()
            place = str(job.get("location") or loc).strip()
            desc = clean_text(str(job.get("snippet") or ""))
            updated = str(job.get("updated") or "").strip()
            posted_iso = updated if "T" in updated else (f"{updated[:10]}T00:00:00Z" if len(updated) >= 10 else None)
            rows.append(ats._row(company, title, place, link, jid, "jooble", description=desc, posted_iso=posted_iso, apply_url=link))
    if not ok_calls:
        return [], "error"
    return rows, "ok"


REMOTE_ADAPTERS = {
    "himalayas": himalayas,
    "remotive": remotive,
    "jobicy": jobicy,
    "weworkremotely": weworkremotely,
    "remoteok": remoteok,
    "workingnomads": workingnomads,
    "arbeitnow": arbeitnow,
    "adzuna": adzuna,
    "jooble": jooble,
}
