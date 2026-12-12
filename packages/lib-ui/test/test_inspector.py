"""Headless Agora integration, using a temporary vault and device data directory."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from playwright.sync_api import expect, sync_playwright


def open_inspector(page, base):
    page.goto(base)
    if not page.locator("#inspector").count():
        page.get_by_role("link", name="Inspector", exact=True).click()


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

    def test_talos_group_selects_one_forwarded_operation(self):
        app = Path(__file__).resolve().parents[3] / "apps" / "talos"
        with tempfile.TemporaryDirectory() as directory:
            script = """import {createServer} from './server.mjs';
            const s=createServer({hestia:'http://127.0.0.1:1'}); s.listen(0,'127.0.0.1',()=>console.log(s.address().port));"""
            proc = subprocess.Popen(["node","--input-type=module","-e",script], cwd=app,
                                    stdout=subprocess.PIPE,text=True,env={**os.environ,"TALOS_DATA":directory})
            try:
                base = "http://127.0.0.1:" + proc.stdout.readline().strip()
                for width in (960,375):
                    page = self.browser.new_page(viewport={"width":width,"height":700},has_touch=True)
                    try:
                        open_inspector(page, base)
                        self.assertEqual(page.request.get(base+"/api/talos/plans").status,502)
                        page.get_by_role("button",name="Talos to Hestia executor").press("Enter")
                        item = page.get_by_role("link",name="GET /api/talos/plans → Read the plan inventory",exact=True)
                        with page.expect_request("**/api/inspector/exchanges?operation=forward-plans"):
                            if width == 375:
                                item.tap()
                            else:
                                item.press("Enter")
                        expect(page.locator("article")).to_have_count(1)
                        expect(page.locator("article summary").first).to_contain_text("503")
                        expect(page.locator("article")).to_contain_text("Configured Hestia executor")
                    finally:
                        page.close()
            finally:
                proc.terminate()
                proc.wait(timeout=10)
                proc.stdout.close()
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

    def test_map_tree_keyboard_and_phone(self):
        for width in (960, 375):
            with self.subTest(width=width):
                page = self.browser.new_page(viewport={"width": width, "height": 700})
                self.addCleanup(page.close)
                requests = []
                page.on("request", lambda r: requests.append(r.url))
                open_inspector(page, self.base)
                expect(page.locator("#inspector .map-row")).to_have_count(2)
                expect(page.get_by_text("Team", exact=True)).to_be_visible()
                self.assertFalse(any("parent=" in url for url in requests))
                page.get_by_text("Team", exact=True).press("Enter")
                page.get_by_text("Example", exact=True).click()
                expect(page.get_by_text("Email · private@example.org")).to_be_visible()
                page.request.get(self.base + "/api/hierarchy")
                arrow = page.get_by_role("button", name="Chronos to Agora")
                with page.expect_request("**/api/inspector/exchanges?operation=hierarchy"):
                    arrow.click()
                expect(page.get_by_role("heading",name="Read people and groups")).to_be_visible()
                expect(page.get_by_text("· 200 ·", exact=False).first).to_be_visible()
                if width == 960:
                    expect(page.locator("article svg")).to_be_visible()
                else:
                    expect(page.get_by_role("list",name="Operation sequence")).to_be_visible()
                page.get_by_label("Failures only").check()
                expect(page.get_by_text("No recorded failures.")).to_be_visible()
                page.get_by_label("Failures only").uncheck()
                page.get_by_label("Operation direction").select_option("outgoing")
                expect(page.get_by_text("No operations in this direction.")).to_be_visible()
                page.get_by_label("Operation direction").select_option("both")
                page.request.get(self.base + "/api/health")
                page.get_by_role("navigation",name="Map locations").get_by_role("button", name="Atlas", exact=True).press("Enter")
                expect(page.get_by_role("heading",name="Check availability")).to_be_visible()
                page.locator("article details summary").first.click()
                expect(page.locator("article details[open] pre").filter(has_text='app: "agora"')).to_contain_text("ok: true")
                arrow.focus()
                expect(arrow).to_be_focused()
                with page.expect_request("**/api/inspector/exchanges?operation=hierarchy"):
                    page.keyboard.press("Enter")
                expect(page.get_by_role("heading",name="Read people and groups")).to_be_visible()
                expect(page.get_by_role("heading",name="Check availability")).to_have_count(0)
                self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                self.assertTrue(all(u.startswith(self.base) for u in requests))
                page.close()
