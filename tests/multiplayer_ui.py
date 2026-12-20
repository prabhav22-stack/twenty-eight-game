"""Exercise the real room protocol with a local transport in place of PeerJS."""
from threading import Thread
from table_ui import QuietHandler, ThreadingHTTPServer, sync_playwright

# The transport emulates only PeerJS delivery and lifecycle, not any game messages.
TRANSPORT = """
const bus = new BroadcastChannel('28-test');
class Emitter {
    listeners = {};
    on(name, fn) { (this.listeners[name] ??= []).push(fn); }
    emit(name, value) { this.listeners[name]?.forEach(fn => fn(value)); }
}
class Link extends Emitter {
    constructor(owner, target) { super(); this.owner = owner; this.peer = target; }
    post(event, data) { bus.postMessage({from:this.owner.id, to:this.peer, event, data}); }
    send(data) { if (this.open) this.post('data', data); }
    close() {
        if (!this.open) return;
        this.open = false;
        this.post('close');
        this.emit('close');
    }
}
window.Peer = class extends Emitter {
    links = {};
    constructor(id) {
        super();
        this.id = id;
        bus.onmessage = ({data: {from,to,event,data}}) => {
            if (this.destroyed || to !== id) return;
            if (event === 'connect') {
                const incoming = this.links[from] = new Link(this, from);
                incoming.open = true;
                this.emit('connection',incoming);
                incoming.post('open');
                return;
            }
            const link = this.links[from];
            if (event === 'open') link.open = true;
            if (event === 'close') link.open = false;
            link.emit(event,data);
        };
        setTimeout(() => this.emit('open',id),10);
    }
    connect(to) {
        const conn = this.links[to] = new Link(this,to);
        conn.post('connect');
        return conn;
    }
    destroy() {
        this.destroyed = true;
        Object.values(this.links).forEach(link => link.close());
    }
};
// Use a separate session per player within this single BroadcastChannel origin.
Object.defineProperty(window, 'localStorage', {value: sessionStorage});
"""


def exercise(browser, url):
    errors = []
    context = browser.new_context(service_workers="block", reduced_motion="reduce",
                                  viewport={"width": 390, "height": 844})
    context.route("https://**", lambda route: route.abort())
    context.add_init_script(TRANSPORT)

    def player(name, invite=""):
        page = context.new_page()
        page.set_default_timeout(6000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url + invite)
        page.locator("#player-name-input").fill(name)
        if invite:
            assert page.locator("#room-code-input").input_value() == room
            page.locator("#join-room-container button").click()
        return page

    host = player("Host")
    host.locator("#btn-host-title").click()
    room = host.locator(".room-head strong").inner_text()
    assert len(room) == 5
    host.locator("#btn-view-invite").click()
    assert host.locator("#share-link-input").input_value() == url + "?room=" + room
    host.locator("#close-share-btn").click()
    invite = "?room=" + room
    first = player("Taylor", invite)
    first.wait_for_function("mySeat === 2")
    second = player("Morgan", invite)
    second.wait_for_function("mySeat === 1")
    host.locator(".partner-change-btn").click()
    host.locator(".partner-candidate-btn").first.click()
    second.locator("#partner-accept-btn").click()
    second.wait_for_function("mySeat === 2")
    first.wait_for_function("mySeat === 1")
    third = player("Sam", invite)
    third.wait_for_function("mySeat === 3")
    guest = player("Guest", invite)
    # A full room should allow backing out without losing a previous session.
    guest.get_by_text("Watch match").wait_for()
    key = "twentyeight_session_" + room
    session = guest.evaluate("key => localStorage.getItem(key)", key)
    assert session
    guest.get_by_role("button", name="Back to menu").click()
    assert guest.evaluate("key => localStorage.getItem(key)", key) == session
    guest.locator("#join-room-container button").click()
    guest.get_by_text("Watch match").click()
    guest.wait_for_function("mySeat === 99")
    host.locator("#btn-start-match").click()
    host.locator(".bid-chip").first.click()
    first.wait_for_selector(".bid-chip")
    first.locator("#bid-range").click()
    first.wait_for_timeout(1500)
    assert first.locator(".bid-chip").last.inner_text() == "28"
    first.locator(".bid-chip").last.click()
    for page in (second, third, host):
        page.locator("#modal-pass-btn").click()
    first.locator(".suit-picker-btn").first.click()
    for page in [host, first, second, third, guest]:
        page.wait_for_function("game.phase === 'PLAYING'")
        assert page.evaluate("game.players.flat().filter(c=>c.rank).length") == (32 if page == host else 0 if page == guest else 8)
        assert page.evaluate("Boolean(game.trumpSuit)") == (page in (first, host))
        assert page.evaluate("document.getElementById('compass-bar').scrollWidth <= innerWidth")
    first.evaluate("setOrientationUI('COMPASS')")
    assert first.locator('#private-hand .card:visible').count() == 8
    assert first.locator('#player-bottom .player-badge').is_visible()
    seats = [host, first, second, third]
    for _ in range(4):
        current = seats[host.evaluate('game.currentTurn')]
        count = host.evaluate('game.trickCards.length')
        current.locator(".my-cards-row .playable").first.click()
        host.wait_for_function("n => game.trickCards.length > n || game.roundTricks.length", arg=count)
    host.wait_for_function("game.roundTricks.length === 1")
    second.evaluate("hostConn.close()")
    second.wait_for_function("hostConn?.open && mySeat === 2 && game.players[2].length === 7")
    second.wait_for_function("!autoPlaySeats[2] && game.roundTricks.length === 1")
    for page in seats + [guest]:
        page.wait_for_function("game.playedCardsHistory.length === 4")
        page.locator('#recent-trick-dock').click()
        assert page.locator('#trick-review b').count() == 4
        page.locator('#log-modal .log-modal-close').click()
    for trick in range(1, 8):
        for count in range(4):
            current = seats[host.evaluate('game.currentTurn')]
            current.locator(".my-cards-row .playable").first.click()
            host.wait_for_function("n => game.trickCards.length > n", arg=count)
        host.wait_for_function("n => game.roundTricks.length > n", arg=trick)
    for page in seats + [guest]:
        page.wait_for_selector('#end-modal')
        assert page.evaluate("game.t1TrickPts + game.t2TrickPts") == 28
        assert page.evaluate("game.roundTricks.length") == 8
        assert page.evaluate("JSON.parse(localStorage.getItem('twenty_eight_career_stats'))?.gamesPlayed || 0") == (0 if page == guest else 1)
    host.locator('#next-round-btn').click()
    for page in seats + [guest]:
        page.wait_for_function("game.phase === 'BIDDING' && !game.roundTricks.length")
        assert not page.locator('#recent-trick-dock').is_visible()
    assert not errors, errors
    context.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel="chrome")
        try:
            exercise(browser, f"http://127.0.0.1:{server.server_port}/")
            print("Multiplayer UI passed with four players and a spectator.")
        finally:
            browser.close()
            server.shutdown()
