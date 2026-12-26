"""Collectors against replies in each utility's format, including broken ones. The shapes follow
what live.py already read successfully; the time zone cases follow the archived records."""
import datetime as dt, json, unittest
from unittest import mock
import live, reconcile
from feedkit import FeedError, SchemaError

NOW = dt.datetime(2026, 12, 26, 16, tzinfo=dt.timezone.utc)
def fc(*features, **more): return {"type": "FeatureCollection", "features": [{"properties": p, "geometry": {"type": "Point", "coordinates": c}} for p, c in features], **more}

class Base(unittest.TestCase):
    def setUp(self):
        p = mock.patch.object(live, "NOW", NOW); p.start(); self.addCleanup(p.stop)
    def collect(self, uid, replies):
        """replies: [(part of the URL, JSON, text or exception)], first match wins."""
        def get(url, *args):
            for part, reply in replies:
                if part in url:
                    reply = reply(url) if callable(reply) and not isinstance(reply, Exception) else reply
                    if isinstance(reply, Exception): raise reply
                    return reply.encode() if isinstance(reply, str) else json.dumps(reply).encode()
            raise FeedError("http_404", "HTTP 404", 404)
        with mock.patch.object(live, "get", get):
            return live.run(uid, live.COLLECTORS[uid])

class OmsLists(Base):
    CASE = "<OMSCASES><OUTTIME>2026-12-26 09:10 AM</OUTTIME><AVGLONG>-80.31</AVGLONG><AVGLAT>43.36</AVGLAT><CURCUST>42</CURCUST><PLANNED>0</PLANNED></OMSCASES>"
    def test_ontario_utilities_on_the_same_software(self):
        for uid in ("grandbridge", "enova", "oakville-hydro"):
            feed, error = self.collect(uid, [("UpdatePushpin", f"<NewDataSet>{self.CASE}</NewDataSet>")])
            self.assertEqual((error, feed.outages[0]["customers"], feed.outages[0]["start"]), (None, 42, "2026-12-26T14:10Z"), uid)
    def test_only_an_empty_list_means_none(self):
        for text in ("<NewDataSet />", "<?xml version='1.0'?><NewDataSet></NewDataSet>"):
            self.assertIsNone(self.collect("enova", [("", text)])[1])
        for text in ("ok", "[]", "<Error>busy</Error>", "null"):
            self.assertEqual(self.collect("enova", [("", text)])[1]["kind"], "schema", text)

class MissingIsNotZero(Base):
    """A reply that isn't an outage list must fail, not read as "no outages"."""
    def test_errors_sent_with_http_200(self):
        broken = {"error": {"code": 400, "message": "Invalid URL"}}
        cases = {"alectra": broken, "epcor": broken, "maritime-electric": broken, "newfoundland-power": broken, "nb-power": broken,
                 "fortisalberta": {"message": "quota"}, "enmax": {"error": "x"}, "bc-hydro": {}, "nl-hydro": {}, "fortisbc": "<html>Sorry</html>"}
        for uid, reply in cases.items():
            feed, error = self.collect(uid, [("", reply)])
            self.assertIsNotNone(error, uid)
            self.assertEqual((error["kind"], feed.outages), ("schema", []), uid)
    def test_truly_empty_lists_are_fine(self):
        for uid, reply in {"alectra": fc(), "enmax": [], "bc-hydro": [], "nl-hydro": []}.items():
            self.assertIsNone(self.collect(uid, [("", reply)])[1], uid)
    def test_long_layers_are_read_to_the_end(self):
        point = lambda i: ({"CURCUST": 1, "OBJECTID": i}, [-79.5 + i / 1000, 43.7])
        def page(url): return fc(point(3)) if "resultOffset=2" in url else fc(point(1), point(2), exceededTransferLimit=True)
        feed, error = self.collect("alectra", [("/1/query", page), ("/2/query", fc())])
        self.assertIsNone(error)
        self.assertEqual(len(feed.outages), 3)
    def test_places_outside_the_province(self):
        good = [({"CURCUST": 1}, [-79.5 + i / 100, 43.7]) for i in range(9)]
        feed, error = self.collect("alectra", [("/1/query", fc(*good, ({"CURCUST": 9}, [0, 0]))), ("/2/query", fc())])
        self.assertEqual((error, len(feed.outages), feed.notes), (None, 9, ["records-dropped"]))
        _, error = self.collect("alectra", [("/1/query", fc(*[({"CURCUST": 9}, [43.7, -79.5])] * 5)), ("/2/query", fc())])
        self.assertEqual(error["kind"], "schema")

class Times(Base):
    def test_fortisalberta_is_utc_but_schedules_are_local(self):
        now = fc(({"CustomersAffected": 1, "OutageStart": "2026-12-26T15:48:00", "EstimatedRestore": "2026-12-26T18:30:00"}, [-113.3, 52.5]))
        plan = fc(({"CustomersAffected": 20, "Schedule": [{"Start": "2026-12-29T10:00:00", "End": "2026-12-29T14:00:00"}]}, [-113.3, 52.5]))
        feed, error = self.collect("fortisalberta", [("planned/markers", plan), ("/markers", now), ("/areas", fc())])
        self.assertIsNone(error)
        self.assertEqual((feed.outages[0]["start"], feed.outages[0]["eta"]), ("2026-12-26T15:48Z", "2026-12-26T18:30Z"))
        self.assertEqual((feed.planned[0]["start"], feed.planned[0]["eta"]), ("2026-12-29T16:00Z", "2026-12-29T20:00Z"))  # Alberta stays at UTC-6
    def test_maritime_electric_estimates_are_island_time(self):
        wall = int(dt.datetime(2026, 12, 26, 13, tzinfo=dt.timezone.utc).timestamp() * 1000)  # 1 pm on the Island
        feed, _ = self.collect("maritime-electric", [("", fc(({"outage_id": 5, "customers_out": 2, "calc_job_est_completion_date": wall, "outage_type": "Unplanned"}, [-63.1, 46.2])))])
        self.assertEqual((feed.outages[0]["eta"], feed.outages[0]["native"], feed.planned), ("2026-12-26T17:00Z", "5", []))
    def test_western_provinces_no_longer_change_their_clocks(self):
        for province, stamp in (("BC", "2027-01-05T17:00Z"), ("AB", "2027-01-05T16:00Z"), ("MB", "2027-01-05T15:00Z"), ("SK", "2027-01-05T16:00Z"),
                                ("ON", "2027-01-05T15:00Z"), ("NS", "2027-01-05T14:00Z"), ("NL", "2027-01-05T13:30Z")):
            self.assertEqual(live.from_iso("2027-01-05T10:00:00", province), stamp, province)
    def test_clock_change_in_the_east(self):
        self.assertEqual(live.from_iso("2026-10-31T12:00:00", "ON"), "2026-10-31T16:00Z")
        self.assertEqual(live.from_iso("2026-11-01T12:00:00", "ON"), "2026-11-01T17:00Z")
        self.assertEqual(live.from_iso("2026-12-26T18:00:00-04:00", "NS"), "2026-12-26T22:00Z")  # a stated offset wins
    def test_impossible_times_are_left_out(self):
        f = live.Feed("alectra")
        f.outage(-79.5, 43.7, 4, "2026-12-26T22:00Z", "2026-12-26T23:00Z")
        f.outage(-79.5, 43.7, 4, "2026-12-26T12:00Z", "2026-12-25T23:00Z")
        self.assertEqual([(r["start"], r["eta"]) for r in f.outages], [("", "2026-12-26T23:00Z"), ("2026-12-26T12:00Z", "")])
        self.assertEqual(f.notes, ["future-start", "estimate-before-start"])

class Counts(Base):
    def test_not_given_zero_and_fewer_than(self):
        f = live.Feed("ns-power")
        for c in (None, "", 0, 4, 5, {"val": 9, "masked": True}, {"val": 9}, "oops", -3): f.outage(-63.5, 44.7, c)
        self.assertEqual([(r["customers"], r["masked"]) for r in f.outages],
                         [(None, False), (None, False), (0, False), (4, True), (5, False), (9, True), (9, False), (None, False), (None, False)])

def enc(lon, lat):
    out = ""
    for v in (round(lat * 1e5), round(lon * 1e5)):
        v = ~(v << 1) if v < 0 else v << 1
        while v >= 0x20: out += chr((0x20 | (v & 0x1F)) + 63); v >>= 5
        out += chr(v + 63)
    return out
def storm(tile, totals={"summaryFileData": {"date_generated": "2026-12-26T15:50:00Z", "totals": [{"total_cust_a": {"val": 40}, "total_outages": 1, "total_cust_s": 790000}]}}):
    state = {"stormcenterDeploymentId": "d", "data": {"cluster_interval_generation_data": "c/{qkh}/x", "planned_outage_data": "p/{qkh}/x", "interval_generation_data": "i"}}
    cfg = {"config": {"map": {"allowedBBox": [43.5, -79.7, 43.9, -79.1], "minZoom": 6}, "layers": [{"type": "CLUSTER_LAYER_V2", "id": "a", "layerName": "Unplanned Outages"}, {"type": "CLUSTER_LAYER_V2", "id": "b", "layerName": "Planned Outages"}]}}
    return [("currentState", state), ("configuration", cfg), ("summary-1", totals), ("kubra.io/c", tile), ("kubra.io/p", FeedError("http_404", "", 404))]
one = {"file_data": [{"geom": {"p": [enc(-79.4, 43.7)]}, "desc": {"cust_a": {"val": 40}, "etr": "2026-12-26T18:00:00-05:00", "cause": {"EN-US": "Weather"}}}]}

class StormCentres(Base):
    def test_read_and_checked_against_published_totals(self):
        feed, error = self.collect("toronto-hydro", storm(one))
        self.assertIsNone(error)
        self.assertEqual([(r["customers"], r["eta"], r["cause"]) for r in feed.outages], [(40, "2026-12-26T23:00Z", "weather")])
        self.assertEqual((feed.published["customers"], feed.times, feed.complete), (40, ["2026-12-26T15:50Z"], True))
    def test_no_tiles_is_empty_only_if_the_totals_agree(self):
        none = FeedError("http_404", "", 404)
        feed, error = self.collect("toronto-hydro", storm(none))
        self.assertEqual(error["kind"], "incomplete")
        quiet = {"summaryFileData": {"totals": [{"total_cust_a": {"val": 0}, "total_outages": 0}]}}
        feed, error = self.collect("toronto-hydro", storm(none, quiet))
        self.assertEqual((error, feed.outages, feed.notes), (None, [], []))
        feed, error = self.collect("toronto-hydro", storm(none, FeedError("http_404", "", 404)))
        self.assertEqual((error, feed.notes), (None, ["no-cross-check"]))
    def test_tile_failures_fail_the_feed(self):
        with mock.patch.object(live, "quadkeys", lambda box, zoom: [str(i) for i in range(8)]):
            _, error = self.collect("toronto-hydro", storm(FeedError("http_503", "", 503)))
        self.assertEqual(error["kind"], "incomplete")
    def test_far_fewer_than_published_is_marked_incomplete(self):
        many = {"totals": [{"total_cust_a": {"val": 5000}, "total_outages": 30}]}
        feed, error = self.collect("toronto-hydro", storm(one, many))
        self.assertEqual((error, feed.complete, feed.notes), (None, False, ["below-published-total"]))

class Publishing(Base):
    def shot(self, state, minutes, *feeds):
        now = NOW + dt.timedelta(minutes=minutes)
        with mock.patch.object(live, "NOW", now): return live.build(list(feeds), state, now)
    def feed(self, *outages, uid="alectra", planned=()):
        f = live.Feed(uid)
        for o in outages: f.outage(*o)
        for p in planned: f.plan(*p)
        return f, None
    def test_failure_keeps_last_known_records_and_times(self):
        row, plan = (-79.5, 43.7, 40, "2026-12-26T12:00Z", "2026-12-26T18:00Z"), (-79.6, 43.7, 9, "2026-12-27T12:00Z", "2026-12-27T18:00Z")
        first, state = self.shot({}, 0, self.feed(row, planned=[plan]))
        self.assertEqual((first["totals"]["active"]["customers"], first["sources"][0]["ok"]), (40, True))
        second, state = self.shot(json.loads(json.dumps(state)), 15, (live.Feed("alectra"), {"kind": "timeout", "message": "timed out"}))
        s = second["sources"][0]
        self.assertEqual((s["ok"], s["outages"], s["health"]["retrieved"], s["health"]["attempted"]), (False, 0, "2026-12-26T16:00:00Z", "2026-12-26T16:15:00Z"))
        self.assertEqual((second["outages"][0][10]["state"], second["outages"][0][10]["why"], second["outages"][0][2]), ("unconfirmed", "source", 40))
        self.assertEqual((second["totals"]["active"]["outages"], second["totals"]["unconfirmed"]["customers"]), (0, 40))
        self.assertEqual(second["planned"][0][9]["why"], "source")
        third, _ = self.shot(state, 30, self.feed(row, planned=[plan]))
        self.assertEqual(third["outages"][0][10]["id"], first["outages"][0][10]["id"])
        self.assertEqual((third["planned"][0][9], third["totals"]["active"]["customers"]), (first["planned"][0][9], 40))
    def test_trend_marks_which_utilities_it_covers(self):
        row = (-79.5, 43.7, 40, "2026-12-26T12:00Z")
        a, state = self.shot({}, 0, self.feed(row))
        b, state = self.shot(state, 15, self.feed(row))
        c, state = self.shot(state, 60, (live.Feed("alectra"), {"kind": "timeout", "message": ""}))
        self.assertEqual((len(a["trend"]), len(b["trend"]), len(c["trend"])), (1, 1, 2))
        self.assertEqual(b["covers"], a["trend"][0]["of"])
        self.assertNotEqual(c["covers"], a["covers"])  # so 0 customers here is never shown as an improvement
    def test_rows_say_what_a_count_means(self):
        out, _ = self.shot({}, 0, self.feed((-63.5, 44.7, 4, "", "2026-12-26T10:00Z"), (-63.6, 44.7, None), uid="ns-power"))
        more = [r[10] for r in out["outages"]]
        self.assertEqual(sorted((m.get("atMost", 0), m.get("unknown", 0), m.get("late", 0)) for m in more), [(0, 1, 0), (1, 0, 1)])
