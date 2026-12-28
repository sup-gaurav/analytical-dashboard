"""The schedule is written in two places; they must match."""
import json
import unittest
from pathlib import Path


class ScheduleTests(unittest.TestCase):
    def test_page_and_workflow_agree(self):
        """The page works out the next scan from config/search.json; GitHub runs the line in scan.yml."""
        root = Path(__file__).resolve().parents[1]
        cron = json.loads((root / "config/search.json").read_text(encoding="utf-8"))["schedule"]["cron_utc"]
        self.assertIn(f'- cron: "{cron}"', (root / ".github/workflows/scan.yml").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
