import unittest
from historical_disasters import date
class DisasterDateTests(unittest.TestCase):
    def test_early_serial(self):
        self.assertEqual(date("791"),"1902-03-01")
    def test_ambiguous_serial(self):
        self.assertEqual(date("1900"),"1905-03-14")
        self.assertEqual(date("1900",True),"1900")
    def test_1900_leap(self):
        self.assertEqual(date("1"),"1900-01-01")
        self.assertEqual(date("61"),"1900-03-01")
    def test_invalid(self):
        self.assertEqual(date("unknown"),"")
        self.assertEqual(date("0"),"")
    def test_iso(self):
        self.assertEqual(date("2022-12-22"),"2022-12-22")
if __name__=="__main__":unittest.main()
