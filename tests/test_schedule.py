"""The schedule is written in two places; they must match and self-heal."""
import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from scanner import trigger_scan


class ScheduleTests(unittest.TestCase):
    def test_page_and_workflow_agree(self):
        """The page works out the next scan from config/search.json; GitHub runs the line in scan.yml."""
        root = Path(__file__).resolve().parents[1]
        cron = json.loads((root / "config/search.json").read_text(encoding="utf-8"))["schedule"]["cron_utc"]
        self.assertIn(f'- cron: "{cron}"', (root / ".github/workflows/scan.yml").read_text(encoding="utf-8"))

    def test_workflow_has_self_healing_gate_and_retries(self):
        root = Path(__file__).resolve().parents[1]
        wf = (root / ".github/workflows/scan.yml").read_text(encoding="utf-8")
        self.assertIn("actions: read", wf)
        self.assertIn("\n  gate:\n", wf)
        self.assertGreaterEqual(wf.count("- cron:"), 3)
        self.assertIn("needs.gate.outputs.run == 'true'", wf)

    def test_should_trigger_skips_active_run(self):
        now = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)
        runs = [{"id": 1, "run_number": 91, "status": "in_progress", "conclusion": None}]
        ok, reason = trigger_scan.should_trigger(runs, now)
        self.assertFalse(ok)
        self.assertIn("in_progress", reason)

    def test_should_trigger_skips_fresh_real_scan(self):
        now = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)
        created = now - timedelta(hours=2)
        updated = created + timedelta(minutes=80)
        runs = [{
            "id": 1, "run_number": 90, "status": "completed", "conclusion": "success",
            "created_at": created.isoformat().replace("+00:00", "Z"),
            "updated_at": updated.isoformat().replace("+00:00", "Z"),
        }]
        ok, reason = trigger_scan.should_trigger(runs, now, min_age_hours=3.75)
        self.assertFalse(ok)
        self.assertIn("skip", reason)

    def test_should_trigger_ignores_fast_gate_skipped_run(self):
        now = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)
        gate_created = now - timedelta(minutes=30)
        gate_updated = gate_created + timedelta(seconds=20)
        old_created = now - timedelta(hours=4, minutes=10)
        old_updated = old_created + timedelta(minutes=90)
        runs = [
            {
                "id": 2, "run_number": 91, "status": "completed", "conclusion": "success",
                "created_at": gate_created.isoformat().replace("+00:00", "Z"),
                "updated_at": gate_updated.isoformat().replace("+00:00", "Z"),
            },
            {
                "id": 1, "run_number": 90, "status": "completed", "conclusion": "success",
                "created_at": old_created.isoformat().replace("+00:00", "Z"),
                "updated_at": old_updated.isoformat().replace("+00:00", "Z"),
            },
        ]
        ok, reason = trigger_scan.should_trigger(runs, now, min_age_hours=3.75)
        self.assertTrue(ok)
        self.assertIn("#90", reason)

    def test_should_trigger_empty_history(self):
        now = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)
        ok, reason = trigger_scan.should_trigger([], now)
        self.assertTrue(ok)
        self.assertIn("no prior", reason)


if __name__ == "__main__":
    unittest.main()
