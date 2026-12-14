import unittest
from roadwork_quebec import parse
class QuebecRoadworkTests(unittest.TestCase):
    def feature(self, geometry):
        return {"type":"Feature","id":"abc","geometry":geometry,"properties":{"route":"138"}}
    def test_multiline(self):
        g={"type":"MultiLineString","coordinates":[[[-73,46],[-73.1,46.1]],[[-72,47],[-72.1,47.1]]]}
        rows=parse({"type":"FeatureCollection","features":[self.feature(g)]})
        self.assertEqual(rows[0]["geometry"],g)
        self.assertEqual(rows[0]["province"],"QC")
        self.assertEqual(rows[0]["time"],"")
    def test_invalid_coordinates(self):
        with self.assertRaises(ValueError):
            parse({"type":"FeatureCollection","features":[self.feature({"type":"LineString","coordinates":[[46,-73],[47,-72]]})]})
    def test_truncated(self):
        with self.assertRaises(ValueError):
            parse({"type":"FeatureCollection","numberMatched":4,"features":[]})
    def test_empty(self):
        self.assertEqual(parse({"type":"FeatureCollection","features":[]}),[])
