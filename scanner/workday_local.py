"""Scan every Workday portal from your own computer and publish the result.

Workday limits GitHub's shared servers heavily, so most portals fail there. This command
scans them from this computer, commits one file (state/workday_local.json.gz) and pushes it.
The next scheduled scan on GitHub merges, scores and publishes those roles.

Usage, from the main branch of the repository:
    python -m scanner.workday_local
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .common import ROOT, age_hours, parse_iso
from .pipeline import WORKDAY_LOCAL, Scan

IST = timezone(timedelta(hours=5, minutes=30))
DEFAULT_GIT_NAME = "Gaurav Singh"
DEFAULT_GIT_EMAIL = "sup-gaurav@users.noreply.github.com"


def git(*args, check=True):
    return subprocess.run(
        ["git", "-c", "safe.directory=*", *args],
        cwd=ROOT,
        check=check,
        text=True,
        encoding="utf-8",
        capture_output=True,
    )


def _log(msg: str, log_file: str | None) -> None:
    now = datetime.now(timezone.utc)
    line = f"[{now.strftime('%Y-%m-%dT%H:%M:%SZ')} | {now.astimezone(IST).strftime('%Y-%m-%d %H:%M IST')}] {msg}"
    print(line, flush=True)
    if log_file:
        path = Path(log_file)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")


def is_fresh(path: Path, min_age_hours: float, now: datetime | None = None) -> tuple[bool, str]:
    """Return ``(True, reason)`` if ``path`` holds a Workday shard younger than ``min_age_hours``."""
    if min_age_hours <= 0:
        return False, "freshness check disabled"
    if not path.exists():
        return False, "no local Workday shard yet"
    try:
        started = parse_iso(Scan.load_ats_shard(path).get("started"))
    except (OSError, EOFError, ValueError):
        return False, "local Workday shard unreadable"
    if not started:
        return False, "local Workday shard has no timestamp"
    ref = now or datetime.now(timezone.utc)
    age = age_hours(started, ref)
    if age < min_age_hours:
        return True, f"skip: local Workday shard is {age:.2f}h old (< {min_age_hours:.2f}h)"
    return False, f"stale: local Workday shard is {age:.2f}h old (>= {min_age_hours:.2f}h)"


def main(argv: list[str] | None = None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--minutes", type=float, default=45, help="time limit for the scan (default 45)")
    parser.add_argument("--min-portals", type=int, default=20, help="publish only if at least this many portals were read")
    parser.add_argument("--min-age-hours", type=float, default=0.0, help="skip if existing shard is newer than this many hours")
    parser.add_argument("--max-details-per-portal", type=int, default=10, help="detail fetches per portal (default 10)")
    parser.add_argument("--cluster-pause", type=int, default=45, help="seconds to pause a Workday cluster after 429 (default 45)")
    parser.add_argument("--log-file", default=None, help="optional log file path")
    parser.add_argument("--no-push", action="store_true", help="scan and save the file, but do not commit or push")
    args = parser.parse_args(argv)

    fresh, reason = is_fresh(WORKDAY_LOCAL, args.min_age_hours)
    if fresh:
        _log(reason, args.log_file)
        return

    if not args.no_push:
        branch = git("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        if branch != "main":
            _log(f"error: switch to main branch first (currently on {branch})", args.log_file)
            sys.exit(1)
        git("pull", "--rebase", "--autostash", "origin", "main")

    with tempfile.TemporaryDirectory(prefix="workday-") as folder:
        shard_path = Path(folder) / WORKDAY_LOCAL.name
        env = {
            **os.environ,
            "PYTHONIOENCODING": "utf-8",
            "MAX_DETAILS_PER_PORTAL": str(max(1, args.max_details_per_portal)),
            "WD_CLUSTER_PAUSE": str(max(10, args.cluster_pause)),
        }
        _log(f"start: scanning Workday portals (minutes={args.minutes}, details={args.max_details_per_portal})", args.log_file)
        subprocess.run(
            [sys.executable, "-m", "scanner.pipeline", "--ats-mode", "workday",
             "--ats-minutes", str(args.minutes), "--ats-shard-out", str(shard_path)],
            cwd=ROOT,
            check=True,
            env=env,
        )
        states = list(Scan.load_ats_shard(shard_path)["ats_status"].values())
        read = sum(1 for s in states if s.get("state") == "ok")
        _log(f"done: read {read} of {len(states)} Workday portals", args.log_file)
        if read < args.min_portals:
            _log(f"abort: fewer than {args.min_portals} portals answered, nothing published", args.log_file)
            sys.exit(1)
        WORKDAY_LOCAL.parent.mkdir(parents=True, exist_ok=True)
        WORKDAY_LOCAL.write_bytes(shard_path.read_bytes())

    if args.no_push:
        _log(f"saved: {WORKDAY_LOCAL}", args.log_file)
        return
    name = str(WORKDAY_LOCAL.relative_to(ROOT))
    git("add", "--", name)
    has_name = bool(git("config", "--get", "user.name", check=False).stdout.strip())
    commit_cmd = ["commit", "-m", f"Local Workday scan: {read} portals", "--", name]
    if not has_name:
        commit_cmd = ["-c", f"user.name={DEFAULT_GIT_NAME}", "-c", f"user.email={DEFAULT_GIT_EMAIL}", *commit_cmd]
    git(*commit_cmd)
    for _ in range(3):
        push = git("push", "origin", "HEAD:main", check=False)
        if push.returncode == 0:
            _log(f"published: {read}/{len(states)} Workday portals pushed to origin/main", args.log_file)
            return
        git("pull", "--rebase", "--autostash", "origin", "main")
    _log(f"error: push failed: {push.stderr.strip()[:200]}", args.log_file)
    sys.exit(1)


if __name__ == "__main__":
    main()
