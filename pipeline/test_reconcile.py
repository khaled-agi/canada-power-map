import datetime as dt, json, unittest
from pathlib import Path
import reconcile as R
from feedkit import CATALOGUE, parse_time

T0 = dt.datetime(2026, 12, 26, 12, tzinfo=dt.timezone.utc)
at = lambda minutes: T0 + dt.timedelta(minutes=minutes)
z = lambda when: when.strftime("%Y-%m-%dT%H:%MZ")
def out(lon=-79.4, lat=43.7, customers=10, start=None, eta="", native="", **more):
    return {"lon": lon, "lat": lat, "customers": customers, "masked": False, "start": z(at(-60)) if start is None else start, "eta": eta,
            "status": "", "cause": "weather", "province": "ON", "place": "", "native": native, **more}
def feed(*rows, uid="alectra", ok=True, complete=True): return {"id": uid, "ok": ok, "complete": complete, "outages": list(rows)}
def run(*steps):
    """steps: (minutes, feed or [feeds]) → the state after each."""
    state, states = {}, []
    for minutes, feeds in steps:
        state = R.reconcile(state, feeds if isinstance(feeds, list) else [feeds], at(minutes))
        states.append(state)
    return states
only = lambda state: next(iter(state["incidents"].values()))

class IdentityTests(unittest.TestCase):
    def test_same_outage_keeps_its_id_when_it_moves_and_shrinks(self):
        a, b, c = run((0, feed(out(customers=300))), (15, feed(out(lon=-79.42, customers=120))), (30, feed(out(lon=-79.42, customers=120, eta=z(at(90))))))
        self.assertEqual({only(s)["id"] for s in (a, b, c)}, {only(a)["id"]})
        self.assertEqual([n for _, n in only(c)["history"]], [300, 120])
        self.assertEqual(only(c)["first"], "2026-12-26T12:00:00Z")
        self.assertEqual(only(c)["etaSince"], "2026-12-26T12:30:00Z")
    def test_utility_number_wins_over_place(self):
        a, b = run((0, feed(out(native="7"), out(lon=-79.5, native="8"))), (15, feed(out(lon=-79.5, native="7"), out(native="8"))))
        ids = lambda s: {r["native"]: r["id"] for r in s["incidents"].values()}
        self.assertEqual(ids(a), ids(b))
    def test_different_outages_stay_apart(self):
        far = run((0, feed(out())), (15, feed(out(), out(lon=-80.5))))[-1]
        self.assertEqual(len(far["incidents"]), 2)
        later = run((0, feed(out())), (15, feed(out(start=z(at(10))))))[-1]  # same corner, a new start
        self.assertEqual(sorted(r["why"] for r in later["incidents"].values()), ["", "missing"])
        no_start = run((0, feed(out(start=""))), (15, feed(out(lon=-79.42, start=""))))[-1]  # 1.6 km, no start to go by
        self.assertEqual(len(no_start["incidents"]), 2)
    def test_repeats_in_one_feed_are_dropped(self):
        s = run((0, feed(out(), out(), out(native="5"), out(native="5", customers=9))))[-1]
        self.assertEqual((len(s["incidents"]), s["changes"]["alectra"]["repeats"]), (2, 2))
        s = run((0, feed(out(), out(customers=11))))[-1]  # same spot, not identical: could be two
        self.assertEqual(len(s["incidents"]), 2)

class StateTests(unittest.TestCase):
    def test_passed_estimate_is_never_a_restoration(self):
        eta = z(at(30))
        s = run((0, feed(out(eta=eta))), (60, feed(out(eta=eta))), (30 + 25 * 60, feed(out(eta=eta))))
        self.assertEqual([(only(x)["state"], only(x)["why"]) for x in s], [("active", ""), ("active", ""), ("unconfirmed", "expired")])
        self.assertEqual(s[-1]["ended"], [])
    def test_failed_feed_is_never_a_restoration(self):
        s = run((0, feed(out())), *[(15 * i, feed(ok=False)) for i in range(1, 9)])
        self.assertEqual((only(s[-1])["state"], only(s[-1])["why"], only(s[-1])["last"]), ("unconfirmed", "source", "2026-12-26T12:00:00Z"))
        self.assertEqual(R.totals(s[-1])["active"]["outages"], 0)
        gone = run((0, feed(out())), (49 * 60, feed(ok=False)))[-1]
        self.assertEqual((gone["incidents"], gone["ended"][0]["basis"], gone["ended"][0]["state"]), ({}, "lost", "unconfirmed"))
    def test_cut_short_feed_proves_nothing(self):
        s = run((0, feed(out())), (15, feed(complete=False)), (45, feed(complete=False)))[-1]
        self.assertEqual(only(s)["why"], "source")
    def test_gone_needs_two_good_reads(self):
        a, b, c = run((0, feed(out())), (15, feed()), (45, feed()))
        self.assertEqual((only(b)["state"], only(b)["why"]), ("unconfirmed", "missing"))
        self.assertEqual((c["incidents"], c["ended"][0]["state"], c["ended"][0]["basis"]), ({}, "restored", "delisted"))
        quick = run((0, feed(out())), (15, feed()), (16, feed()))[-1]
        self.assertEqual(only(quick)["why"], "missing")  # two reads a minute apart are one look
        broken = run((0, feed(out())), (15, feed()), (45, feed(ok=False)))[-1]
        self.assertEqual(only(broken)["why"], "source")
    def test_back_again_keeps_its_id(self):
        a, _, _, d = run((0, feed(out())), (15, feed()), (45, feed()), (60, feed(out())))
        self.assertEqual((only(d)["id"], only(d)["state"], d["ended"]), (only(a)["id"], "active", []))
    def test_utility_says_restored(self):
        s = run((0, feed(out())), (15, feed(out(restored=True))))[-1]
        self.assertEqual((s["incidents"], s["ended"][0]["basis"]), ({}, "utility"))
    def test_zero_customers(self):
        s = run((0, feed(out(customers=0, eta=z(at(-10))))))[-1]
        self.assertEqual(only(s)["why"], "zero")
        s = run((0, feed(out(customers=None, eta=z(at(-10))))))[-1]
        self.assertEqual(only(s)["state"], "active")  # not given isn't zero
    def test_frozen_feed(self):
        s = run((0, feed(out())), (47 * 60, feed(out())), (49 * 60, feed(out())), (50 * 60, feed(out(customers=4))))
        self.assertEqual([only(x)["why"] for x in s], ["", "", "frozen", ""])

class TotalTests(unittest.TestCase):
    def test_totals_add_up_and_say_what_is_missing(self):
        rows = [out(customers=100), out(lon=-80, customers=19, masked=True), out(lon=-81, customers=None), out(lon=-82, customers=7, eta=z(at(-60 * 30)))]
        t = R.totals(run((0, feed(*rows)))[-1])
        self.assertEqual({k: v for k, v in t["active"].items() if k != "provinces"}, {"outages": 3, "customers": 119, "atMost": 1, "unknown": 1})
        self.assertEqual(t["unconfirmed"]["customers"], 7)
    def test_shared_between_utilities_only_when_everything_agrees(self):
        a, b = feed(out(customers=40), uid="hydro-one"), feed(out(lon=-79.401, customers=40), uid="alectra")
        t = run((0, [a, b]))[-1]
        self.assertEqual((t["shared"], R.totals(t)["active"]["customers"]), (1, 40))
        for change in ({"customers": 41}, {"lon": -79.41}, {"start": z(at(-40))}):
            b = feed(out(**{"lon": -79.401, "customers": 40, **change}), uid="alectra")
            self.assertEqual(run((0, [a, b]))[-1]["shared"], 0, change)

class RealArchiveTests(unittest.TestCase):
    """Records archived by this project's own workflow, December 21 to 26, 2026."""
    @classmethod
    def setUpClass(cls):
        names = {s["label"]["en"]: s["id"] for s in CATALOGUE["sources"] if s["group"] == "power"}
        cls.states, state = [], {}
        for shot in json.loads((Path(__file__).parent / "fixtures" / "snapshots-2026-12-21-to-26.json").read_text()):
            now = parse_time(shot["time"])
            state = R.reconcile(state, R.feeds_from(shot, names, now), now)
            cls.states.append(state)
    def test_december_21_outage(self):
        """One customer, out December 21, estimate passed that day, still listed December 26."""
        seen = [r for s in self.states for r in s["incidents"].values() if r["utility"] == "alectra" and r["start"] == "2026-12-21T14:46Z"]
        self.assertGreaterEqual(len(seen), 19)
        self.assertEqual(len({r["id"] for r in seen}), 1)
        self.assertEqual((seen[0]["state"], seen[-1]["state"], seen[-1]["why"]), ("active", "unconfirmed", "expired"))
    def test_nb_power_frozen(self):
        rows = [r for r in self.states[-1]["incidents"].values() if r["utility"] == "nb-power"]
        self.assertEqual([r["why"] for r in rows], ["frozen", "frozen"])
        self.assertNotIn("NB", R.totals(self.states[-1])["active"]["provinces"])
    def test_provinces_sum_to_canada(self):
        for s in self.states:
            for part in R.totals(s).values():
                for field in ("outages", "customers", "atMost", "unknown"):
                    self.assertEqual(part[field], sum(p[field] for p in part["provinces"].values()))
