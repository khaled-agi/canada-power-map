import tempfile, unittest
from pathlib import Path
import grid_people as gp

HEADER = '"REF_DATE","GEO","DGUID","Population and dwelling counts (3): Population, 2021 [1]","Symbols","Population and dwelling counts (3): Total private dwellings, 2021 [2]","Symbols","Population and dwelling counts (3): Private dwellings occupied by usual residents, 2021 [3]","Symbols"\n'

# 0 (plant) - 1 - 2 - 3, with 4 hanging off 1. Edge k joins the pair EDGES[k].
NODES = [(-80.0, 44.0), (-79.5, 44.0), (-79.0, 44.0), (-78.5, 44.0), (-79.5, 44.5)]
EDGES = [(0, 1, 40), (2, 1, 40), (2, 3, 40), (1, 4, 55)]


class PopulationTests(unittest.TestCase):
    def read(self, text):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "t.csv"
            path.write_text("\ufeff" + text, encoding="utf-8")
            return gp.load_population(path)

    def test_reads_people_and_homes(self):
        rows = '"2021","Canada","x","300","","150","","120",""\n"2021","K7L","x","100","","60","","50",""\n"2021","X0A","x","200","","90","","70",""\n'
        self.assertEqual(self.read(HEADER + rows), {"K7L": (100, 50), "X0A": (200, 70)})

    def test_rejects_a_table_that_does_not_add_up(self):
        with self.assertRaisesRegex(ValueError, "add up"):
            self.read(HEADER + '"2021","Canada","x","300","","1","","1",""\n"2021","K7L","x","100","","1","","1",""\n')

    def test_rejects_unknown_columns(self):
        with self.assertRaisesRegex(ValueError, "expected one column"):
            self.read('"GEO","Value"\n"Canada","1"\n')

    def test_household_size_by_province(self):
        self.assertEqual(gp.household_sizes({"K7L": (100, 50), "M5V": (200, 70), "X0A": (30, 10), "X1A": (20, 10)}),
                         {"NT": 2.0, "NU": 3.0, "ON": 2.5})


class LineTests(unittest.TestCase):
    def test_people_beyond_a_line_are_counted_once(self):
        feeder = gp.feeders(["ON"] * 5, EDGES, [(0, 1000, 2)])
        self.assertEqual(feeder, [gp.PLANT, 0, 1, 2, 3])
        self.assertEqual(gp.totals(feeder, EDGES, [1, 10, 100, 1000, 10000]), [11111, 11110, 1100, 1000, 10000])

    def test_the_main_source_can_differ_along_a_line(self):
        feeder = gp.feeders(["ON"] * 5, EDGES, [(0, 1000, 0), (3, 1000, 0)])
        self.assertEqual(feeder[1], 0)
        self.assertEqual(feeder[2], 2)
        total = gp.totals(feeder, EDGES, [1] * 5)
        self.assertEqual(total[0] + total[3], 5)

    def test_plants_serve_only_their_own_province(self):
        feeder = gp.feeders(["ON", "ON", "QC", "QC", None], EDGES, [(0, 1000, 0)])
        self.assertEqual(feeder, [gp.PLANT, 0, gp.NONE, gp.NONE, gp.NONE])

    def test_population_is_spread_over_addresses(self):
        cell = 0.5
        spread = {"K7L": [[-159, 88, 3], [-157, 88, 1]], "P0A": [[-160, 120, 5]]}  # P0A: far from any line
        feeder, people, coverage = gp.estimate(
            NODES, ["ON"] * 5, EDGES, [(0, 1000, 0)], {"K7L": (400, 100), "P0A": (100, 40), "N0X": (500, 200)}, spread, cell)
        self.assertEqual(people[0], 400)
        self.assertEqual(sorted(people)[-1], 400)
        self.assertEqual(coverage, {"ON": 0.4})  # P0A is out of reach and N0X has no addresses

    def test_random_grids_never_loop_and_keep_everyone(self):
        import random
        rnd = random.Random(1)
        for _ in range(200):
            n = 30
            edges = [(i, rnd.randrange(i), rnd.uniform(1, 90)) for i in range(1, n)]
            edges += [(rnd.randrange(n), rnd.randrange(n), rnd.uniform(1, 90)) for _ in range(25)]
            sources = [(rnd.randrange(n), rnd.uniform(1, 3000), rnd.uniform(0, 30)) for _ in range(6)]
            feeder = gp.feeders(["ON"] * n, edges, sources)
            total = gp.totals(feeder, edges, [1.0] * n)
            self.assertEqual(sum(t for t, f in zip(total, feeder) if f == gp.PLANT), n)


if __name__ == "__main__":
    unittest.main()
