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
from pathlib import Path

from .common import ROOT
from .pipeline import WORKDAY_LOCAL, Scan


def git(*args, check=True):
    return subprocess.run(["git", *args], cwd=ROOT, check=check, text=True, encoding="utf-8", capture_output=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--minutes", type=float, default=60, help="time limit for the scan (default 60)")
    parser.add_argument("--min-portals", type=int, default=20, help="publish only if at least this many portals were read")
    parser.add_argument("--no-push", action="store_true", help="scan and save the file, but do not commit or push")
    args = parser.parse_args()

    if not args.no_push:
        branch = git("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        if branch != "main":
            sys.exit(f"Switch to the main branch first (currently on {branch}).")
        git("pull", "--rebase", "--autostash", "origin", "main")

    with tempfile.TemporaryDirectory(prefix="workday-") as folder:
        shard_path = Path(folder) / WORKDAY_LOCAL.name
        # A separate process, so the scan uses the code and archive that were just pulled.
        subprocess.run([sys.executable, "-m", "scanner.pipeline", "--ats-mode", "workday",
                        "--ats-minutes", str(args.minutes), "--ats-shard-out", str(shard_path)],
                       cwd=ROOT, check=True, env={**os.environ, "PYTHONIOENCODING": "utf-8"})
        states = Scan.load_ats_shard(shard_path)["ats_status"].values()
        read = sum(1 for s in states if s.get("state") == "ok")
        print(f"\nRead {read} of {len(states)} Workday portals.")
        if read < args.min_portals:
            sys.exit(f"Fewer than {args.min_portals} portals answered, so nothing was published. Try again in a few hours.")
        WORKDAY_LOCAL.parent.mkdir(parents=True, exist_ok=True)
        WORKDAY_LOCAL.write_bytes(shard_path.read_bytes())

    if args.no_push:
        print(f"Saved {WORKDAY_LOCAL}")
        return
    name = str(WORKDAY_LOCAL.relative_to(ROOT))
    git("add", "--", name)
    git("commit", "-m", f"Local Workday scan: {read} portals", "--", name)
    for _ in range(3):
        push = git("push", "origin", "HEAD:main", check=False)
        if push.returncode == 0:
            print("Published. The next scheduled scan will add these roles to the dashboard.")
            return
        git("pull", "--rebase", "--autostash", "origin", "main")
    sys.exit(f"The scan was saved and committed, but the push failed:\n{push.stderr}")


if __name__ == "__main__":
    main()
