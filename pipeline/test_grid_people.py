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
    def count(self, node, chain, people, edges=EDGES):
        return gp.dependents(node, chain, people, edges)

    def test_a_single_line_serves_everyone_beyond_it(self):
        chain = gp.chains(["ON"] * 5, EDGES, [(0, 1000, 2, "ON")])
        self.assertEqual(chain, [[], [0], [1, 0], [2, 1, 0], [3, 0]])
        people = [1, 10, 100, 1000, 10000]
        self.assertEqual([self.count(i, chain, people) for i in range(5)], [11111, 11110, 1100, 1000, 10000])

    def test_power_split_between_lines_depends_on_none_of_them(self):
        # 1 sits midway between equal plants at 0 and 2: neither line brings more than half.
        chain = gp.chains(["ON"] * 5, EDGES, [(0, 1000, 0, "ON"), (2, 1000, 0, "ON")])
        self.assertEqual(chain[1], [])
        self.assertEqual(chain[4], [3])
        self.assertEqual(self.count(1, chain, [1, 10, 100, 1000, 10000]), 10010)

    def test_many_small_shares_do_not_add_up_on_one_plants_line(self):
        # A hub with five equal plants around it, each on its own line.
        edges = [(0, i, 50) for i in range(1, 6)]
        chain = gp.chains(["ON"] * 6, edges, [(i, 1000, 0, "ON") for i in range(1, 6)])
        self.assertEqual(chain[0], [])

    def test_plants_serve_only_their_own_province(self):
        chain = gp.chains(["ON", "ON", "QC", "QC", None], EDGES, [(0, 1000, 0, "ON")])
        self.assertEqual(chain, [[], [0], None, None, None])

    def test_population_is_spread_over_addresses(self):
        spread = {"K7L": [[-159, 88, 3], [-157, 88, 1]], "P0A": [[-160, 120, 5]]}  # P0A: far from any line
        chain, people, coverage = gp.estimate(
            NODES, ["ON"] * 5, EDGES, [(0, 1000, 0, "ON")], {"K7L": (400, 100), "P0A": (100, 40), "N0X": (500, 200)}, spread, 0.5)
        self.assertEqual(sorted(people), [0, 0, 0, 100, 300])
        self.assertEqual(coverage, {"ON": 0.4})  # P0A is out of reach and N0X has no addresses

    def test_random_grids_match_a_direct_count(self):
        import random
        rnd = random.Random(1)
        for _ in range(60):
            n = 25
            edges = [(i, rnd.randrange(i), rnd.uniform(1, 90)) for i in range(1, n)]
            edges += [(rnd.randrange(n), rnd.randrange(n), rnd.uniform(1, 90)) for _ in range(15)]
            sources = [(rnd.randrange(n), rnd.uniform(1, 3000), rnd.uniform(0, 30), "ON") for _ in range(6)]
            for start, chain in enumerate(gp.chains(["ON"] * n, edges, sources)):
                # Bellman-Ford from the start, then each plant's own route back.
                dist, via = [float("inf")] * n, [None] * n
                dist[start] = 0
                for _ in range(n):
                    for k, (a, b, km) in enumerate(edges):
                        for u, v in ((a, b), (b, a)):
                            if dist[u] + km < dist[v] - 1e-9:
                                dist[v], via[v] = dist[u] + km, (u, k)
                through, total = {}, 0
                for node, mw, link, _ in sources:
                    w = mw * gp.decay(dist[node] + link)
                    total += w
                    while node != start:
                        node, k = via[node]
                        through[k] = through.get(k, 0) + w
                self.assertEqual(set(chain), {k for k, w in through.items() if w > total / 2})


if __name__ == "__main__":
    unittest.main()
