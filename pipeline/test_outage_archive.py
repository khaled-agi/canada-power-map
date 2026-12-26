import contextlib, datetime as dt, io, json, tempfile, unittest
from pathlib import Path
from unittest import mock
import live, outage_archive as A

class ArchiveTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(); self.addCleanup(folder.cleanup)
        self.root, self.live = Path(folder.name) / "archive", Path(folder.name) / "live"
        self.live.mkdir(); self.now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    def publish(self, state, hours_ago, *outages):
        now = self.now - dt.timedelta(hours=hours_ago)
        with mock.patch.object(live, "NOW", now):
            f = live.Feed("alectra")
            for o in outages: f.outage(*o)
            out, state = live.build([(f, None)], state, now)
        (self.live / "live.json").write_text(json.dumps(out)); (self.live / "state.json").write_text(json.dumps(state))
        return state
    def archive(self):
        with mock.patch("sys.argv", ["x", str(self.root), str(self.live)]), contextlib.redirect_stdout(io.StringIO()) as text: A.main()
        return text.getvalue()
    def test_fresh_snapshot_is_archived_once(self):
        start = (self.now - dt.timedelta(hours=5)).strftime("%Y-%m-%dT%H:%MZ")
        self.publish({}, 0.1, (-79.5, 43.7, 12, start))
        self.archive()
        before = {p: p.read_bytes() for p in self.root.rglob("*.json")}
        self.assertEqual(json.loads((self.root / "index.json").read_text())["series"][0]["customers"], 12)
        self.assertIn("already archived", self.archive())
        self.assertEqual({p: p.read_bytes() for p in self.root.rglob("*.json")}, before)
    def test_old_snapshot_is_refused(self):
        self.publish({}, 5, (-79.5, 43.7, 12))
        with self.assertRaisesRegex(ValueError, "h old"): self.archive()
        self.assertFalse((self.root / "index.json").exists())
    def test_ended_outage_gets_bounds_not_a_restoration_time(self):
        start = (self.now - dt.timedelta(hours=5)).strftime("%Y-%m-%dT%H:%MZ")
        state = self.publish({}, 3, (-79.5, 43.7, 12, start))
        for h in (2, 1, 0): state = self.publish(state, h)
        self.archive()
        c = json.loads((self.root / "tracking.json").read_text())["closed"][0]
        self.assertAlmostEqual(c["lowerHours"], 2, 1); self.assertAlmostEqual(c["upperHours"], 3, 1)
        self.assertEqual((c["basis"], c["peak"]), ("delisted", 12))
