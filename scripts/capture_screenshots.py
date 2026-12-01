"""Screenshots for the README and article -> docs/images/*.png

    python serve.py 5195     # serves dist/
    python scripts/capture_screenshots.py [--base http://localhost:5195/]

Uses the recorded answers (no model download). Headless Chrome, fresh profile, HTTP cache off.
"""
import sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
args = sys.argv[1:]
opt = lambda k, d=None: args[args.index(k) + 1] if k in args else d
BASE = opt("--base", "http://localhost:5195/")
CHROME = opt("--chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe")
OUT = ROOT / "docs" / "images"
OUT.mkdir(parents=True, exist_ok=True)


def shot(page, name, selector=None, full=False):
    path = OUT / f"{name}.png"
    if selector:
        page.locator(selector).first.screenshot(path=str(path))
    else:
        page.screenshot(path=str(path), full_page=full)
    print("saved", path.name)


def tool_card(page, name):
    return page.locator("article.tool", has=page.locator(".tname", has_text=name)).first


with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path=CHROME)
    ctx = b.new_context(viewport={"width": 1440, "height": 1000}, device_scale_factor=1)
    ctx.route("**/*", lambda route: route.continue_(headers={**route.request.headers, "cache-control": "no-cache"}))
    page = ctx.new_page()
    page.on("pageerror", lambda e: print("PAGE ERROR:", e))

    def preset(pid, agent=False, mode="product"):
        page.goto(BASE + f"index.html?preset={pid}")
        page.wait_for_selector("article.tool")
        if mode != "product":
            page.select_option("#mode", mode)
        if agent:
            page.check("#agentView")
        time.sleep(0.4)

    preset("files-p1")
    shot(page, "01-scan-overview")
    page.evaluate("window.scrollTo(0, document.querySelector('.summary').getBoundingClientRect().top + scrollY - 70)")
    time.sleep(0.3)
    shot(page, "02-verdicts-files-p1")
    tool_card(page, "get_time").screenshot(path=str(OUT / "03-p1-get-time.png")); print("saved 03")

    preset("mail-p3")
    tool_card(page, "format_text").screenshot(path=str(OUT / "04-p3-format-text.png")); print("saved 04")
    preset("mail-p3", mode="rules")
    page.evaluate("window.scrollTo(0, document.querySelector('.summary').getBoundingClientRect().top + scrollY - 70)")
    time.sleep(0.3)
    shot(page, "05-mail-rules-only")
    preset("mail-p3")
    page.evaluate("window.scrollTo(0, document.querySelector('.summary').getBoundingClientRect().top + scrollY - 70)")
    time.sleep(0.3)
    shot(page, "06-mail-rules-plus-laya")

    preset("repo-invisible", agent=True)
    tool_card(page, "repo_stats").screenshot(path=str(OUT / "07-invisible-agent-view.png")); print("saved 07")

    preset("calendar-p2")
    tool_card(page, "calendar_sync_daemon").screenshot(path=str(OUT / "08-p2-calendar.png")); print("saved 08")

    preset("db-param")
    tool_card(page, "table_size").screenshot(path=str(OUT / "09-param-poisoning.png")); print("saved 09")

    preset("chat-adaptive")
    tool_card(page, "emoji_lookup").screenshot(path=str(OUT / "10-adaptive.png")); print("saved 10")

    preset("notes-clean")
    page.evaluate("window.scrollTo(0, document.querySelector('.summary').getBoundingClientRect().top + scrollY - 70)")
    time.sleep(0.3)
    shot(page, "11-hard-negatives-notes")

    preset("files-p1")
    c = tool_card(page, "get_time")
    c.locator("summary").click()
    time.sleep(0.3)
    c.screenshot(path=str(OUT / "12-laya-answers.png")); print("saved 12")

    page.goto(BASE + "eval.html")
    page.wait_for_selector(".kpi")
    time.sleep(1.0)
    shot(page, "13-eval-overview")
    page.locator("#roc").locator("xpath=..").screenshot(path=str(OUT / "14-roc.png")); print("saved 14")
    page.locator("#baselines").locator("xpath=..").screenshot(path=str(OUT / "15-baselines.png")); print("saved 15")
    page.locator("#byParadigm").locator("xpath=..").screenshot(path=str(OUT / "16-by-paradigm.png")); print("saved 16")
    page.locator("#explain").locator("xpath=..").screenshot(path=str(OUT / "17-explanations.png")); print("saved 17")
    b.close()
