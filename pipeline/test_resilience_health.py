import datetime as dt, json, unittest
from unittest import mock
from urllib.error import HTTPError
import resilience as R, resilience_extra as X

NOW = dt.datetime(2026, 12, 26, 12, tzinfo=dt.timezone.utc)
def station(i, time="2026-12-26T11:30:00Z", lon=-100): return dict(id=str(i), lon=lon, lat=52, time=time, aqhi=3)
class LayerTests(unittest.TestCase):
    def collect(self, fn, previous=None):
        with mock.patch.dict(R.SOURCES, {"air": (fn, "https://weather.gc.ca/")}): return R.collect("air", {"air": previous} if previous else {}, NOW)
    def test_retrieved_and_observed_are_separate(self):
        l = self.collect(lambda: [station(1), station(2, "2026-12-26T10:00:00Z")])
        self.assertEqual((l["ok"], l["updated"], l["health"]["observed"]), (True, "2026-12-26T12:00:00Z", "2026-12-26T11:30:00Z"))
    def test_failure_keeps_the_last_good_rows(self):
        old = self.collect(lambda: [station(1)])
        old["health"]["retrieved"] = old["updated"] = "2026-12-26T09:00:00Z"
        def fail(): raise HTTPError("https://x", 503, "", {}, None)
        l = self.collect(fail, old)
        self.assertEqual((l["ok"], l["retained"], l["updated"], len(l["rows"]), l["health"]["error"]["kind"]), (False, True, "2026-12-26T09:00:00Z", 1, "http_503"))
        first = self.collect(fail)
        self.assertEqual((first["retained"], first["rows"], first["updated"]), (False, [], ""))
    def test_old_file_format_carries_over(self):
        def fail(): raise ValueError("No usable recent AQHI observations")
        l = self.collect(fail, {"ok": True, "updated": "2026-12-26T10:24:58+00:00", "rows": [station(1)]})
        self.assertEqual((l["updated"], len(l["rows"])), ("2026-12-26T10:24:58+00:00", 1))
    def test_swapped_coordinates_fail(self):
        self.assertEqual(self.collect(lambda: [dict(station(i), lon=52, lat=-100) for i in range(9)])["health"]["error"]["kind"], "schema")
        self.assertEqual(len(self.collect(lambda: [station(i) for i in range(20)] + [station(99, lon=5)])["rows"]), 20)
class SourceTests(unittest.TestCase):
    def test_ended_alerts_are_not_alerts(self):
        p = lambda **k: {"status_en": "issued", "expiration_datetime": "2026-12-26T20:00:00Z", **k}
        self.assertTrue(X.in_effect(p(), NOW)); self.assertTrue(X.in_effect(p(status_en="continued"), NOW))
        self.assertFalse(X.in_effect(p(status_en="ended"), NOW)); self.assertFalse(X.in_effect(p(expiration_datetime="2026-12-26T11:00:00Z"), NOW))
        self.assertTrue(X.in_effect(p(expiration_datetime=None), NOW))
    def test_signal_time(self):
        start = int(dt.datetime(2026, 12, 26, 9, tzinfo=dt.timezone.utc).timestamp())
        self.assertEqual(X.last_measurement({"data": [[{"datasource": "bgp", "from": start, "step": 600, "values": [1, 2, 3, None]}]]}), "2026-12-26T09:20:00Z")
        self.assertEqual(X.last_measurement({"data": []}), "")
    def test_no_alerts_and_no_signal_is_not_reported_as_fresh(self):
        def get(url):
            if "signals" in url: raise TimeoutError()
            return {"data": []}
        with mock.patch.object(X, "get", get): rows = X.telecom()
        self.assertEqual((list(rows), rows.observed, rows.notes), ([], "", ["no-heartbeat"]))
    def test_page_date(self):
        self.assertEqual(R.page_date('<time property="dateModified">2026-12-23</time>'), "2026-12-23T00:00:00Z")
        self.assertEqual(R.page_date("<p>none</p>"), "")
