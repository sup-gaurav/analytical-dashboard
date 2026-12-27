"""Portal diagnostics: shows how career portals answer this machine, with few requests.

Run from GitHub Actions (workflow: Source diagnostics, target: portals).
"""
from __future__ import annotations

import time

import requests

from .common import CONFIG, USER_AGENT, load_json

SHOW = ("retry-after", "server", "location", "content-type", "x-ratelimit-limit", "x-ratelimit-remaining", "ratelimit", "via", "cf-ray", "x-cache")
PLAIN = {"User-Agent": "analytical-dashboard job reader", "Accept": "application/json"}


def show(label, call):
    began = time.monotonic()
    try:
        r = call()
    except requests.RequestException as exc:
        print(f"  {label}: {type(exc).__name__} {str(exc)[:120]}", flush=True)
        return None
    heads = {k: v[:90] for k, v in r.headers.items() if k.lower() in SHOW}
    print(f"  {label}: HTTP {r.status_code} {time.monotonic() - began:.1f}s {len(r.content)}b {heads} {r.text[:110]!r}", flush=True)
    return r


def jobs(session, ats, headers, term="analytics", timeout=20):
    host, site = ats["host"], ats["site"]
    url = f"https://{host}/wday/cxs/{host.split('.')[0]}/{site}/jobs"
    return session.post(url, json={"appliedFacets": {}, "limit": 20, "offset": 0, "searchText": term}, timeout=timeout,
                        headers={"Content-Type": "application/json", "Accept": "application/json", **headers})


def recovery(by_cluster, minutes=14):
    """One request per refused cluster every few minutes: does the limit clear, and how much is then allowed?"""
    began, tenants = time.monotonic(), {c: iter(by_cluster[c]) for c in by_cluster if len(by_cluster[c]) > 20}
    while time.monotonic() - began < minutes * 60 and tenants:
        for c in list(tenants):
            allowed = 0
            for e in tenants[c]:
                r = show(f"+{time.monotonic() - began:.0f}s {c} {e['name']}", lambda: jobs(requests.Session(), e["ats"], {"User-Agent": USER_AGENT}))
                if r is None or r.status_code == 429:
                    break
                allowed += 1
                if allowed >= 25:
                    break
                time.sleep(2)
            print(f"  => {c}: {allowed} answered in a row", flush=True)
            if allowed >= 25:
                tenants.pop(c)
        time.sleep(170)


def oracle_302(emps):
    e = next(x for x in emps if x["id"] == "jpmorgan-chase")
    host, site = e["ats"]["host"].rstrip("/"), e["ats"]["site"]
    for path, params in ((f"/hcmRestApi/resources/latest/recruitingCEJobRequisitions", {"onlyData": "true", "finder": f"findReqs;siteNumber={site},limit=5"}),
                         (f"/hcmUI/CandidateExperience/en/sites/{site}/jobs", None)):
        r = show("jpm " + path, lambda: requests.get(host + path, params=params, headers={"User-Agent": USER_AGENT}, timeout=20, allow_redirects=False))
        if r is not None:
            print("   headers:", {k: v[:150] for k, v in r.headers.items() if k.lower() != "set-cookie"})
            print("   body:", " ".join(r.text[:900].split()))


def main():
    import sys
    if "--recovery" in sys.argv:
        emps = load_json(CONFIG / "gcc_employers.json")["employers"]
        extra = load_json(CONFIG / "gcc_listing_sources.json")
        clusters = {}
        # Three employers are read from a sitemap today: does the standard feed answer for them?
        trial = [{"name": n + " (trial)", "ats": {"type": "workday", "host": h, "site": s}} for n, h, s in (
            ("Lloyds", "lbg.wd3.myworkdayjobs.com", "Lloyds_Technology_Centre"),
            ("Sun Life", "sunlife.wd3.myworkdayjobs.com", "Experienced-Jobs"),
            ("Ameriprise", "ameriprise.wd5.myworkdayjobs.com", "Ameriprise"))]
        for e in trial + emps + extra:
            if (e.get("ats") or {}).get("type") == "workday":
                clusters.setdefault(".".join(e["ats"]["host"].split(".")[1:]), []).append(e)
        oracle_302(emps)
        recovery(clusters)
        return
    emps = load_json(CONFIG / "gcc_employers.json")["employers"]
    extra = load_json(CONFIG / "gcc_listing_sources.json")
    by_cluster = {}
    for e in emps + extra:
        a = e.get("ats") or {}
        if a.get("type") == "workday":
            by_cluster.setdefault(".".join(a["host"].split(".")[1:]), []).append(e)
    print("Workday portals per cluster:", {k: len(v) for k, v in by_cluster.items()})
    biggest = sorted(by_cluster, key=lambda k: -len(by_cluster[k]))
    browser = {"User-Agent": USER_AGENT}

    print("== first request on each cluster")
    for c in biggest:
        e = by_cluster[c][0]
        show(f"{c} {e['name']}", lambda: jobs(requests.Session(), e["ats"], browser))
        time.sleep(3)

    main_cluster = by_cluster[biggest[0]]
    print("== same portal: identification")
    a = main_cluster[1]["ats"]
    show("plain identification", lambda: jobs(requests.Session(), a, PLAIN))
    time.sleep(15)
    show("careers page", lambda: requests.get(f"https://{a['host']}/{a['site']}", headers=PLAIN, timeout=20))
    show("robots.txt", lambda: requests.get(f"https://{a['host']}/robots.txt", headers=PLAIN, timeout=20))

    print("== spacing: a new portal on the largest cluster after each pause")
    for gap, e in zip((5, 10, 20, 40, 60, 90), main_cluster[2:]):
        time.sleep(gap)
        show(f"after {gap}s {e['name']}", lambda: jobs(requests.Session(), e["ats"], PLAIN))

    print("== Oracle")
    for name in ("jpmorgan-chase", "kpmg", "tata-capital", "goldman-sachs"):
        e = next(x for x in emps if x["id"] == name)
        host, site = e["ats"]["host"].rstrip("/"), e["ats"]["site"]
        base = f"{host}/hcmRestApi/resources/latest"
        finder = f'findReqs;siteNumber={site},facetsList=LOCATIONS;POSTING_DATES,limit=5,offset=0,keyword="analytics",sortBy=POSTING_DATES_DESC'
        if e["ats"].get("location_id"):
            finder += f",locationId={e['ats']['location_id']}"
        for ua in (browser, PLAIN):
            r = show(f"{name} list {ua['User-Agent'][:12]}", lambda: requests.get(
                f"{base}/recruitingCEJobRequisitions", headers=ua, timeout=20, allow_redirects=False,
                params={"onlyData": "true", "expand": "requisitionList.secondaryLocations", "finder": finder}))
            time.sleep(2)
        try:
            rid = r.json()["items"][0]["requisitionList"][0]["Id"]
        except Exception as exc:
            print("   no posting to open:", type(exc).__name__)
            continue
        d = show(f"{name} details {rid}", lambda: requests.get(
            f"{base}/recruitingCEJobRequisitionDetails", headers=PLAIN, timeout=20,
            params={"onlyData": "true", "expand": "all", "finder": f'ById;Id="{rid}",siteNumber={site}'}))
        try:
            print("   text fields:", {k: len(v) for k, v in d.json()["items"][0].items() if isinstance(v, str) and len(v) > 60})
        except Exception as exc:
            print("   details unreadable:", type(exc).__name__)
        time.sleep(2)


if __name__ == "__main__":
    main()
