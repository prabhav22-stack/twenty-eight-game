// Run with node --test tests/tactical_analysis.test.mjs (Node 22.12+).
import test from 'node:test';
import assert from 'node:assert/strict';
import { TwentyEightEngine } from '../src/engine/TwentyEightEngine.js';
import { TwentyEightDDS, DDS_SUITS, DDS_RANK_VALUES } from '../src/dds/TwentyEightDDS.js';
import { PeerManager } from '../src/net/PeerManager.js';
import { analyzeRound, formatRoundSummaryText } from '../src/dds/telemetry.js';
import { renderTacticalReportCard, toggleTacticalReportCard } from '../src/ui/TacticalModal.js';

function makeRng(seedStart = 4242) {
    let seed = seedStart >>> 0;
    return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function playFullRound(rng) {
    const g = new TwentyEightEngine();
    g.startRound();
    g.finishDealAnimation();
    for (let n = 0; g.phase === 'BIDDING'; n++) {
        assert.ok(n < 24);
        const bid = g.getAIBid();
        if ((g.currentTurn + 2) % 4 === g.highestBidder) assert.equal(bid, 'Pass');
        g.submitBid(g.currentTurn, bid);
    }
    g.setTrump(g.getAITrump());
    g.finishDealAnimation();
    while (g.phase !== 'ROUND_OVER') {
        const p = g.currentTurn;
        if (g.canDeclarePair(p)) g.declarePair(p);
        if (g.canRevealTrump(p) && rng() < 0.55) g.revealTrump(p);
        const legal = g.getValidPlayIndices(p);
        g.playCard(p, legal[Math.floor(rng() * legal.length)]);
        if (g.phase === 'TRICK_OVER') g.resolveTrick();
    }
    return g;
}

function bruteForceTeam1Total(tricks, trickIdx, seat, candidateCard) {
    const hands = [[], [], [], []];
    for (let i = trickIdx; i < tricks.length; i++) {
        for (const p of tricks[i].plays) hands[p.player].push(p.card);
    }
    const bm = new Uint32Array(hands.map(h => TwentyEightDDS.handToBitmask(h)));
    const t = tricks[trickIdx];
    const trumpIdx = DDS_SUITS.indexOf(t.activeTrump);
    const pos = t.plays.findIndex(p => p.player === seat);
    const playedSoFar = t.plays.slice(0, pos).map(p => ({ player: p.player, cardId: TwentyEightDDS.cardToId(p.card) }));
    const cid = TwentyEightDDS.cardToId(candidateCard);
    bm[seat] ^= (1 << cid);
    playedSoFar.push({ player: seat, cardId: cid });
    const t1Before = trickIdx > 0 ? tricks[trickIdx - 1].t1TotalAfter : 0;

    if (playedSoFar.length === 4) {
        const win = TwentyEightDDS.evalTrickWinner(playedSoFar, trumpIdx, true);
        const pts = playedSoFar.reduce((s, x) => s + DDS_RANK_VALUES[x.cardId & 7], 0);
        const gain = (win.player === 0 || win.player === 2) ? pts : 0;
        const rest = TwentyEightDDS.solve(bm, win.player, [], trumpIdx, true, -Infinity, Infinity, null, 0);
        return t1Before + gain + rest;
    }
    const nextPlayer = (seat + 1) & 3;
    return t1Before + TwentyEightDDS.solve(bm, nextPlayer, playedSoFar, trumpIdx, true, -Infinity, Infinity, null, 0);
}

test('honors, seatStats, trickLedger, auction, and trumpAudit obey exact conservation laws', () => {
    const rng = makeRng(777);
    let ddsChecks = 0;
    for (let r = 0; r < 40; r++) {
        const g = playFullRound(rng);
        for (const seat of [0, 1, 2, 3, 99]) {
            const rep = analyzeRound(g, seat);
            assert.ok(rep);

            // Honor economy sums to exact deck constants
            assert.equal(rep.honors.jacks.length, 4);
            assert.equal(rep.honors.nines.length, 4);
            assert.equal(rep.honors.t1Jacks + rep.honors.t2Jacks, 4);
            assert.equal(rep.honors.t1Nines + rep.honors.t2Nines, 4);
            assert.equal(rep.honors.t1HonorPts + rep.honors.t2HonorPts, 20);
            assert.equal(rep.honors.t1MinorPts + rep.honors.t2MinorPts, 8);
            assert.equal(rep.honors.t1HonorPts + rep.honors.t1MinorPts, rep.totals[0]);
            assert.equal(rep.honors.t2HonorPts + rep.honors.t2MinorPts, rep.totals[1]);

            // Seat breakdown conserves 8 tricks and 28 points
            assert.equal(rep.seatStats.reduce((s, x) => s + x.tricksWon, 0), 8);
            assert.equal(rep.seatStats.reduce((s, x) => s + x.ptsCaptured, 0), 28);
            assert.equal(rep.seatStats.reduce((s, x) => s + x.jacksWon, 0), 4);
            assert.equal(rep.seatStats.reduce((s, x) => s + x.ninesWon, 0), 4);

            // Trick ledger monotonicity & length
            assert.equal(rep.trickLedger.length, 8);
            assert.equal(rep.trickLedger[7].t1After, rep.totals[0]);
            assert.equal(rep.trickLedger[7].t2After, rep.totals[1]);
            for (let i = 1; i < 8; i++) {
                assert.ok(rep.trickLedger[i].t1After >= rep.trickLedger[i - 1].t1After);
                assert.ok(rep.trickLedger[i].t2After >= rep.trickLedger[i - 1].t2After);
            }

            // Auction consistency
            assert.equal(rep.auction.score, rep.totals[g.highestBidder % 2]);
            assert.equal(rep.auction.made, rep.auction.score >= rep.auction.bid);
            assert.equal(rep.auction.margin, rep.auction.score - rep.auction.bid);

            // Trump audit consistency
            if (rep.trumpAudit.wasAutoEnd) {
                assert.equal(rep.trumpAudit.revealedBy, -1);
            } else {
                assert.ok(rep.trumpAudit.revealedTrick >= 1 && rep.trumpAudit.revealedTrick <= 8);
                assert.ok(rep.trumpAudit.revealedBy >= 0 && rep.trumpAudit.revealedBy < 4);
            }

            // Exact DDS cross-check on post-reveal endgame tricks (<= 16 cards for fast no-TT verification)
            if (seat !== 99 && r < 12) {
                for (const d of rep.dds.evaluatedDecisions) {
                    if (d.trickNum >= 5) {
                        const i = d.trickNum - 1;
                        const myTeam = seat % 2;
                        const rawPlayedT1 = bruteForceTeam1Total(rep.tricks, i, seat, d.played);
                        const rawOptT1 = bruteForceTeam1Total(rep.tricks, i, seat, d.optimal);
                        const expectedPlayed = myTeam === 0 ? rawPlayedT1 : 28 - rawPlayedT1;
                        const expectedOpt = myTeam === 0 ? rawOptT1 : 28 - rawOptT1;
                        assert.equal(d.actualTotal, expectedPlayed, `T${d.trickNum} seat ${seat} played mismatch`);
                        assert.equal(d.bestTotal, expectedOpt, `T${d.trickNum} seat ${seat} optimal mismatch`);
                        assert.equal(d.regret, Math.max(0, expectedOpt - expectedPlayed));
                        ddsChecks++;
                    }
                }
            }

            const enText = formatRoundSummaryText(rep, ['South', 'East', 'North', 'West'], 'en');
            const hiText = formatRoundSummaryText(rep, ['South', 'East', 'North', 'West'], 'hi');
            assert.ok(enText.includes('Contract:'));
            assert.ok(hiText.includes('बोली:'));
        }
    }
    assert.ok(ddsChecks >= 20, `Expected >=20 brute-force DDS checks, ran ${ddsChecks}`);
});

test('DDS budget abort cleanly discards incomplete search results', () => {
    const rng = makeRng(909);
    const g = playFullRound(rng);
    const hands = [[], [], [], []];
    for (let i = 4; i < 8; i++) {
        for (const p of g.roundTricks[i].plays) hands[p.player].push(p.card);
    }
    const trumpIdx = DDS_SUITS.indexOf(g.trumpSuit);
    const budget = { maxNodes: 1, nodes: 0, aborted: false };
    const eq = TwentyEightDDS.evaluateMoveEquities(hands, 0, [], trumpIdx, true, hands[0], { exactThreshold: 16, budget });
    assert.equal(budget.aborted, true);
    assert.deepEqual(eq, {});
});

test('PeerManager leaks zero hidden hands, secret trumps, or opponent Deal 1 cards', () => {
    const g = new TwentyEightEngine();
    g.startRound();
    g.finishDealAnimation();
    while (g.phase === 'BIDDING') {
        g.submitBid(g.currentTurn, g.getAIBid());
    }
    g.setTrump(g.getAITrump());
    g.finishDealAnimation();

    const bidder = g.highestBidder;
    for (const seat of [0, 1, 2, 3, 99]) {
        const s = PeerManager.getSanitizedStateForPeer(g, seat);
        assert.equal(s.trumpSuit, seat === bidder ? g.trumpSuit : null);
        assert.equal(s.myDeal1, null);
        assert.equal(s.lastPairDeclaration, null);
        assert.equal(s.trumpRevealEvent, null);
        assert.equal(s.myHand.length, seat === 99 ? 0 : g.players[seat].length);
        assert.ok(Array.isArray(s.biddingHistory));
    }

    while (g.phase !== 'ROUND_OVER') {
        const p = g.currentTurn;
        const legal = g.getValidPlayIndices(p);
        g.playCard(p, legal[0]);
        if (g.phase === 'TRICK_OVER') g.resolveTrick();
    }
    for (const seat of [0, 1, 2, 3, 99]) {
        const s = PeerManager.getSanitizedStateForPeer(g, seat);
        if (seat === 99) {
            assert.equal(s.myDeal1, null);
        } else {
            assert.equal(s.myDeal1.length, 4);
            const expected = new Set(g.deal1Hands[seat].map(c => c.rank + c.suit));
            assert.deepEqual(new Set(s.myDeal1.map(c => c.rank + c.suit)), expected);
        }
        assert.equal('deal1Hands' in s, false);
        assert.equal('deal2Hands' in s, false);
    }
});

test('auction pair declaration detects outcome flip', () => {
    const rng = makeRng(1337);
    const g = playFullRound(rng);
    const bidTeam = g.highestBidder % 2;
    const score = bidTeam === 0 ? g.t1TrickPts : g.t2TrickPts;
    g.pairDeclared = true;
    g.currentBid = Math.max(16, Math.min(24, score));
    g.lastPairDeclaration = {
        player: g.highestBidder,
        team: bidTeam + 1,
        oldBid: Math.min(28, g.currentBid + 4),
        newBid: g.currentBid,
        suit: g.trumpSuit,
        trickNum: 5
    };
    const rep = analyzeRound(g, g.highestBidder);
    assert.ok(rep.auction.pair);
    const shouldFlip = (score >= rep.auction.pair.oldBid) !== (score >= rep.auction.pair.newBid);
    assert.equal(rep.auction.pair.changedOutcome, shouldFlip);
});

test('TacticalModal renders all 3 tabs, handles EN/HI/spectator, and escapes XSS', () => {
    const nodes = new Map();
    const makeEl = (id) => ({
        id,
        style: { display: 'none' },
        dataset: {},
        innerHTML: '',
        textContent: '',
        innerText: '',
        isConnected: true,
        setAttribute() {},
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener() {},
        scrollIntoView() {}
    });
    const box = makeEl('end-coach-box');
    nodes.set('end-coach-box', box);
    nodes.set('trc-toggle-label', makeEl('trc-toggle-label'));
    nodes.set('trc-toggle-arrow', makeEl('trc-toggle-arrow'));
    nodes.set('toggle-tactical-card-btn', makeEl('toggle-tactical-card-btn'));
    nodes.set('end-modal', makeEl('end-modal'));

    const prevDoc = globalThis.document;
    globalThis.document = { getElementById: (id) => nodes.get(id) || null };
    try {
        renderTacticalReportCard(null, 'en', 0, ['A', 'B', 'C', 'D']);
        assert.ok(box.textContent.includes('unavailable'));

        const rng = makeRng(2026);
        const g = playFullRound(rng);
        const xssNames = ['<img src=x onerror=alert(1)>', 'East', 'North', 'West'];
        renderTacticalReportCard(g, 'en', 0, xssNames);
        assert.ok(!box.innerHTML.includes('<img '));
        assert.ok(box.innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;'));
        assert.ok(box.innerHTML.includes('id="ta-panel-summary"'));
        assert.ok(box.innerHTML.includes('id="ta-panel-momentum"'));
        assert.ok(box.innerHTML.includes('id="ta-panel-tricks"'));
        assert.ok(box.innerHTML.includes('<svg class="ta-chart"'));
        assert.equal((box.innerHTML.match(/<details class="ta-ledger-item">/g) || []).length, 8);

        // Hindi & Spectator mode
        renderTacticalReportCard(g, 'hi', 99, ['S', 'E', 'N', 'W']);
        assert.ok(box.innerHTML.includes('सारांश'));
        assert.ok(box.innerHTML.includes('गति'));
        assert.ok(box.innerHTML.includes('चालें'));
        assert.ok(box.innerHTML.includes('राउंड समीक्षा'));

        // Lazy toggle opens cleanly
        box.style.display = 'none';
        box.innerHTML = '';
        toggleTacticalReportCard(g, 'en', null, 0, ['South', 'East', 'North', 'West']);
        assert.equal(box.style.display, 'block');
        assert.ok(box.innerHTML.includes('id="ta-panel-summary"'));
    } finally {
        globalThis.document = prevDoc;
    }
});
