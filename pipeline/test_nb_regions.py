import unittest
from unittest import mock
import live, nb_regions as N
from feedkit import SchemaError
from test_live import Base

def html(busy=None, stamp="2026\u201112\u201126 11:50 AM", drop=None, total=None):
    busy = busy or {}
    rows = "".join(f"<tr><td>{n}{''.join(map(str, busy.get(n, (0, 0))))}</td><td><h3>{n}</h3><b>Outages</b> <span>{busy.get(n, (0, 0))[0]}</span> <b>Customers Affected</b> <span>{busy.get(n, (0, 0))[1]:,}</span></td></tr>" for n in N.REGIONS if n != drop)
    a, b = total or (sum(v[0] for v in busy.values()), sum(v[1] for v in busy.values()))
    return f"<html><script>var Summary=1</script><table>{rows}</table><div>Summary</div><div>Outages</div>{a}<div>Customers Affected</div>{b:,}<p>Outage Data Last Updated at: {stamp}<br>(Refreshed at 10 minute intervals)</p></html>"
class NbTests(Base):
    def test_regions_are_totals_not_single_outages(self):
        feed, error = self.collect("nb-power", [("nbpower.com", html({"Carleton": (6, 1233), "Kent": (1, 2)}))])
        self.assertIsNone(error)
        self.assertEqual([(r["place"], r["customers"], r["count"]) for r in feed.outages], [("Carleton region", 1233, 6), ("Kent region", 2, 1)])
        self.assertEqual(feed.times, ["2026-12-26T15:50Z"])  # Atlantic time
        out, _ = live.build([(feed, None)], {}, live.NOW)
        self.assertEqual((out["totals"]["active"]["outages"], out["totals"]["active"]["customers"]), (7, 1235))
        self.assertEqual(out["outages"][0][10]["n"] + out["outages"][1][10]["n"], 7)
    def test_all_clear_is_read_as_such(self):
        feed, error = self.collect("nb-power", [("nbpower.com", html())])
        self.assertEqual((error, feed.outages), (None, []))
    def test_a_changed_page_fails(self):
        for bad in ("<html>Sorry</html>", html(drop="Kent"), html({"Kent": (1, 2)}, total=(2, 9)), html().replace("Last Updated at", "as of")):
            with self.assertRaises(SchemaError): N.parse(bad)
    def test_same_totals_with_a_moving_clock_are_not_frozen(self):
        state, page = {}, {"Carleton": (6, 233)}
        import datetime as dt
        for h in range(0, 60, 6):
            now = live.NOW + dt.timedelta(hours=h); local = now - dt.timedelta(hours=4)
            with mock.patch.object(live, "NOW", now):
                feed, _ = self.collect("nb-power", [("nbpower.com", html(page, local.strftime("%Y-%m-%d %I:%M %p")))])
                out, state = live.build([(feed, None)], state, now)
        self.assertEqual(out["totals"]["active"]["outages"], 6)
