import datetime as dt, json, unittest
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError, URLError
import feedkit as F

NOW = dt.datetime(2026, 12, 26, 12, tzinfo=dt.timezone.utc)

class FreshnessTests(unittest.TestCase):
    def test_shared_cases(self):  # the same file is checked against web/src/freshness.ts
        data = json.loads(Path(__file__).with_name("freshness_cases.json").read_text())
        for c in data["cases"]:
            self.assertEqual(F.status_of(c["source"], c["health"], F.parse_time(data["now"])), c["status"], c["name"])
    def test_catalogue_is_complete(self):
        for s in F.SOURCES.values():
            for field in ("label", "coverage", "licence"):
                self.assertTrue(s[field]["en"] and s[field]["fr"], (s["id"], field))
            self.assertLess(*s["read"], s["id"])
            self.assertTrue(s["page"].startswith("https://"), s["id"])
            self.assertTrue(set(s["provinces"]) <= set(F.BOXES), s["id"])

class HealthTests(unittest.TestCase):
    def test_failure_keeps_last_good_times(self):
        good = F.record("weather", None, NOW - dt.timedelta(hours=1), rows=822, observed="2026-12-26T10:00:00Z")
        bad = F.record("weather", good, NOW, error={"kind": "timeout", "message": "timed out"})
        self.assertEqual((bad["retrieved"], bad["observed"], bad["rows"]), ("2026-12-26T11:00:00Z", "2026-12-26T10:00:00Z", 822))
        self.assertEqual((bad["attempted"], bad["failures"], bad["failingSince"]), ("2026-12-26T12:00:00Z", 1, "2026-12-26T12:00:00Z"))
        worse = F.record("weather", bad, NOW + dt.timedelta(minutes=30), error={"kind": "timeout", "message": ""})
        self.assertEqual((worse["failures"], worse["failingSince"]), (2, "2026-12-26T12:00:00Z"))
        back = F.record("weather", worse, NOW + dt.timedelta(hours=1), rows=820)
        self.assertEqual(back["failures"], 0)
        self.assertNotIn("error", back)
        self.assertEqual(back["lastFailure"]["kind"], "timeout")
    def test_volume(self):
        h = None
        for _ in range(6): h = F.record("water", h, NOW, rows=1720)
        self.assertNotIn("volume", h)
        self.assertEqual(F.record("water", h, NOW, rows=300)["volume"]["kind"], "drop")
        h = None  # outages rise and fall with the weather: no alarm
        for n in (9, 8, 9, 10, 9, 9): h = F.record("ns-power", h, NOW, rows=n)
        self.assertNotIn("volume", F.record("ns-power", h, NOW, rows=440))
    def test_future_times_are_not_fresh(self):
        self.assertEqual(F.newest(["2026-12-26T18:00:00Z", "2026-12-26T11:00:00Z", "", None, "junk"], NOW), "2026-12-26T11:00:00Z")

class RetryTests(unittest.TestCase):
    def attempt(self, *errors):
        calls = []
        def fn():
            calls.append(1)
            if len(calls) <= len(errors): raise errors[len(calls) - 1]
            return "ok"
        try: return F.with_retries(fn, sleep=lambda s: None), len(calls)
        except Exception as e: return F.describe(e)["kind"], len(calls)
    def test_which_failures_are_retried(self):
        http = lambda code: HTTPError("https://x", code, "", {}, None)
        self.assertEqual(self.attempt(http(503), TimeoutError()), ("ok", 3))
        self.assertEqual(self.attempt(URLError("reset")), ("ok", 2))
        self.assertEqual(self.attempt(http(404)), ("http_404", 1))
        self.assertEqual(self.attempt(ValueError("not JSON")), ("schema", 1))
        self.assertEqual(self.attempt(*[http(502)] * 3), ("http_502", 3))
    def test_curl_reports_status_and_kind(self):
        reply = lambda out, code=0, err=b"": mock.Mock(stdout=out, returncode=code, stderr=err)
        with mock.patch.object(F.subprocess, "run", return_value=reply(b'{"a":1}\n200')):
            self.assertEqual(F.curl("https://x"), b'{"a":1}')
        for out, code, kind in ((b"gone\n404", 0, "http_404"), (b"\n000", 28, "timeout"), (b"\n000", 6, "connection")):
            with mock.patch.object(F.subprocess, "run", return_value=reply(out, code)), self.assertRaises(F.FeedError) as e:
                F.curl("https://x", tries=1)
            self.assertEqual(e.exception.kind, kind)
