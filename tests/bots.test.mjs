// Run with node --test tests/bots.test.mjs (Node 22.12+).
import test from 'node:test';
import assert from 'node:assert/strict';
import { TwentyEightEngine } from '../src/engine/TwentyEightEngine.js';
import { InferenceMatrix } from '../src/engine/InferenceMatrix.js';
import { PeerManager } from '../src/net/PeerManager.js';
import { analyzeRound } from '../src/dds/telemetry.js';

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

test('round review recommends only legal plays with the stated immediate outcome', t => {
    let seed = 104;
    t.mock.method(Math, 'random', () => ((seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296));
    const kinds = new Set();
    for (let round = 0; round < 40; round++) {
        const game = deal();
        assert.equal(analyzeRound(game, 0), null);
        const outcomes = [];
        while (game.phase !== 'ROUND_OVER') {
            const p = game.currentTurn;
            if (game.canRevealTrump(p) && Math.random() < .6) game.revealTrump(p);
            const legal = game.getValidPlayIndices(p);
            if (game.trickCards.length === 3) {
                outcomes.push(new Map(legal.map(i => {
                    const card = game.players[p][i];
                    game.trickCards.push({player:p, card});
                    const result = [game._getCurrentTrickWinner().player, game._countPointsInTrick()];
                    game.trickCards.pop();
                    return [card.rank + card.suit, result];
                })));
            }
            game.playCard(p, legal[Math.floor(Math.random()*legal.length)]);
            if (game.phase === 'TRICK_OVER') game.resolveTrick();
        }
        for (const p of [0,1,2,3,99]) {
            const review = analyzeRound(game, p);
            assert.deepEqual(review.totals, [game.t1TrickPts,game.t2TrickPts]);
            const o = review.option;
            if (!o) continue;
            kinds.add(o.kind);
            assert.equal(o.trick.plays[3].player, p);
            assert.deepEqual(outcomes[o.trick.trickNum-1].get(o.card.rank+o.card.suit), [o.winner,o.points]);
        }
        game.roundTricks[0].points++;
        assert.equal(analyzeRound(game, 0), null);
    }
    assert.deepEqual(kinds, new Set(['take','save','bank']));
});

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

test('opening plan rewards trump control and does not bid against partner', async () => {
    const g = new TwentyEightEngine();
    const c = g.inference.allCards;
    g.phase = 'BIDDING';
    g.currentTurn = 1;
    g.highestBidder = 0;
    g.currentBid = 19;
    g.players[1] = [c[7], c[6], c[5], c[4]];
    assert.equal(await g.getAIBidAsync(), 20);
    g.highestBidder = 3;
    assert.equal(await g.getAIBidAsync(), 'Pass');
    g.highestBidder = 0;
    g.players[1] = [c[0], c[8], c[16], c[24]];
    g.currentBid = 15;
    assert.equal(g.getAIBid(), 'Pass');
    g.players[1] = [c[7], c[6], c[13], c[12]];
    g.highestBidder = 1;
    assert.equal(await g.getAITrumpAsync(), c[7].suit);
});

test('fourth seat feeds a safe partner when sampling is unavailable', () => {
    const g = new TwentyEightEngine();
    const c = g.inference.allCards;
    Object.assign(g, {phase:'PLAYING', currentTurn:2, highestBidder:1,
        trumpSuit:c[8].suit, trumpRevealed:true, leadSuit:c[0].suit,
        trickCards:[{player:3,card:c[1]}, {player:0,card:c[7]}, {player:1,card:c[5]}]});
    g.players[2] = [c[8], c[16], c[22]];
    g.inference.sampleHypotheticalWorld = () => null;
    assert.deepEqual(g.getAIPlay(), {reveal:false, index:2});
});

test('the last defender can reveal for a decisive trick without inspecting hidden cards', () => {
    const g = new TwentyEightEngine();
    g.resetRound();
    const c = g.inference.allCards;
    const table = [{player:1,card:c[7]}, {player:2,card:c[0]}, {player:3,card:c[1]}];
    Object.assign(g, {phase:'PLAYING', currentTurn:0, highestBidder:1, currentBid:16,
        trumpSet:true, leadSuit:c[0].suit, trickCards:table, t1TrickPts:10, t2TrickPts:15});
    g.players[0] = [c[8]];
    for (const card of c) if (card !== c[8]) g.inference.recordCardPlay(1,card,card.suit);
    for (const seat of [1,2,3]) Object.defineProperty(g.players, seat, {
        get() { throw Error('read another hand'); }
    });
    // Only the public information and hypothesized suit may affect this choice.
    g.inference.sampleSecretTrump = () => c[8].suit;
    for (const hidden of [c[8].suit,c[16].suit]) {
        g.trumpSuit = hidden;
        assert.deepEqual(g.getAIPlay(), {reveal:true, index:0});
    }
    g.inference.sampleSecretTrump = () => c[16].suit;
    assert.deepEqual(g.getAIPlay(), {reveal:false, index:0});
});

test('online advice cannot force a reveal over a partner winning the trick', async t => {
    const g = new TwentyEightEngine();
    g.resetRound();
    const c = g.inference.allCards;
    Object.assign(g, {phase:'PLAYING', currentTurn:2, highestBidder:1,
        trumpSet:true, trumpSuit:c[8].suit, leadSuit:c[0].suit,
        trickCards:[{player:3,card:c[1]}, {player:0,card:c[7]}, {player:1,card:c[5]}]});
    g.players[2] = [c[22], c[8]];
    let request;
    globalThis.cloudBots = true;
    globalThis.BackendAPI = {getBotBrain: async payload => {
        request = payload;
        return {chosenAction:{cardIndex:0, revealTrump:true}};
    }};
    t.after(() => { delete globalThis.cloudBots; delete globalThis.BackendAPI; });
    const move = await g.getAIPlayAsync();
    assert.equal(request.bidState.trumpSuit, null);
    assert.equal(move.reveal, false);
    assert.equal(move.index, 0);
});

test('Easy keeps the partner competitive for a player seated East', t => {
    globalThis.mySeat = 1;
    globalThis.currentDifficulty = 'easy';
    t.after(() => { delete globalThis.mySeat; delete globalThis.currentDifficulty; });
    const g = new TwentyEightEngine();
    g.resetRound();
    for (const seat of [2,3]) {
        g.currentTurn = seat;
        g.players[seat] = g.inference.allCards.slice(4,8);
        assert.equal(g.getAIBid(), seat === 2 ? 'Pass' : 16);
    }
});

test('a fourth-seat partner banks the points needed to make or defeat the bid', () => {
    for (const bidder of [0, 1]) {
        const g = new TwentyEightEngine();
        g.resetRound();
        const c = g.inference.allCards;
        Object.assign(g, {phase:'PLAYING', currentTurn:2, highestBidder:bidder,
            currentBid:16, t1TrickPts:bidder === 0 ? 12 : 9,
            trumpSuit:c[8].suit, trumpRevealed:true, leadSuit:c[0].suit,
            trickCards:[{player:3,card:c[1]}, {player:0,card:c[7]}, {player:1,card:c[2]}]});
        // Partner's jack is worth three. A ten adds the fourth point
        // without spending our trump or our other jack.
        g.players[2] = [c[8], c[16], c[20], c[31]];
        let searched = false;
        g.inference.sampleHypotheticalWorld = () => { searched = true; return null; };
        assert.deepEqual(g.getAIPlay(), {reveal:false, index:2});
        assert.equal(searched, false);
    }
});
