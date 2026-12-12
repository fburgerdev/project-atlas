"""Headless Agora integration, using a temporary vault and device data directory."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from playwright.sync_api import expect, sync_playwright


def open_inspector(page, base):
    if page.goto(base + "/inspector").status == 404:
        page.goto(base)


class RelationshipDiagramTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name)
        people = root / "Core" / "People"
        people.mkdir(parents=True)
        (people / "People Index.md").write_text("## Team\n- [[Example]]")
        (people / "Example.md").write_text("Mail: private@example.org")
        app = Path(__file__).resolve().parents[3] / "apps" / "agora"
        script = """import {createServer} from './server.mjs';
        const s=createServer(); s.listen(0,'127.0.0.1',()=>console.log(s.address().port));"""
        proc = subprocess.Popen(["node", "--input-type=module", "-e", script], cwd=app,
                                stdout=subprocess.PIPE, text=True,
                                env={**os.environ, "AGORA_BRAIN": str(root), "AGORA_DATA": str(root / "state")})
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

    def test_literal_labels_opposite_directions_and_traffic_links(self):
        page = self.browser.new_page(viewport={"width":320,"height":700},has_touch=True)
        self.addCleanup(page.close)
        punctuation = 'Read (A/B) & "C" <tag> #40;'
        def catalog(route):
            response = route.fetch()
            data = response.json()
            data["nodes"][1]["title"] = 'Peer [A/B]'
            first = data["operations"][0]
            first["title"] = punctuation
            data["operations"].extend([
                {**first,"id":"second","title":"Read again"},
                {**first,"id":"reverse","from":first["to"],"to":first["from"],"title":"Return result"},
            ])
            route.fulfill(json=data)
        page.route("**/api/inspector/catalog",catalog)
        open_inspector(page,self.base)
        row = page.locator(".map-row").filter(has_text=punctuation)
        expect(row.locator(".incoming .edge-action")).to_have_text(punctuation)
        expect(row.locator(".outgoing .edge-action")).to_have_text("Return result")
        self.assertEqual(row.locator("tag").count(),0)
        row.locator(".incoming").tap()
        menu = page.get_by_role("navigation",name="Individual operations")
        expect(menu.get_by_role("link",name="Recorded traffic")).to_have_count(2)
        with page.expect_request("**/api/inspector/exchanges?operation=second"):
            menu.get_by_role("link",name="Recorded traffic").nth(1).tap()
        expect(page.get_by_role("heading",name="Recorded examples")).to_be_focused()
        page.reload()
        expect(page.get_by_role("heading",name="Read again")).to_be_visible()
        self.assertEqual(page.evaluate("document.documentElement.scrollWidth"),320)
