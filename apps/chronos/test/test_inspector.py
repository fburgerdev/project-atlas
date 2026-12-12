import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from playwright.sync_api import expect, sync_playwright


class ChronosInspector(unittest.TestCase):
    def test_map_on_desktop_and_phone(self):
        with tempfile.TemporaryDirectory() as directory, sync_playwright() as driver:
            core = Path(directory)
            (core / "Calendar.md").write_text("# Calendar\n\n| When | What | Project |\n| --- | --- | --- |\n| 12-12-2026 | Meeting | Moon |\n")
            script = """import {createServer} from './server.mjs';
            const s=createServer({core:process.env.CHRONOS_DATA,atlas:'off'});
            s.listen(0,'127.0.0.1',()=>console.log(s.address().port));"""
            with subprocess.Popen(["node","--input-type=module","-e",script],
                                  cwd=Path(__file__).resolve().parents[1], stdout=subprocess.PIPE,
                                  env={**os.environ,"CHRONOS_DATA":directory}, text=True) as server:
                try:
                    base = "http://127.0.0.1:" + server.stdout.readline().strip()
                    browser = driver.chromium.launch(executable_path=os.getenv("CHROME_BIN"))
                    for width in (960,375):
                        page = browser.new_page(viewport={"width":width,"height":700})
                        page.goto(base + "/inspector")
                        diagram = page.get_by_role("region",name="Relationship map")
                        expect(diagram.locator(".map-row")).to_have_count(7)
                        page.get_by_text("Entries",exact=True).press("Enter")
                        expect(page.get_by_text("Meeting",exact=True)).to_be_visible()
                        page.request.post(base+"/api/mutate")
                        diagram.get_by_role("button",name="Hestia",exact=True).click()
                        article = page.locator("article").filter(has_text="File calendar changes")
                        expect(article.get_by_text("· 403 ·",exact=False).first).to_be_visible()
                        expect(diagram.locator(".map-edge")).to_have_count(8)
                        diagram.get_by_role("button",name="Atlas to Chronos").click()
                        expect(page.get_by_role("heading",name="Check availability")).to_be_visible()
                        expect(page.get_by_role("heading",name="Discover sources")).to_have_count(0)
                        self.assertEqual(page.evaluate("document.documentElement.scrollWidth"),width)
                        page.close()
                    browser.close()
                finally:
                    server.terminate()
                    server.wait(timeout=10)

