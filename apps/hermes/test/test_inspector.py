import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from playwright.sync_api import expect, sync_playwright


class HermesInspector(unittest.TestCase):
    def test_map_sources_and_failed_exchange(self):
        app = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as data, sync_playwright() as driver:
            proc = subprocess.Popen(
                ["node", "--input-type=module", "-e",
                 "import {server} from './server.mjs';server.on('listening',()=>console.log(server.address().port))"],
                cwd=app, stdout=subprocess.PIPE, text=True,
                env={**os.environ, "PORT":"0", "HOST":"127.0.0.1", "HERMES_NO_SYNC":"1", "HERMES_DATA":data})
            try:
                proc.stdout.readline()
                base = "http://127.0.0.1:" + proc.stdout.readline().strip()
                browser = driver.chromium.launch(executable_path=os.getenv("CHROME_BIN"))
                for width in (960, 375):
                    page = browser.new_page(viewport={"width":width, "height":740})
                    page.goto(base + "/inspector")
                    page.get_by_text("Outlook", exact=True).press("Enter")
                    expect(page.get_by_text("No records.")).to_be_visible()
                    self.assertEqual(page.request.get(base+"/api/mail/search").status,400)
                    diagram = page.get_by_role("region",name="Relationship map")
                    diagram.get_by_role("button",name="Hestia",exact=True).click()
                    article = page.locator("article").filter(has_text="Search Gmail")
                    expect(article.locator("summary").first).to_contain_text("400")
                    diagram.get_by_role("button", name="Atlas", exact=True).press("Enter")
                    expect(page.get_by_role("heading",name="Discover Gmail account",exact=True)).to_be_visible()
                    expect(article).to_have_count(0)
                    self.assertEqual(page.evaluate("document.documentElement.scrollWidth"),width)
                    page.close()
                browser.close()
            finally:
                proc.terminate()
                proc.wait(timeout=10)
                proc.stdout.close()
