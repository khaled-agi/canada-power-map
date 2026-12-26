import datetime as dt, unittest
import alerts as A
from feedkit import record

NOW = dt.datetime(2026, 12, 26, 12, tzinfo=dt.timezone.utc)
def failing(n, minutes=60, key="weather"):
    h = record(key, None, NOW - dt.timedelta(minutes=minutes * n), rows=822)
    for i in range(n - 1, -1, -1): h = record(key, h, NOW - dt.timedelta(minutes=minutes * i), error={"kind": "timeout", "message": "timed out"})
    return h
def layers(**h): return {"updated": "2026-12-26T11:50:00Z", "layers": {k: {"health": v} for k, v in h.items()}}
FRESH = {"updated": "2026-12-26T11:50:00Z", "sources": []}
class AlertTests(unittest.TestCase):
    def test_only_lasting_failures(self):
        self.assertEqual(A.find(FRESH, layers(weather=failing(3)), NOW), {})
        self.assertEqual(A.find(FRESH, layers(weather=failing(6, 10)), NOW), {})  # under two hours
        self.assertEqual(A.find(FRESH, layers(weather=failing(4)), NOW)["weather"][0], "failing")
    def test_volume_needs_two_reads(self):
        h = None
        for i in range(8): h = record("water", h, NOW, rows=1700)
        h = record("water", h, NOW, rows=200)
        self.assertEqual(A.find(FRESH, layers(water=h), NOW), {})
        self.assertEqual(A.find(FRESH, layers(water=record("water", h, NOW, rows=210)), NOW)["water"][0], "volume")
    def test_outdated_and_overdue(self):
        h = record("water", None, NOW, rows=1700, observed="2026-12-26T01:00:00Z")
        self.assertEqual(A.find(FRESH, layers(water=h), NOW)["water"][0], "outdated")
        self.assertEqual(A.find(FRESH, layers(water=record("water", None, NOW - dt.timedelta(hours=9), rows=1700, observed="2026-12-26T02:30:00Z")), NOW), {})  # we are late, not the source
        self.assertEqual(A.find({**FRESH, "updated": "2026-12-26T07:00:00Z"}, layers(), NOW)["collector-power"][0], "overdue")
    def test_one_issue_per_source_and_closed_on_recovery(self):
        found = A.find(FRESH, layers(weather=failing(5)), NOW)
        (kind, key, title, body), = A.plan(found, [], NOW)
        self.assertEqual((kind, key), ("open", "weather"))
        issue = {"number": 9, "title": title, "body": body}
        self.assertEqual(A.plan(found, [issue], NOW), [])  # no repeats while nothing changes
        self.assertEqual(A.plan({"weather": ("frozen", "x")}, [issue], NOW)[0][:2], ("update", 9))
        self.assertEqual(A.plan({}, [issue], NOW)[0][:2], ("close", 9))
