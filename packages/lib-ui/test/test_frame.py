"""Run with python -m unittest discover -s packages/lib-ui/test (requires Playwright)."""
import os
from pathlib import Path
import unittest

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PAGE = """<!doctype html><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/frame.css"><body class="admin-frame">
<header class="frame-header"><button id="frame-logo">Talos</button>
<button id="frame-refresh">Refresh</button><button id="frame-settings">Settings</button></header>
<nav id="frame-nav"><button>Overview</button></nav>
<main class="frame-workspace"><button id="action" style="position:absolute;left:300px;top:100px"
 onclick="this.textContent='Activated'">Run</button></main>
<script type="module">import {mountFrame} from '/frame.js';
mountFrame({app:'Talos', refresh:async()=>{}, settings:()=>{}});</script>"""


class FrameTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        driver = sync_playwright().start()
        cls.addClassCleanup(driver.stop)
        cls.browser = driver.chromium.launch(executable_path=os.getenv("CHROME_BIN"))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        context = self.browser.new_context(viewport={"width": 900, "height": 600}, has_touch=True)
        self.addCleanup(context.close)
        self.page = context.new_page()
        self.page.route("**/frame.js", lambda r: r.fulfill(path=ROOT / "frame.js", content_type="text/javascript"))
        self.page.route("**/frame.css", lambda r: r.fulfill(path=ROOT / "frame.css", content_type="text/css"))
        self.page.route("https://frame.test/", lambda r: r.fulfill(body=PAGE, content_type="text/html"))
        self.page.goto("https://frame.test/")
        self.logo = self.page.locator("#frame-logo")
        self.nav = self.page.locator("#frame-nav")

    def expanded(self, value):
        expect(self.logo).to_have_attribute("aria-expanded", str(value).lower())
        self.assertEqual(self.nav.evaluate("nav => nav.inert"), not value)

    def test_persistence_breakpoint_keyboard_and_outside_tap(self):
        self.expanded(True)
        self.logo.press("Enter")
        self.page.reload()
        self.expanded(False)
        self.logo.press("Space")
        self.expanded(True)
        self.page.set_viewport_size({"width": 700, "height": 600})
        self.expanded(False)
        self.logo.press("Enter")
        self.expanded(True)
        self.page.touchscreen.tap(315, 110)
        self.expanded(False)
        expect(self.page.locator("#action")).to_have_text("Run")
        expect(self.logo).to_be_focused()
        self.page.touchscreen.tap(315, 110)
        expect(self.page.locator("#action")).to_have_text("Activated")
        self.logo.press("Enter")
        for _ in range(3):
            self.page.keyboard.press("Tab")
        expect(self.nav.get_by_role("button")).to_be_focused()
        self.page.keyboard.press("Escape")
        self.expanded(False)
        expect(self.logo).to_be_focused()
        self.page.set_viewport_size({"width": 701, "height": 600})
        self.expanded(True)

    def test_edge_travel_and_reduced_motion(self):
        workspace = self.page.locator(".frame-workspace")
        pinned = workspace.bounding_box()
        self.logo.click()
        self.assertEqual(workspace.bounding_box(), pinned)
        self.page.wait_for_function("document.querySelector('nav').getBoundingClientRect().right <= 0")
        # Slow the transition so the pointer reliably overtakes it even on busy CI.
        self.nav.evaluate("n => n.style.transitionDuration = '5s'")
        self.page.mouse.move(3, 110)
        self.page.wait_for_function("""() => {
            const nav = document.querySelector('nav'), rect = nav.getBoundingClientRect();
            return rect.right > 1 && rect.right < 100;
        }""")
        self.page.mouse.move(165, 110)
        self.expanded(True)
        self.nav.evaluate("n => n.style.removeProperty('transition-duration')")
        self.page.emulate_media(reduced_motion="reduce")
        expect(self.nav).to_have_css("transition-duration", "0s")
        self.page.mouse.move(400, 110)
        self.expanded(False)
        self.page.mouse.move(4, 110)
        self.expanded(True)
        self.assertEqual(self.nav.bounding_box()["x"], 0)
        self.assertEqual(workspace.bounding_box(), pinned)
        self.page.mouse.move(400, 110)
        self.page.get_by_role("button", name="Open navigation").press("Enter")
        expect(self.nav.get_by_role("button")).to_be_focused()
        self.page.keyboard.press("Tab")
        self.expanded(False)


if __name__ == "__main__":
    unittest.main()
