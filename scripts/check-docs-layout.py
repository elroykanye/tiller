"""Render the Pages artifact at its repository subpath without external requests."""
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import unquote

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
URL = "https://elroykanye.github.io/tiller/"
output = Path(sys.argv[1])
output.mkdir(parents=True, exist_ok=True)
errors = []


def serve(route):
    address = route.request.url.split("?")[0].split("#")[0]
    if address.startswith(URL):
        target = (site / (unquote(address[len(URL):]) or "index.html")).resolve()
        if target.is_relative_to(site) and target.is_file():
            route.fulfill(path=target)
            return
    errors.append(f"Unexpected or missing resource: {address}")
    route.abort()


with TemporaryDirectory() as temp, sync_playwright() as playwright:
    # Recreate the published site's screenshot paths.
    site = Path(temp).resolve() / "tiller"
    shutil.copytree(ROOT / "site", site)
    (site / "screenshots").mkdir(exist_ok=True)
    for png in (ROOT / "docs/screenshots").glob("*.png"):
        shutil.copy(png, site / "screenshots")

    browser = playwright.chromium.launch()
    for width, height in [(375, 812), (768, 1024), (1440, 960)]:
        page = browser.new_page(viewport={"width": width, "height": height},
                                service_workers="block", reduced_motion="reduce")
        page.route("**/*", serve)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(URL)
        page.locator("h1").wait_for(state="visible", timeout=5000)
        if not page.locator('img[src*="screenshots/"]').count():
            errors.append("Missing product screenshot")
        broken = page.evaluate("""async () => {
          await document.fonts.ready;
          const images = Array.from(document.images);
          await Promise.all(images.map(async image => {
            image.loading = "eager";
            await image.decode().catch(() => {});
          }));
          return images.filter(image => !image.naturalWidth).map(image => image.src);
        }""")
        if broken:
            errors.append(f"{width}px: unreadable images {broken}")
        if page.evaluate("document.documentElement.scrollWidth > innerWidth + 1"):
            errors.append(f"{width}px: horizontal scroll")
        focused = page.locator("a:focus, button:focus, summary:focus")
        page.keyboard.press("Tab")
        if not focused.count() or not focused.first.is_visible():
            errors.append(f"{width}px: first Tab did not reach a visible control")
        page.evaluate("window.scrollTo(0, 0)")
        page.screenshot(path=output / f"pages-{width}.png", full_page=True,
                        animations="disabled")
        page.close()
    browser.close()

if errors:
    sys.exit("\n".join(errors))
