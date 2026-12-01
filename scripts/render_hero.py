"""Render scripts/hero.html to docs/images/hero.png (1000x420 at 2x, the dev.to cover ratio).

    python scripts/render_hero.py
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path="C:/Program Files/Google/Chrome/Application/chrome.exe")
    page = b.new_page(viewport={"width": 1000, "height": 420}, device_scale_factor=2)
    page.goto((ROOT / "scripts" / "hero.html").as_uri())
    page.screenshot(path=str(ROOT / "docs" / "images" / "hero.png"))
    b.close()
print("saved docs/images/hero.png")
