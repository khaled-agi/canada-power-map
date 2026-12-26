import unittest
from unittest import mock
import demand as D
from feedkit import SchemaError

CSV = "\\\\Hourly Demand Report,,,\n\\\\Created at 2026-12-26 07:30:02,,,\n\\\\For 2026,,,\nDate,Hour,Market Demand,Ontario Demand\n2026-12-25,23,18000,15800\n2026-12-25,24,17500,15210\n"
XML = """<Document xmlns="http://www.ieso.ca/schema"><DocBody><DailyData><Day>2026-12-25</Day>
<HourlyData><Hour>1</Hour><FuelTotal><Fuel>NUCLEAR</Fuel><EnergyValue><Output>9000</Output></EnergyValue></FuelTotal></HourlyData>
<HourlyData><Hour>2</Hour><FuelTotal><Fuel>NUCLEAR</Fuel><EnergyValue><Output>9100</Output></EnergyValue></FuelTotal><FuelTotal><Fuel>HYDRO</Fuel><EnergyValue><Output>4000</Output></EnergyValue></FuelTotal></HourlyData>
</DailyData></DocBody></Document>"""
HQ = {"details": [{"date": "2026-12-26T11:45:00", "valeurs": {"demandeTotal": 30100.4}}, {"date": "2026-12-26T12:00:00", "valeurs": {"demandeTotal": 30250.0}}, {"date": "2026-12-26T12:15:00", "valeurs": {}}]}
class DemandTests(unittest.TestCase):
    def test_ontario(self):
        with mock.patch.object(D, "read", lambda url: CSV if "Demand/" in url else XML): r = D.ontario()
        self.assertEqual((r[0]["demand"], r[0]["time"], r.observed), (15210, "2026-12-26T05:00:00Z", "2026-12-26T05:00:00Z"))
        self.assertEqual((r[0]["generation"], r[0]["fuels"], r[0]["generationTime"]), (13100, {"nuclear": 9100, "hydro": 4000}, "2026-12-25T07:00:00Z"))
    def test_quebec_skips_empty_future_entries(self):
        def get(url):
            if "production" in url: raise TimeoutError()
            return HQ
        with mock.patch.object(D, "get", get): r = D.quebec()
        self.assertEqual((r[0]["demand"], r[0]["time"], r.notes), (30250, "2026-12-26T17:00:00Z", ["generation-missing"]))
        self.assertNotIn("generation", r[0])
    def test_changed_formats_fail(self):
        for bad in ("<html>", "Date,Hour,Market Demand\n2026-12-25,1,5\n", "Date,Hour,Market Demand,Ontario Demand\n"):
            with self.assertRaises(SchemaError): D.parse_ieso_demand(bad)
        with self.assertRaises(SchemaError): D.newest_hq({"details": [{"date": "2026-12-26T12:15:00", "valeurs": {}}]}, "demandeTotal")
