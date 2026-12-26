import contextlib, io, subprocess, tempfile, unittest
from pathlib import Path
from unittest import mock
import download

class DownloadTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(); self.addCleanup(folder.cleanup)
        self.raw = Path(folder.name)
        for p in (mock.patch.object(download, "RAW", self.raw),
                  mock.patch.object(download.subprocess, "run", side_effect=subprocess.CalledProcessError(22, "curl"))):
            p.start(); self.addCleanup(p.stop)
    def test_failed_refresh_keeps_the_last_copy(self):
        (self.raw / "a.zip").write_text("last month")
        with contextlib.redirect_stdout(io.StringIO()):
            download.get("https://x/a.zip", "a.zip", refresh=True)
        self.assertEqual((self.raw / "a.zip").read_text(), "last month")
    def test_no_copy_is_still_an_error(self):
        with self.assertRaises(subprocess.CalledProcessError):
            download.get("https://x/a.zip", "a.zip", refresh=True)
