"""Exercise the public drawing tool through its UTF-8 JSON lines interface."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "sketch.py"


class SketchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        curve = [{"frame": 0, "level": 0}, {"frame": 1200, "level": 1}]
        self.drawing = {
            "name": "Door", "brief": "Two short impacts", "base_revision": 0, "duration_frames": 4800,
            "design": {"target": curve, "layers": [{"id": "tail", "role": "Decay", "target": curve}]},
        }

    def call(self, op, args=None):
        line = json.dumps({"id": 7, "op": op, "args": args or {}})
        result = subprocess.run([sys.executable, "-B", str(SCRIPT), "--workspace", self.temp.name],
                                input=line + "\n", capture_output=True, text=True, encoding="utf-8", check=True)
        response = json.loads(result.stdout)
        self.assertEqual(response["id"], 7)
        return response

    def test_save_reopen_confirm_and_reject_overwrite(self):
        self.assertEqual(self.call("project.list")["result"]["projects"], [])
        first = self.call("design.submit", self.drawing)["result"]
        self.assertEqual(first["design"]["stage"], "awaiting_designer")
        self.assertEqual(self.call("project.read", {"name": "Door"})["result"], first)
        self.assertEqual(self.call("design.submit", self.drawing)["error"]["code"], "already_exists")
        edited = {**self.drawing, "base_revision": 1, "confirm": True, "brief": "Dry impact"}
        self.assertEqual(self.call("design.submit", edited)["result"]["design"]["stage"], "confirmed")
        self.assertEqual(self.call("design.submit", edited)["error"]["code"], "revision_conflict")
        self.assertEqual(self.call("project.read", {"name": "Door", "revision": 1})["result"]["brief"],
                         self.drawing["brief"])
        history = self.call("project.history", {"name": "Door"})["result"]["items"]
        self.assertEqual([item["revision"] for item in history], [2, 1])

    def test_invalid_curve_leaves_no_revision(self):
        short = {**self.drawing, "duration_frames": 1100}
        self.assertFalse(self.call("design.submit", short)["ok"])
        self.assertEqual(self.call("project.list")["result"]["projects"], [])
        self.assertEqual(self.call("other.operation")["error"]["code"], "unknown_operation")


if __name__ == "__main__":
    unittest.main()
