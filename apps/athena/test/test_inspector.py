"""Exercise the opening page on a real Athena process with isolated service state."""
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from urllib.request import urlopen
from playwright.sync_api import sync_playwright, expect


class AthenaMap(unittest.TestCase):
    def test_map_on_desktop_and_phone(self):
        with tempfile.TemporaryDirectory() as data, socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
            sock.close()
            base = f"http://127.0.0.1:{port}"
            env = dict(os.environ, PORT=str(port), ATHENA_DATA=data, ATLAS_URL="off",
                       MNEMO_URL="http://127.0.0.1:1", HERMES_URL="http://127.0.0.1:1",
                       HESTIA_URL="http://127.0.0.1:1")
            proc = subprocess.Popen(["node", "server.mjs"], env=env, cwd=Path(__file__).resolve().parents[1])
            try:
                for _ in range(100):
                    try:
                        urlopen(base + "/api/health", timeout=1).close()
                        break
                    except OSError:
                        time.sleep(.05)
                with sync_playwright() as driver:
                    edge = Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
                    browser = driver.chromium.launch(executable_path=os.getenv("CHROME_BIN") or
                                                      (str(edge) if edge.exists() else shutil.which("chromium")))
                    for width in (960, 375):
                        page = browser.new_page(viewport={"width": width, "height": 700})
                        page.set_default_timeout(5000)
                        page.goto(base + "/inspector")
                        expect(page.get_by_text("Decisions and evidence", exact=True)).to_be_visible()
                        page.get_by_text("Workflow trees", exact=True).press("Enter")
                        expect(page.get_by_text("gtd", exact=True)).to_be_visible()
                        page.get_by_role("button", name="Hestia to Athena · Collect waiting work", exact=True).press("Enter")
                        page.get_by_role("link", name="GET /api/waiting/work → Collect waiting work", exact=True).press("Enter")
                        expect(page.get_by_role("heading", name="Collect waiting work", exact=True)).to_be_visible()
                        expect(page.get_by_role("heading", name="Acknowledge a legacy waiting decision", exact=True)).to_have_count(0)
                        page.get_by_label("Relationship map").get_by_role("button", name="Mnemo", exact=True).click()
                        expect(page.get_by_role("heading", name="Read canonical notes", exact=True)).to_be_visible()
                        self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                        page.get_by_role("link", name="GTD dashboard", exact=True).click()
                        expect(page.get_by_role("button", name="Refresh")).to_be_visible()
                        page.close()
                    browser.close()
            finally:
                proc.terminate()
                proc.wait(timeout=10)


if __name__ == "__main__":
    unittest.main()
