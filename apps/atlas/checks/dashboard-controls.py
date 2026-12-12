"""Exercise production Atlas dashboard DOM, CSS and handlers with isolated API fixtures."""
import mimetypes
import os
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright, expect

atlas = Path(__file__).resolve().parents[1]
origin = "http://127.0.0.1:4599"
app = {"id": "echo", "name": "Lyra", "path": "apps/lyra", "installs": []}
fresh = {"id": "fresh", "name": "Fresh", "path": "apps/fresh", "installs": []}
handovers = {"device": "laptop", "owners": {"lyra": "laptop"}, "peers": ["pi"],
             "eligible": ["lyra"], "records": {}, "blockers": {},
             "apps": {"lyra": {"prepared": True, "peers": ["hub"], "url": origin + "/owner"}},
             "adoptionPeers": ["hub"], "lyra": {"prepared": True, "owner": "laptop"}}
state = {"registry": {"apps": [app, fresh], "connections": [], "places": []},
         "live": {"selfDevice": "laptop", "devices": [], "handovers": handovers}}
installs = []
moves = []


def respond(route):
    path = urlparse(route.request.url).path
    if not route.request.url.startswith(origin + "/"):
        return route.abort()
    if path == "/api/install":
        installs.append(route.request.post_data_json)
    if path == "/owner":
        return route.fulfill(content_type="text/html", body="<title>Owner</title>")
    if path == "/api/handovers/move":
        moves.append(route.request.post_data_json)
        return route.fulfill(json={"ok": True})
    fixtures = {"/api/state": state, "/api/data": {"apps": []}, "/api/contracts": {},
                "/api/plan": {"installable": True, "kind": "local"}, "/api/install": {"job": "1"},
                "/api/jobs/1": {"lines": ["Installed"], "state": "done"}}
    if path in fixtures:
        return route.fulfill(json=fixtures[path])
    file = atlas / ("lib-ui" if path.startswith("/lib-ui/") else "public") / (Path(path).name or "index.html")
    if file.is_file():
        return route.fulfill(body=file.read_bytes(), content_type="text/javascript" if file.suffix == ".js" else mimetypes.guess_type(file.name)[0])
    route.fulfill(status=404, body="")


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROME_BIN")) if os.getenv("CHROME_BIN") else pw.chromium.launch(channel=os.getenv("BROWSER_CHANNEL", "msedge"))
    context = browser.new_context(viewport={"width": 360, "height": 740}, has_touch=True)
    context.route("**/*", respond)
    page = context.new_page()
    page.goto(origin, wait_until="networkidle")
    card = page.locator("article").filter(has_text="Lyra")
    hand = card.get_by_role("button", name="Hand over", exact=True)
    link = card.get_by_role("link", name="Open", exact=True)
    hand.scroll_into_view_if_needed()
    # Recreate the original stretched link against the real rendered app card.
    original = page.add_style_tag(content=".launcher-card {position:relative} .launch-action::after {content:'';position:absolute;inset:0}")
    box = hand.bounding_box()
    x, y = box["x"] + box["width"]/2, box["y"] + box["height"]/2
    target = "([x,y]) => document.elementFromPoint(x,y).outerHTML"
    assert "launch-action" in page.evaluate(target, [x, y])
    original.evaluate("(style) => style.remove()")
    hit = page.evaluate(target, [x, y])
    assert "data-transfer-app" in hit, hit
    page.touchscreen.tap(x, y)
    expect(page.locator("dialog select")).to_have_value("hub")
    page.keyboard.press("Escape")
    with page.expect_popup() as touched:
        link.tap()
    touched.value.wait_for_url(origin + "/owner")
    touched.value.close()
    link.focus()
    with page.expect_popup() as popup:
        page.keyboard.press("Enter")
    popup.value.wait_for_url(origin + "/owner")
    popup.value.close()
    link.focus()
    page.keyboard.press("Tab")  # Details
    page.keyboard.press("Tab")
    expect(hand).to_be_focused()
    page.keyboard.press("Space")
    expect(page.locator("dialog select")).to_have_value("hub")
    page.keyboard.press("Escape")
    for _ in range(2):
        expect(card.get_by_role("button")).to_have_count(1)
        page.locator("[data-install-app=fresh]").tap()
        expect(page.locator("#plan-line")).to_contain_text("project-atlas")
        page.locator("#dlg-ok").click()
        expect(page.locator("#job-log")).to_contain_text("done")
        page.locator("#dlg-ok").click()
    assert installs == [{"app": "fresh", "device": "laptop"}] * 2
    handovers["owners"]["lyra"] = handovers["lyra"]["owner"] = "hub"
    page.reload(wait_until="networkidle")
    expect(card).to_contain_text("Installed on laptop · Standby")
    expect(card.get_by_role("button")).to_have_count(1)
    with page.expect_response(origin + "/api/handovers/move"):
        card.get_by_role("button", name="Bring here").tap()
    assert moves.pop() == {"app": "lyra", "acquire": "hub"}
    card.get_by_role("link", name="Details").click()
    expect(page.get_by_text("Adopt existing library", exact=False)).to_have_count(0)
    expect(page.get_by_role("button", name="Install on device")).to_have_count(1)
    page.goto(origin)
    state["registry"]["deviceNames"] = {"hub": "Hub", "laptop": "Laptop"}
    state["registry"]["apps"].append({"id": "athena", "path": "apps/athena", "name": "Athena",
                                      "installs": [{"device": "laptop"}]})
    handovers["peers"] = ["pi", "hub"]
    handovers["apps"]["athena"] = {"prepared": True, "peers": ["hub"]}
    handovers["records"]["athena"] = {"id": "saved", "from": "laptop", "to": "hub",
                                       "phase": "checking", "error": "Cannot reach Atlas through trusted SSH on pi"}
    page.reload(wait_until="networkidle")
    with page.expect_response(origin + "/api/handovers/move"):
        page.get_by_role("button", name="Retry to Hub", exact=True).tap()
    assert moves == [{"app": "athena", "target": "hub", "retry": "saved"}]
    for name in ["agora", "chronos", "deadalus", "dio", "hermes", "ktesios", "mnemo", "talos", "hestia"]:
        state["registry"]["apps"].append({"id": name, "name": name.title(), "path": "apps/" + name,
                                          "installs": [{"device": "laptop"}]})
        handovers["owners"][name] = "laptop"
        handovers["apps"][name] = {"prepared": True, "peers": ["hub"]}
        handovers["eligible"].append(name)
    page.reload(wait_until="networkidle")
    for name in handovers["eligible"][1:]:
        tile = page.locator("article").filter(has_text=name.title())
        tile.get_by_role("button", name="Hand over", exact=True).tap()
        expect(page.locator("dialog select option")).to_have_count(1)
        expect(page.locator("dialog select")).to_have_value("hub")
        page.keyboard.press("Escape")
    browser.close()
    print("Dashboard touch, keyboard, owner navigation, two installs and per-app handover destinations passed.")
