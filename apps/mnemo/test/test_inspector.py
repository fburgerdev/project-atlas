"""Headless Mnemo integration, using a temporary vault and device data directory."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from playwright.sync_api import expect, sync_playwright


class InspectorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name)
        people = root / "Core" / "People"
        people.mkdir(parents=True)
        (people / "People Index.md").write_text("## Team\n- [[Example]]")
        (people / "Example.md").write_text("Mail: private@example.org")
        app = Path(__file__).resolve().parents[1]
        script = """import {createServer} from './server.mjs';
        const s=createServer(); s.listen(0,'127.0.0.1',()=>console.log(s.address().port));"""
        proc = subprocess.Popen(["node", "--input-type=module", "-e", script], cwd=app,
                                stdout=subprocess.PIPE, text=True,
                                env={**os.environ, "MNEMO_VAULT": str(root), "MNEMO_DATA": str(root / "state")})
        def cleanup():
            proc.terminate()
            proc.wait(timeout=10)
            proc.stdout.close()
        cls.addClassCleanup(cleanup)
        cls.base = "http://127.0.0.1:" + proc.stdout.readline().strip()
        driver = sync_playwright().start()
        cls.addClassCleanup(driver.stop)
        cls.browser = driver.chromium.launch(executable_path=os.getenv("CHROME_BIN"))
        cls.addClassCleanup(cls.browser.close)

    def test_map_tree_keyboard_and_phone(self):
        for width in (960, 375):
            with self.subTest(width=width):
                page = self.browser.new_page(viewport={"width": width, "height": 700})
                self.addCleanup(page.close)
                requests = []
                page.on("request", lambda r: requests.append(r.url))
                page.goto(self.base + "/inspector")
                locations = page.get_by_role("navigation", name="Map locations")
                expect(locations.get_by_role("button")).to_have_count(5)
                page.get_by_text("Core", exact=True).press("Enter")
                expect(page.get_by_text("People", exact=True)).to_be_visible()
                page.get_by_label("Search vault").fill("private@example.org")
                page.get_by_role("button", name="Search", exact=True).click()
                page.get_by_text("Core/People/Example.md", exact=True).press("Enter")
                expect(page.get_by_text("Mail: private@example.org")).to_be_visible()
                page.request.get(self.base + "/api/note?path=missing")
                locations.get_by_role("button", name="Athena", exact=True).click()
                expect(page.get_by_text("· 404 ·", exact=False).first).to_be_visible()
                locations.get_by_role("button", name="Atlas", exact=True).press("Enter")
                expect(page.get_by_text("Check availability").first).to_be_visible()
                self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                self.assertTrue(all(u.startswith(self.base) for u in requests))
                page.close()
