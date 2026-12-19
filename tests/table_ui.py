"""Run from the project root with Python, Playwright and Chrome installed."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import sync_playwright


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


SIZES = [(320, 568), (390, 844), (844, 390), (1024, 640), (1536, 730)]


def check_spacing(page, selector):
    for width, height in SIZES:
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(280)  # Finish the layout and hover transitions.
        assert page.locator(selector).is_visible()
        issues = page.evaluate("""selector => {
            const box = document.querySelector(selector).getBoundingClientRect();
            const issues = [];
            for (const card of document.querySelectorAll('.my-cards-row .card')) {
                const r = card.getBoundingClientRect();
                if (r.left < 0 || r.right > innerWidth || r.bottom > innerHeight)
                    issues.push('clipped card');
                if (r.right > box.left && r.left < box.right && r.top < box.bottom && r.bottom > box.top)
                    issues.push('overlap');
            }
            for (const label of document.querySelectorAll('.suit-picker-btn strong'))
                if (label.offsetWidth > label.parentElement.clientWidth) issues.push('suit overflow');
            return issues;
        }""", selector)
        assert not issues, (selector, width, height, issues)


def check_table(page):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("https://**", lambda route: route.abort())
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.locator(".solo").click()
    page.wait_for_function("document.querySelectorAll('#deal-layer .card').length >= 3")
    assert page.evaluate("""() => {
        const deck = document.querySelector('#deal-layer .shoe');
        return [...document.querySelectorAll('#deal-layer .card')].every(c =>
            c.offsetWidth === deck.offsetWidth && c.offsetHeight === deck.offsetHeight);
    }""")
    page.wait_for_selector("#bid-modal .bid-chip")
    check_spacing(page, "#bid-modal")
    page.locator("#bid-range").click()
    page.locator(".bid-chip").last.click()
    page.wait_for_selector("#trump-modal")
    assert not page.locator("#bid-modal").is_visible()
    # Render the widest possible set of choices, then restore the real hand.
    page.evaluate("""() => {
        const original = ui.engine.players[mySeat];
        ui.engine.players[mySeat] = [...'♥♦♣♠'].map(suit => ({suit, rank:'J'}));
        ui.showTrumpModal();
        ui.engine.players[mySeat] = original;
    }""")
    check_spacing(page, "#trump-modal")
    page.keyboard.press("ArrowRight")
    assert page.locator(".suit-picker-btn").nth(1).evaluate("el => el === document.activeElement")
    page.evaluate("ui.showTrumpModal()")
    page.locator(".suit-picker-btn").first.click()
    page.wait_for_selector(".my-cards-row .playable")
    assert page.locator(".my-cards-row .card:visible").count() == 8
    check_spacing(page, "#bottom-action-row")
    for name in ("settings", "stats", "log"):
        page.locator(f"#{name}-icon-btn").click()
        page.locator(f"#{name}-modal .log-modal-close").first.click()
    page.emulate_media(reduced_motion="reduce")
    page.evaluate("ui.playTrumpRevealAnimation('♦')")
    assert "Diamonds" in page.locator("#dramatic-reveal").inner_text()
    page.wait_for_function("!ui.animatingReveal")
    assert not errors, errors


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel="chrome")
        try:
            check_table(browser.new_page(service_workers="block"))
            print("Table UI passed at all five viewport sizes.")
        finally:
            browser.close()
            server.shutdown()
