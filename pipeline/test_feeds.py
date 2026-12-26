import unittest, xml.etree.ElementTree as ET
import feeds as F
A = "{http://www.w3.org/2005/Atom}"
def live(at, rows, restored=()):
    return {"updated": at, "sources": [{"name": "A & B <Power>", "map": "https://x/"}], "restored": [{"id": i} for i in restored],
            "outages": [[-79.4, 43.7, n, "2026-12-26T10:00Z", "2026-12-26T20:00Z", "", "weather", "ON", "Tom & Jerry <Rd>", 0, {"id": i, "state": s}] for i, n, s in rows]}
class FeedTests(unittest.TestCase):
    def test_entries(self):
        one = F.update(live("2026-12-26T12:00:00Z", [("a", 40, "active"), ("b", 1940, "active"), ("c", 500, "unconfirmed")]), {})
        self.assertEqual(set(one), {"b"})
        two = F.update(live("2026-12-26T12:15:00Z", [("a", 150, "active")]), one)  # b's utility just couldn't be read, or b left once
        self.assertEqual((set(two), two["b"].get("over")), ({"a", "b"}, None))
        three = F.update(live("2026-12-26T13:00:00Z", [("a", 150, "active")], ["b"]), two)
        self.assertTrue(three["b"]["over"])
        self.assertEqual(F.update(live("2027-01-05T00:00:00Z", []), three), {})
        root = ET.fromstring(F.atom("ON", three, "2026-12-26T13:00:00Z"))
        titles = [e.findtext(A + "title") for e in root.iter(A + "entry")]
        self.assertEqual(titles, ["No longer listed: about 1,900 customers without power, Tom & Jerry <Rd>, ON", "About 150 customers without power, Tom & Jerry <Rd>, ON"])
        self.assertIn("isn't confirmed", ET.tostring(root, "unicode"))
    def test_uncovered_places_say_so(self):
        self.assertIn("says nothing about conditions", F.atom("NU", {}, "2026-12-26T13:00:00Z"))
        self.assertNotIn("says nothing about conditions", F.atom("ON", {}, "2026-12-26T13:00:00Z"))
