import unittest
from resilience_extra import parse_calgary_water

class CalgaryWaterTests(unittest.TestCase):
    def test_city_record(self):
        data={"type":"FeatureCollection","features":[{"properties":{"OBJECTID":17,"COMMUNITY_NAME":"Test","HOUSEHOLDS_IMPACTED":0,"BUSINESS_IMPACTED":2,"UPDATED_DATE":1765000000000},"geometry":{"type":"Point","coordinates":[-114.1,51.0]}}]}
        row=parse_calgary_water(data)[0]
        self.assertEqual(row["id"],"calgary:17")
        self.assertEqual(row["impact"],0)
        self.assertEqual(row["businesses"],2)
        self.assertEqual(row["province"],"AB")
    def test_invalid_and_empty(self):
        self.assertEqual(parse_calgary_water({"type":"FeatureCollection","features":[]}),[])
        for data in [{"error":{"code":400}},{"type":"FeatureCollection","exceededTransferLimit":True,"features":[]}]:
            with self.assertRaises(ValueError):parse_calgary_water(data)
