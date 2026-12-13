"""Headless Agora integration, using a temporary vault and device data directory."""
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

    def test_directory_filter_and_failed_refresh(self):
        page = self.browser.new_page(viewport={"width": 320, "height": 700})
        self.addCleanup(page.close)
        with page.expect_response("**/api/directory") as response:
            page.goto(self.base + "/?view=app")
        self.assertNotIn("private@example.org", response.value.text())
        expect(page.locator("#people strong")).to_have_text("Example")
        page.locator("#people button").click()
        expect(page.locator("#title")).to_have_text("Team")
        page.locator("#search").fill("missing")
        expect(page.locator("#people")).to_contain_text("No names match")
        page.locator("#search").fill("exa")
        expect(page.locator("#people strong")).to_have_text("Example")
        self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), 320)
        page.route("**/api/directory", lambda route: route.fulfill(status=403))
        page.locator("#refresh").click()
        expect(page.locator("#directory")).to_be_hidden()
        expect(page.locator("#status")).to_contain_text("on its host")
        expect(page.locator("#people")).to_be_empty()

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
                        page.goto(base + "/inspector")
                        self.assertEqual(page.request.get(base+"/api/talos/plans").status,502)
                        expect(page.get_by_text("Repositories", exact=True)).to_be_visible()
                        page.get_by_role("button",name="Talos to Hestia executor · Read the plan inventory",exact=True).press("Enter")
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
    def test_map_tree_keyboard_and_phone(self):
        for width in (960, 375):
            with self.subTest(width=width):
                page = self.browser.new_page(viewport={"width": width, "height": 700})
                self.addCleanup(page.close)
                requests = []
                page.on("request", lambda r: requests.append(r.url))
                page.goto(self.base + "/inspector")
                locations = page.get_by_role("navigation", name="Map locations")
                expect(locations.get_by_role("button")).to_have_count(4)
                expect(locations.get_by_role("button", name="Local operator", exact=True)).to_be_visible()
                expect(page.get_by_text("Team", exact=True)).to_be_visible()
                self.assertFalse(any("parent=" in url for url in requests))
                page.get_by_text("Team", exact=True).press("Enter")
                page.get_by_text("Example", exact=True).click()
                expect(page.get_by_text("Email · private@example.org")).to_be_visible()
                page.request.get(self.base + "/api/hierarchy")
                arrow = page.get_by_role("button", name="Chronos to Agora · Read people and groups", exact=True)
                with page.expect_request("**/api/inspector/exchanges?operation=hierarchy"):
                    arrow.click()
                expect(page.get_by_role("heading", name="Read people and groups")).to_be_visible()
                expect(page.get_by_text("· 200 ·", exact=False).first).to_be_visible()
                expect(page.locator("article svg" if width > 672 else ".operation-sequence")).to_be_visible()
                page.get_by_label("Failures only").check()
                expect(page.get_by_text("No recorded failures.")).to_be_visible()
                page.get_by_label("Failures only").uncheck()
                page.get_by_label("Operation direction").select_option("outgoing")
                expect(page.get_by_text("No operations in this direction.")).to_be_visible()
                page.get_by_label("Operation direction").select_option("both")
                page.request.get(self.base + "/api/health")
                locations.get_by_role("button", name="Atlas", exact=True).press("Enter")
                expect(page.get_by_role("heading", name="Check availability")).to_be_visible()
                page.locator("article details summary").first.click()
                expect(page.locator("article details[open] pre").filter(has_text='app: "agora"')).to_contain_text("ok: true")
                arrow.locator("xpath=../preceding-sibling::button").focus()
                page.keyboard.press("Tab")
                expect(arrow).to_be_focused()
                with page.expect_request("**/api/inspector/exchanges?operation=hierarchy"):
                    page.keyboard.press("Enter")
                expect(page.get_by_role("heading", name="Read people and groups")).to_be_visible()
                expect(page.get_by_role("heading", name="Check availability")).to_have_count(0)
                self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                self.assertTrue(all(u.startswith(self.base) for u in requests))
                page.close()
