import unittest
from remote_energy import parse
class RemoteEnergyTests(unittest.TestCase):
    def test_capacity_and_location(self):
        features=[]
        for province,lon,lat in [("Yukon",-135,62),("Northwest Territories",-115,65),("Nunavut",-80,68)]:
            for i in range(10):
                features.append({"properties":{"COMMUNITYN":province+str(i),"PROVINCE_T":province,"MAINPOWERS":"Diesel","TOTALFFGEN":250,"TOTALREGEN":0,"NAMEOFSERV":"Utility"},"geometry":{"type":"Point","coordinates":[lon,lat]}})
        rows=parse(features,[],2018)
        self.assertEqual(len(rows),30)
        self.assertEqual(rows[0]["fossilKw"],250)
        self.assertEqual(rows[0]["renewableKw"],0)
        self.assertEqual(rows[0]["year"],2018)
    def test_reject_empty(self):
        with self.assertRaises(ValueError):parse([],[],2025)
