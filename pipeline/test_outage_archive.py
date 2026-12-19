import contextlib, datetime as dt, io, json, tempfile, unittest
from pathlib import Path
from unittest import mock
import outage_archive

def stamp(hours_ago):
    when = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours_ago)
    return when.strftime("%Y-%m-%dT%H:%M:%SZ")

def snapshot(updated):
    return {"updated": updated,
            "sources": [{"name": "Fixture utility", "ok": True}],
            "outages": [[-75.0, 45.0, 12, updated, "", "", "", "ON", "", 0]]}

class ArchiveTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def run_archive(self, live):
        def fake(request, timeout=None):
            if "/live/live.json" in request.full_url:
                return io.StringIO(json.dumps(live))
            raise OSError("no auxiliary feed in tests")
        out = io.StringIO()
        with mock.patch.object(outage_archive, "urlopen", fake), \
             mock.patch("sys.argv", ["outage_archive.py", str(self.root)]), \
             contextlib.redirect_stdout(out):
            outage_archive.main()
        return out.getvalue()

    def files(self):
        return {str(p.relative_to(self.root)): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_fresh_snapshot_is_archived_once(self):
        live = snapshot(stamp(0.1))
        self.run_archive(live)
        before = self.files()
        self.assertEqual(json.loads(before["index.json"])["series"][0]["customers"], 12)
        self.assertNotIn("::warning::", self.run_archive(live))
        self.assertEqual(self.files(), before)

    def test_old_snapshot_already_archived_is_not_an_error(self):
        updated = stamp(5)
        tracking = {"active": {}, "closed": [], "series": [], "updated": updated}
        (self.root / "tracking.json").write_text(json.dumps(tracking))
        before = self.files()
        self.assertIn("::warning::", self.run_archive(snapshot(updated)))
        self.assertEqual(self.files(), before)

    def test_old_snapshot_never_archived_still_fails(self):
        with self.assertRaisesRegex(ValueError, "too old"):
            self.run_archive(snapshot(stamp(5)))
        self.assertEqual(self.files(), {})

if __name__ == "__main__":
    unittest.main()
