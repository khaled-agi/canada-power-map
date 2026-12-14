import unittest
from datetime import datetime,timezone
from northern_notices import schedule
class NorthernTests(unittest.TestCase):
    def test_overnight(self):
        w=schedule("Wednesday December 16 from 11 pm to Thursday December 17 at 1 am",datetime(2026,12,13,tzinfo=timezone.utc))
        self.assertIsNotNone(w)
        self.assertEqual((w[1]-w[0]).total_seconds(),7200)
    def test_past(self):
        self.assertIsNone(schedule("Wednesday December 16 from 11 pm to Thursday December 17 at 1 am",datetime(2027,1,1,tzinfo=timezone.utc)))
    def test_unknown(self):
        self.assertIsNone(schedule("Tomorrow morning",datetime(2026,12,13,tzinfo=timezone.utc)))
