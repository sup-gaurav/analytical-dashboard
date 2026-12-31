"""Trigger the GitHub Actions scan workflow when it is due.

Pure standard library so it can run silently from Windows Task Scheduler or cron
via ``pythonw -m scanner.trigger_scan``. Uses ``GITHUB_TOKEN`` if present,
otherwise reads credentials from Git Credential Manager in memory without ever
printing or logging the token.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

IST = timezone(timedelta(hours=5, minutes=30))
ACTIVE_STATUSES = {"in_progress", "queued", "pending", "waiting"}


def _parse_iso(stamp: str | None) -> datetime | None:
    if not stamp:
        return None
    try:
        dt = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def should_trigger(
    runs: list[dict],
    now: datetime,
    min_age_hours: float = 3.75,
    min_real_duration_sec: int = 300,
) -> tuple[bool, str]:
    """Return ``(True, reason)`` when a new scan should be dispatched."""
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)

    for run in runs:
        status = run.get("status")
        if status in ACTIVE_STATUSES:
            return False, f"skip: run #{run.get('run_number')} ({run.get('id')}) is {status}"

    for run in runs:
        if run.get("status") != "completed" or run.get("conclusion") != "success":
            continue
        created = _parse_iso(run.get("created_at"))
        updated = _parse_iso(run.get("updated_at"))
        if not created or not updated:
            continue
        if (updated - created).total_seconds() < min_real_duration_sec:
            # Ignore fast gate-only skipped runs so retries never reset the clock.
            continue
        age_hours = (now - created).total_seconds() / 3600.0
        if age_hours < min_age_hours:
            return False, (
                f"skip: last real scan #{run.get('run_number')} started "
                f"{age_hours:.2f}h ago (< {min_age_hours:.2f}h)"
            )
        return True, (
            f"trigger: last real scan #{run.get('run_number')} started "
            f"{age_hours:.2f}h ago (>= {min_age_hours:.2f}h)"
        )

    return True, "trigger: no prior real successful scan found"


def _get_token() -> str | None:
    env_tok = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if env_tok:
        return env_tok.strip()
    proc = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        text=True,
        capture_output=True,
        timeout=15,
        check=False,
    )
    for line in (proc.stdout or "").splitlines():
        if line.startswith("password="):
            tok = line.split("=", 1)[1].strip()
            return tok or None
    return None


def _api(method: str, path: str, token: str, payload: dict | None = None) -> tuple[int, dict]:
    url = f"https://api.github.com{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "analytical-dashboard-trigger",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read().decode("utf-8", "ignore")
            return resp.status, (json.loads(body) if body else {})
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "ignore")
        try:
            parsed = json.loads(body)
        except ValueError:
            parsed = {"message": body[:200]}
        return exc.code, parsed


def _log(msg: str, log_file: str | None) -> None:
    now = datetime.now(timezone.utc)
    line = f"[{now.strftime('%Y-%m-%dT%H:%M:%SZ')} | {now.astimezone(IST).strftime('%Y-%m-%d %H:%M IST')}] {msg}"
    print(line, flush=True)
    if log_file:
        path = Path(log_file)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Dispatch GitHub Actions scan workflow when due.")
    parser.add_argument("--repo", default="sup-gaurav/analytical-dashboard")
    parser.add_argument("--workflow", default="scan.yml")
    parser.add_argument("--ref", default="main")
    parser.add_argument("--min-age-hours", type=float, default=3.75)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--log-file", default=None)
    args = parser.parse_args(argv)

    token = _get_token()
    if not token:
        _log("error: no GitHub credential token available", args.log_file)
        return 2

    now = datetime.now(timezone.utc)
    if args.force:
        do_run, reason = True, "trigger: --force requested"
    else:
        code, body = _api("GET", f"/repos/{args.repo}/actions/workflows/{args.workflow}/runs?per_page=15", token)
        if code != 200:
            _log(f"error: runs lookup failed HTTP {code}: {body.get('message', '')}", args.log_file)
            return 1
        do_run, reason = should_trigger(body.get("workflow_runs") or [], now, min_age_hours=args.min_age_hours)

    if not do_run:
        _log(reason, args.log_file)
        return 0
    if args.dry_run:
        _log(f"dry-run ({reason})", args.log_file)
        return 0

    dcode, dbody = _api(
        "POST",
        f"/repos/{args.repo}/actions/workflows/{args.workflow}/dispatches",
        token,
        {"ref": args.ref},
    )
    if dcode == 204:
        _log(f"ok: dispatched {args.workflow}@{args.ref} ({reason})", args.log_file)
        return 0

    _log(f"error: dispatch failed HTTP {dcode}: {dbody.get('message', '')}", args.log_file)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
