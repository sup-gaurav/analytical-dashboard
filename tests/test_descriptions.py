"""Full descriptions are kept for open, shortlisted jobs only."""
import json
import tempfile
import unittest
from pathlib import Path

from scanner.descriptions import save_descriptions


def job(i, **extra):
    return {"id": i, "alt_ids": [], "excluded": None, "closed": False, **extra}


class Descriptions(unittest.TestCase):
    def test_kept_carried_over_and_dropped(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "descriptions.json"
            read = lambda: json.loads(path.read_text(encoding="utf-8"))["jobs"]  # noqa: E731
            self.assertEqual(save_descriptions(path, [job("a"), job("b"), job("c", excluded="x"), job("d", closed=True)], {"a": "A" * 20000, "c": "C", "d": "D"}), 1)
            self.assertEqual(len(read()["a"]), 12000)
            save_descriptions(path, [job("a"), job("b")], {"b": "new"})          # a later scan does not lose the earlier text
            self.assertEqual(set(read()), {"a", "b"})
            save_descriptions(path, [job("z", alt_ids=["a"])], {})               # two entries joined into one keep the text
            self.assertEqual(set(read()), {"z"})
            save_descriptions(path, [job("z", closed=True)], {})
            self.assertEqual(read(), {})


if __name__ == "__main__":
    unittest.main()
