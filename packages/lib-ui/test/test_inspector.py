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

    def test_map_tree_keyboard_and_phone(self):
        for width in (960, 375):
            with self.subTest(width=width):
                page = self.browser.new_page(viewport={"width": width, "height": 700})
                self.addCleanup(page.close)
                requests = []
                page.on("request", lambda r: requests.append(r.url))
                page.goto(self.base)
                expect(page.locator("#inspector svg .node")).to_have_count(3)
                expect(page.get_by_text("Team", exact=True)).to_be_visible()
                self.assertFalse(any("parent=" in url for url in requests))
                page.get_by_text("Team", exact=True).press("Enter")
                page.get_by_text("Example", exact=True).click()
                expect(page.get_by_text("Email · private@example.org")).to_be_visible()
                page.request.get(self.base + "/api/hierarchy")
                arrow = page.locator('path[data-id="edge1"]')
                expect(arrow).to_have_accessible_name("Chronos to Agora")
                point = arrow.evaluate("""path => {
                    const p = path.getPointAtLength(path.getTotalLength() / 2);
                    return new DOMPoint(p.x, p.y).matrixTransform(path.getScreenCTM()).toJSON();
                }""")
                with page.expect_request("**/api/inspector/exchanges?operation=hierarchy"):
                    page.mouse.click(point["x"], point["y"])
                expect(page.get_by_text("Read people and groups")).to_be_visible()
                expect(page.get_by_text("· 200 ·", exact=False).first).to_be_visible()
                page.request.get(self.base + "/api/health")
                page.get_by_role("button", name="Atlas", exact=True).press("Enter")
                expect(page.get_by_text("Check availability")).to_be_visible()
                page.locator("article details summary").first.click()
                expect(page.locator("article details[open] pre").filter(has_text='app: "agora"')).to_contain_text("ok: true")
                page.locator('path[data-id="edge0"]').focus()
                page.keyboard.press("Tab")
                expect(arrow).to_be_focused()
                with page.expect_request("**/api/inspector/exchanges?operation=hierarchy"):
                    page.keyboard.press("Enter")
                expect(page.get_by_text("Read people and groups")).to_be_visible()
                expect(page.get_by_text("Check availability")).to_have_count(0)
                self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                self.assertTrue(all(u.startswith(self.base) for u in requests))
                page.close()
