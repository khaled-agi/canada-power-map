import datetime as dt, unittest
from cadence import LIVE, RESILIENCE, bad_machine, decide
NOW = dt.datetime(2026, 12, 26, 12, tzinfo=dt.timezone.utc)
def run(n, minutes, status="completed"): return {"id": n, "status": status, "created_at": (NOW - dt.timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")}
class CadenceTests(unittest.TestCase):
    def test_starts_the_next_run(self):
        self.assertEqual(decide(NOW, {LIVE: [run(5, 15, "in_progress")], RESILIENCE: [run(4, 15)]}, 5)[0], [LIVE])
        self.assertEqual(decide(NOW, {LIVE: [run(5, 15, "in_progress")], RESILIENCE: [run(3, 30)]}, 5)[0], [LIVE, RESILIENCE])
        self.assertEqual(decide(NOW, {LIVE: [run(5, 15, "in_progress")], RESILIENCE: [run(3, 50, "in_progress")]}, 5)[0], [LIVE])
    def test_never_two_chains(self):
        self.assertEqual(decide(NOW, {LIVE: [run(6, 2, "queued"), run(5, 15, "in_progress")], RESILIENCE: []}, 5)[0], [])
    def test_no_wait_timer_means_no_loop(self):
        start, why = decide(NOW, {LIVE: [run(5, 2, "in_progress")], RESILIENCE: []}, 5)
        self.assertEqual(start, []); self.assertIn("no wait timer", why)
    def test_one_retry_when_many_time_out(self):
        layer = lambda n, kind="timeout": {"health": {"failures": n, "error": {"kind": kind}}}
        self.assertTrue(bad_machine({"a": layer(1), "b": layer(1), "c": layer(1), "d": {"health": {}}}))
        self.assertFalse(bad_machine({"a": layer(2), "b": layer(2), "c": layer(2)}))  # already retried
        self.assertFalse(bad_machine({"a": layer(1), "b": layer(1), "c": layer(1, "schema")}))
    def test_watchdog(self):
        self.assertEqual(decide(NOW, {LIVE: [run(5, 15)], RESILIENCE: []}, None)[0], [])
        self.assertEqual(decide(NOW, {LIVE: [run(5, 300)], RESILIENCE: []}, None)[0], [LIVE])
