import unittest
from resilience import parse_advisories, latest, point
class ResilienceTests(unittest.TestCase):
    def test_advisories(self):
        html="""<h3>Ontario</h3><table><tr><th>First Nation</th><th>Community</th><th>System name</th><th>Type</th><th>Date set</th><th>Date revoked</th><th>Population</th><th>Funding</th></tr>
        <tr><td>A</td><td>B</td><td>System</td><td>DNC</td><td>2026/01/01</td><td>None</td><td>Unknown</td><td>Yes</td></tr>
        <tr><td>A</td><td>B</td><td>Other</td><td>BWA</td><td>2026/01/01</td><td>2026/02/01</td><td>Unknown</td><td>Yes</td></tr></table>"""
        result=parse_advisories(html)
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]["kind"],"DNC")
        self.assertEqual(result[0]["region"],"Ontario")
    def test_schema_change(self):
        with self.assertRaises(ValueError): parse_advisories("<html>unavailable</html>")
    def test_latest(self):
        self.assertEqual(latest([{"id":"a","time":"2026-01-01"},{"id":"a","time":"2026-01-02"}])[0]["time"],"2026-01-02")
    def test_point(self):
        self.assertEqual(point({"type":"Point","coordinates":[-80,45]}),[-80,45])
        self.assertIsNone(point({"type":"Point","coordinates":[999,45]}))
if __name__=="__main__": unittest.main()
