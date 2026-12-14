import unittest
from outage_analytics import km, percentile, disruption
class AnalyticsTests(unittest.TestCase):
    def test_insufficient(self):
        self.assertIsNone(km([(5,True)]*10,0,6))
        self.assertIsNone(percentile(2,[1,2]))
    def test_survival(self):
        sample=[(3,True)]*30+[(10,False)]*30
        self.assertEqual(km(sample,0,6)["probability"],.5)
    def test_percentile(self):
        self.assertEqual(percentile(10,[1]*24),100)
        self.assertEqual(percentile(10,[10]*24),50)
    def test_scope(self):
        old=[{"signals":{"electricity":{"value":1,"scope":"A"}}}]*30
        result=disruption(old+[{"signals":{"electricity":{"value":3,"scope":"B"}}}])
        self.assertIsNone(result["components"]["electricity"]["percentile"])
        self.assertIsNone(result["index"])
if __name__=="__main__":unittest.main()
