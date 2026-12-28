"""Keep the full text of open, shortlisted jobs in site/data/descriptions.json, for Job Hub.

The scan already reads these descriptions; before this, only the opening was kept. No extra requests are made.
"""
from .common import load_json, save_json

LIMIT = 12000


def save_descriptions(path, jobs, fresh):
    """`jobs` is the published list; `fresh` maps job id to the text read in this scan. Closed and filtered-out jobs are dropped."""
    before = (load_json(path, None) or {}).get("jobs", {})
    kept = {}
    for job in jobs:
        if job["excluded"] or job["closed"]:
            continue
        ids = [job["id"], *(job.get("alt_ids") or [])]
        text = next((source[i] for source in (fresh, before) for i in ids if source.get(i)), None)
        if text:
            kept[job["id"]] = text[:LIMIT]
    save_json(path, {"schema": 1, "jobs": kept})
    return len(kept)
