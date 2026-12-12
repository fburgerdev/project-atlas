"""Verify the six utility servers with headless Chromium and disposable service data."""
from contextlib import contextmanager
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.request

from playwright.sync_api import expect, sync_playwright


APPS = ("agora", "athena", "chronos", "hermes", "mnemo", "talos")
ROOT = Path(__file__).resolve().parents[2]


@contextmanager
def serve(app, root):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    base = "http://127.0.0.1:" + port
    data = root / app
    data.mkdir()
    offline = "http://127.0.0.1:1"
    env = dict(os.environ, PORT=port, HOST="127.0.0.1", ATLAS_URL=offline,
               ATLAS_CONNECTIONS_DIR=str(root / "connections"), MNEMO_URL=offline,
               HESTIA_URL=offline, HERMES_URL=offline, CHRONOS_URL=offline,
               TALOS_HESTIA_URL=offline, HERMES_NO_SYNC="1", MNEMO_VAULT=str(root),
               **{app.upper() + "_DATA": str(data), app.upper() + "_PORT": port,
                  app.upper() + "_BRAIN": str(root)})
    proc = subprocess.Popen(["node", "server.mjs"], cwd=ROOT / "apps" / app, env=env)
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError(f"{app} exited with {proc.returncode}")
            try:
                with urllib.request.urlopen(base, timeout=1):
                    break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError(f"{app} did not start")
        yield base
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def check_diagrams(page, base):
    catalog = page.request.get(base + "/api/inspector/catalog").json()
    names = {node["id"]: node["title"] for node in catalog["nodes"]}
    op = next(item for item in catalog["operations"] if item.get("sequence"))
    diagram = page.locator(".relationship-map")
    expect(diagram).to_be_visible()
    group = [item for item in catalog["operations"] if (item["from"], item["to"]) == (op["from"], op["to"])]
    arrow = diagram.get_by_role("button", name=f'{names[op["from"]]} to {names[op["to"]]} · {group[0]["title"]}', exact=True)
    arrow.press("Enter")
    if len(group) > 1:
        menu = page.get_by_role("navigation", name="Individual operations")
        item = menu.get_by_role("link", name=f'{op["method"]} {op["route"]} → {op["title"]}', exact=True)
        if page.viewport_size["width"] == 375:
            item.tap()
        else:
            item.press("Enter")
    flow = page.locator("article .operation-sequence")
    expect(flow.locator("li")).to_have_count(len(op["sequence"]))
    if page.viewport_size["width"] == 375:
        expect(flow).to_be_visible()
        labels = flow.locator("li div")
    else:
        svg = page.locator("article svg")
        expect(svg).to_be_visible(timeout=15000)
        labels = svg.locator("text")
    for elements in (diagram.locator(".edge-action"), labels):
        sizes = elements.evaluate_all("""labels => labels.filter(label =>
            label.textContent.trim() && label.getBoundingClientRect().height > 0
        ).map(label => parseFloat(getComputedStyle(label).fontSize) * (label.getScreenCTM?.().a ?? 1))""")
        assert sizes and min(sizes) >= 11, f"smallest diagram text: {min(sizes, default=0):.1f}px"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "page overflows viewport"


def verify(page, base):
    def open_path(path):
        page.goto(base + path, wait_until="domcontentloaded")

    nav = page.get_by_role("navigation", name="View", exact=True)
    inspector = nav.get_by_role("link", name="Inspector", exact=True)
    app = nav.get_by_role("link", name="App", exact=True)
    open_path("/")
    expect(app).to_have_attribute("aria-current", "page")
    expect(page.locator("#inspector")).to_have_count(0)
    inspector.click()
    expect(page).to_have_url(base + "/inspector")
    expect(inspector).to_have_attribute("aria-current", "page")
    check_diagrams(page, base)
    if '#' in page.url:
        page.go_back()
        expect(page).to_have_url(base + '/inspector')
    page.go_back()
    expect(app).to_have_attribute("aria-current", "page")
    page.go_forward()
    expect(inspector).to_have_attribute("aria-current", "page")
    open_path("/")
    expect(page).to_have_url(base + "/inspector")
    open_path("/?source=bookmark#selection")
    expect(app).to_have_attribute("aria-current", "page")
    expect(page).to_have_url(base + "/?source=bookmark#selection")
    open_path("/inspector")
    open_path("/#selection")
    expect(app).to_have_attribute("aria-current", "page")
    open_path("/inspector")
    open_path("/?source=bookmark")
    expect(app).to_have_attribute("aria-current", "page")
    open_path("/inspector")
    app.click()
    expect(page).to_have_url(base + "/?view=app")
    open_path("/")
    expect(app).to_have_attribute("aria-current", "page")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as driver:
        browser = driver.chromium.launch(executable_path=os.getenv("CHROME_BIN"))
        for name in APPS:
            with serve(name, Path(tmp)) as url:
                for width in (1280, 375):
                    page = browser.new_page(viewport={"width": width, "height": 800}, has_touch=width == 375)
                    try:
                        verify(page, url)
                        print(f"{name} {width}px passed", flush=True)
                    finally:
                        page.close()
        browser.close()
