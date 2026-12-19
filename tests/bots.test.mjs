// Run with node --test tests/bots.test.mjs (Node 22.12+).
import test from 'node:test';
import assert from 'node:assert/strict';
import { TwentyEightEngine } from '../src/engine/TwentyEightEngine.js';
import { InferenceMatrix } from '../src/engine/InferenceMatrix.js';
import { PeerManager } from '../src/net/PeerManager.js';

function deal() {
    const game = new TwentyEightEngine();
    game.startRound();
    game.finishDealAnimation();
    for (let n = 0; game.phase === 'BIDDING'; n++) {
        assert.ok(n < 24);
        const bid = game.getAIBid();
        if ((game.currentTurn + 2) % 4 === game.highestBidder) assert.equal(bid, 'Pass');
        game.submitBid(game.currentTurn, bid);
    }
    game.setTrump(game.getAITrump());
    game.finishDealAnimation();
    return game;
}

test('matching fills constrained seats without inventing cards or violating voids', () => {
    const matrix = new InferenceMatrix();
    const hand = matrix.allCards.slice(0, 8);
    const suits = Object.keys(matrix.remainingBySuit);
    matrix.voidInSuit[1][suits[2]] = matrix.voidInSuit[1][suits[3]] = true;
    matrix.voidInSuit[2][suits[3]] = true;
    for (let i = 0; i < 100; i++) {
        const hands = matrix.sampleHypotheticalWorld(0, hand, [8,8,8,8]);
        assert.equal(new Set(hands.flat()).size, 32);
        hands.forEach((h, seat) => {
            assert.equal(h.length, 8);
            assert.ok(h.every(c => !matrix.voidInSuit[seat][c.suit]));
        });
    }
    matrix.voidInSuit[1][suits[1]] = true;
    assert.equal(matrix.sampleHypotheticalWorld(0, hand, [8,8,8,8]), null);
});

test('public lead does not disclose hidden trump to bots or peers', () => {
    const game = deal();
    const bidder = game.highestBidder;
    const index = game.players[bidder].findIndex(c => c.suit !== game.trumpSuit);
    game.playCard(bidder, index < 0 ? 0 : index);
    assert.equal(game.inference.bidderExcludedTrumps.size, 0);
    for (const seat of [0,1,2,3,99]) {
        const state = PeerManager.getSanitizedStateForPeer(game, seat);
        assert.equal(state.trumpSuit, seat === bidder ? game.trumpSuit : null);
        assert.equal(state.myHand.length, game.players[seat]?.length ?? 0);
    }
});

test('non-bidder commits to reveal without reading trump, then follows forced trump', () => {
    const g = new TwentyEightEngine();
    const cards = g.inference.allCards;
    g.phase = 'PLAYING';
    g.currentTurn = 2;
    g.highestBidder = 1;
    g.leadSuit = cards[7].suit;
    g.trickCards = [{player:1, card:cards[7]}];
    g.players[2] = [cards[8],cards[16]];
    g.trumpSet = true;
    for (const suit of [cards[8].suit,cards[16].suit]) {
        g.trumpSuit = suit;
        assert.deepEqual(g.getAIPlay(), { reveal:true, index:0 });
    }
    g.playBotDecision(2, g.getAIPlay());
    assert.equal(g.trickCards.at(-1).card.suit, g.trumpSuit);
});

test('partner ahead in fourth seat never prompts a reveal', () => {
    const g = new TwentyEightEngine();
    const cards = g.inference.allCards;
    g.phase = 'PLAYING';
    g.currentTurn = 2;
    g.highestBidder = 1;
    g.trumpSuit = cards[8].suit;
    g.leadSuit = cards[7].suit;
    g.trickCards = [{player:3,card:cards[1]}, {player:0,card:cards[7]}, {player:1,card:cards[5]}];
    g.players[2] = [cards[8]];
    assert.equal(g.getAIPlay().reveal, false);
});

for (const difficulty of ['easy','medium','hard']) {
    test(difficulty + ' completes 12 deals with legal play, 8 tricks and 28 points each', t => {
        let seed = 2871;
        t.mock.method(Math, 'random', () => ((seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296));
        globalThis.currentDifficulty = difficulty;
        t.after(() => { delete globalThis.currentDifficulty; });
        t.mock.method(console, 'warn', message => assert.fail(message));
        for (let round = 0; round < 12; round++) {
            const g = deal();
            const original = g.playCard.bind(g);
            g.playCard = (seat, index) => {
                assert.ok(g.getValidPlayIndices(seat).includes(index));
                original(seat, index);
            };
            for (let n = 0; n < 32; n++) {
                const p = g.currentTurn;
                if (g.canDeclarePair(p)) g.declarePair(p);
                const move = g.getAIPlay();
                assert.ok(!move.reveal || g.canRevealTrump(p));
                g.playBotDecision(p, move);
                if (g.phase === 'TRICK_OVER') g.resolveTrick();
            }
            assert.equal(g.phase, 'ROUND_OVER');
            assert.equal(g.roundTricks.length, 8);
            assert.equal(g.t1TrickPts + g.t2TrickPts, 28);
            assert.equal(g.inference.playedCards.length, 32);
        }
    });
}
