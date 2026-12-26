import datetime as dt, unittest
from unittest import mock
import geomet as G
from feedkit import SchemaError

NOW = dt.datetime(2026, 12, 26, 17, tzinfo=dt.timezone.utc)
def caps(name, time="2026-12-26T12:00:00Z/2026-12-30T00:00:00Z/PT1H"):
    return f"""<WMS_Capabilities xmlns="http://www.opengis.net/wms"><Capability><Layer><Title>all</Title><Layer><Name>{name}</Name><Title>Air temperature</Title>
<Dimension name="time" units="ISO8601" default="2026-12-26T17:00:00Z">{time}</Dimension>
<Dimension name="reference_time" units="ISO8601" default="2026-12-26T12:00:00Z">2026-12-25T12:00:00Z/2026-12-26T12:00:00Z/PT6H</Dimension></Layer></Layer></Capability></WMS_Capabilities>"""
class GeometTests(unittest.TestCase):
    def test_parse(self):
        r = G.parse(caps("A"), "A", NOW)
        self.assertEqual((r["start"], r["end"], r["step"], r["run"]), ("2026-12-26T12:00:00Z", "2026-12-30T00:00:00Z", 60, "2026-12-26T12:00:00Z"))
        self.assertIsNone(G.parse(caps("A"), "B", NOW))
        self.assertIsNone(G.parse(caps("A", "2026-12-20T12:00:00Z/2026-12-21T00:00:00Z/PT1H"), "A", NOW))  # a run that is over
    def test_falls_back_and_says_what_is_missing(self):
        def read(url):
            if "GDPS" in url and "RDPS" not in url: return caps(url.split("layer=")[1])
            raise TimeoutError()
        with mock.patch.object(G, "read", read), mock.patch("builtins.print"), mock.patch.object(G.dt, "datetime", wraps=dt.datetime) as clock:
            clock.now.return_value = NOW
            rows = G.forecast_maps()
        self.assertEqual({r["id"]: r["layer"] for r in rows}["temp"], "GDPS.ETA_TT")
        self.assertNotIn("precip", {r["id"] for r in rows})
        self.assertEqual((rows.notes, rows.observed), (["layers-missing"], "2026-12-26T12:00:00Z"))
    def test_nothing_offered_is_a_failure(self):
        with mock.patch.object(G, "read", side_effect=TimeoutError), mock.patch("builtins.print"):
            with self.assertRaises(SchemaError): G.forecast_maps()
