"""Run from the project root with Python, Playwright and Chrome installed."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import sync_playwright


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


SIZES = [(320, 568), (390, 844), (667, 375), (844, 390), (1024, 640), (1536, 730)]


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
    settings = page.locator('.club-nav [aria-label="Settings"]')
    settings.click()
    assert page.locator('#settings-modal [aria-pressed=true]').count() == 4
    page.locator('#s-diff-hard').click()
    assert page.locator('#s-diff-hard').get_attribute('aria-pressed') == 'true'
    page.locator('#s-diff-medium').click()
    page.keyboard.press('Escape')
    assert settings.evaluate('el => document.activeElement === el')
    page.locator("#btn-host-title").click()
    assert page.locator("#join-error").is_visible()
    assert page.locator(".solo").is_enabled()
    page.evaluate("""() => {
        localStorage.setItem('twenty_eight_career_stats', '{"gamesPlayed":9}');
        localStorage.setItem('28_display_name', 'Test player');
    }""")
    page.reload()
    assert page.evaluate("localStorage.getItem('twenty_eight_career_stats') === null")
    assert page.locator('#player-name-input').input_value() == 'Test player'
    assert page.locator('#stats-icon-btn,#stats-modal,[aria-label="Career"]').count() == 0
    # Render a local room without starting a signaling connection.
    page.evaluate("""async () => {
        const {renderLobbyRoster} = await import('/src/net/network.js');
        window.refreshRoster = renderLobbyRoster;
        gameMode = 'multi';
        currentRoom = 'KTP6V';
        playerCustomNames[0] = 'PlayerWithALongName9';
        document.querySelector('#menu-sections').style.display = 'none';
        document.querySelector('#lobby-status').style.display = 'block';
        document.querySelector('#host-controls').style.display = 'flex';
        renderLobbyRoster();
    }""")
    for w,h in SIZES + [(384,758)]:
        page.set_viewport_size({"width": w, "height": h})
        page.wait_for_timeout(140)
        assert page.locator('.room-seat').count() == 4
        assert page.evaluate("""() => [...document.querySelectorAll(
            '.room-seat,#host-controls button,.room-head,#start-screen'
        )].every(el => el.getBoundingClientRect().left >= 0 &&
            el.getBoundingClientRect().right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1)"""), w
    page.evaluate("""() => {
        humanSeats = [0,1,2,3];
        mySeat = 1;
        isHost = false;
        document.querySelector('#host-controls').style.display = 'none';
        refreshRoster();
    }""")
    assert page.locator('.partner-change-btn').is_visible()
    assert page.locator('.room-seat.human').count() == 4
    page.evaluate("mySeat = 99; refreshRoster()")
    assert 'Spectator mode' in page.locator('#lobby-status').inner_text()
    assert not page.locator('.partner-change-btn').count()
    page.reload()
    page.locator(".solo").click()
    page.wait_for_function("document.querySelectorAll('#deal-layer .card').length >= 3")
    assert page.evaluate("""() => {
        const deck = document.querySelector('#deal-layer .shoe');
        return [...document.querySelectorAll('#deal-layer .card')].every(c =>
            c.offsetWidth === deck.offsetWidth && c.offsetHeight === deck.offsetHeight);
    }""")
    page.wait_for_selector("#bid-modal .bid-chip")
    check_spacing(page, "#bid-modal")
    assert not page.locator("#live-auction").is_visible()
    assert page.locator("#modal-bid-history-row .bid-seat-badge").count() == 4
    page.evaluate("""() => {
        const e = ui.engine;
        window.savedBids = {currentTurn:e.currentTurn, playerBids:e.playerBids,
            highestBidder:e.highestBidder, currentBid:e.currentBid};
        document.querySelector('#bid-modal').style.display = 'none';
        Object.assign(e, {currentTurn:2, highestBidder:1, currentBid:19,
            playerBids:[18,19,null,'Pass']});
        ui.renderStaticBoard();
    }""")
    auction = page.locator('#live-auction')
    assert '19' in auction.locator('.leading').inner_text()
    assert '18' in auction.locator('.bid-seat-badge').first.inner_text()
    assert 'Pass' in auction.locator('.passed').inner_text()
    assert 'Partner' in auction.locator('.on-turn').inner_text()
    check_spacing(page, '#live-auction')
    page.evaluate("Object.assign(ui.engine, window.savedBids)")
    # Reproduce a partner winning at 16 and the transition into the next deal.
    page.set_viewport_size({"width": 384, "height": 758})
    page.evaluate("""() => {
        const e = ui.engine;
        window.auctionSnapshot = {phase:e.phase, highestBidder:e.highestBidder, currentBid:e.currentBid};
        document.querySelector('#bid-modal').style.display = 'none';
        Object.assign(e, {phase:'SET_TRUMP', highestBidder:(mySeat+2)%4, currentBid:16});
        ui.handleRemoteBidUI(e.highestBidder, 16, true);
        ui.renderStaticBoard();
    }""")
    assert "Partner won the bid" in page.locator("#auction-result").inner_text()
    assert not auction.is_visible()
    assert not page.locator("#trick-meta-cluster").is_visible()
    assert not page.locator(".floating-seat-bid").count()
    page.evaluate("""() => {
        ui.engine.phase = 'DEALING_2';
        ui.renderAuctionResult();
    }""")
    assert not page.locator("#auction-result").is_visible()
    page.evaluate("""() => {
        Object.assign(ui.engine, window.auctionSnapshot);
        ui.renderStaticBoard();
        ui.showBidModal();
    }""")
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
    page.evaluate("""() => {
        autoPlaySeats[mySeat] = true;
        document.querySelector('#afk-resume-banner').style.display = 'flex';
    }""")
    check_spacing(page, '#afk-resume-banner')
    page.locator('#resume-seat').click()
    assert page.evaluate("!autoPlaySeats[mySeat]")
    assert not page.locator('#afk-resume-banner').is_visible()
    # A change of leader must move all highlights, including the local tag.
    page.evaluate("""() => {
        ui.stopTurnTimer();
        game.leadSuit = '♠';
        game.trickCards = [{player:0,card:{suit:'♠',rank:'7',value:0,power:1}}];
        ui.renderStaticBoard();
        ui.syncTable();
    }""")
    assert page.locator('#my-compass-role[data-trick-leader=home]').count() == 1
    assert 'Leading' in page.locator('#trick-winner-pill').text_content()
    page.evaluate("""() => {
        game.trickCards.push({player:1,card:{suit:'♠',rank:'9',value:2,power:7}});
        ui.renderStaticBoard();
        ui.syncTable();
    }""")
    assert not page.locator('#my-compass-role[data-trick-leader]').count()
    assert page.locator('#player-right .player-badge[data-trick-leader=away]').count() == 1
    assert page.locator('.trick-card[data-trick-leader=away]').count() == 1
    # Stage four public plays and a turn prompt together. Neither the
    # prompt nor the trick summary should obscure any table card.
    page.evaluate("""() => {
        ui.stopTurnTimer();
        game.trickCards = [0,1,2,3].map((player, i) => ({
            player, card:{suit:'♠', rank:['7','J','9','10'][i], value:1, power:i}
        }));
        game.leadSuit = '♠';
        ui.renderStaticBoard();
        ui.syncTable();
    }""")
    assert 'Won' in page.locator('#trick-winner-pill').text_content()
    assert page.locator('.trick-card[data-trick-leader]').count() == 1
    assert page.locator('#top-hud [data-trick-leader=away]').count() == 1
    page.wait_for_timeout(750)
    for w, h in SIZES + [(568,320),(375,667),(1280,720),(1366,768)]:
        page.set_viewport_size({"width":w,"height":h})
        page.wait_for_timeout(260)
        collisions = page.evaluate("""() => {
            const overlap = (a,b) => a.right>b.left && a.left<b.right && a.bottom>b.top && a.top<b.bottom;
            const cards = [...document.querySelectorAll('.trick-card')].map(c => c.getBoundingClientRect());
            return [...document.querySelectorAll('#bottom-action-row,#trick-meta-cluster,.my-cards-row .card')]
                .filter(el => {
                    const r = el.getBoundingClientRect();
                    return r.width && (cards.some(c => overlap(c, r)) || r.bottom>innerHeight+1);
                }).map(el => el.id || el.className);
        }""")
        assert not collisions, (w,h,collisions)
    page.set_viewport_size({"width":390,"height":844})
    for name in ("settings", "log"):
        page.locator(f"#{name}-icon-btn").click()
        page.locator(f"#{name}-modal .log-modal-close").first.click()
    page.evaluate("game.trickCards = []; ui.renderStaticBoard(); ui.syncTable()")
    assert page.locator('[data-trick-leader]').count() == 0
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
            print("Table UI and overlap checks passed.")
        finally:
            browser.close()
            server.shutdown()
