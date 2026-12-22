import { TwentyEightDDS, DDS_SUITS } from '../dds/TwentyEightDDS.js';

const points = trick => trick.reduce((sum, play) => sum + play.card.value, 0);
const sameTeam = (a, b) => (a & 1) === (b & 1);

// The bidder chose from the first four cards. Weight plausible suits
// using only a hypothetical hand and cards the bidder has shown publicly.
function sampleTrump(inference, bidderHand, shown, priors) {
    const weights = { '♠':0, '♥':0, '♣':0, '♦':0 };
    for (const c of [...bidderHand, ...shown]) {
        weights[c.suit] = (weights[c.suit] || 0) + 1 + (c.rank === 'J' ? 2 : c.rank === '9' ? 1 : 0);
    }
    for (const suit in weights) weights[suit] *= weights[suit] * (priors[suit] ?? 0.25);
    return inference.sampleSecretTrump(weights);
}

// Simulate to the end of the deal. Each responding seat sees only its own
// cards and the table. Reveal is committed before inspecting the hidden suit.
function rollout(world, seat, index, table, trump, open, bidder, remainingRanks) {
    const ranks = { ...remainingRanks };
    const master = c => (ranks[c.suit] >> (c.power + 1)) === 0;
    const hands = world.map(h => h.slice());
    let trick = table.slice(), turn = seat, choice = index, score = 0;
    while (hands[turn].length) {
        const hand = hands[turn];
        trick.push({ player: turn, card: hand.splice(choice, 1)[0] });
        const played = trick.at(-1).card;
        ranks[played.suit] &= ~(1 << played.power);
        const lead = trick[0].card.suit;
        let winner = ISMCTS.evaluateWinner(trick, lead, trump, open);
        if (trick.length === 4) {
            if (sameTeam(winner.player, seat)) score += points(trick);
            turn = winner.player;
            trick = [];
            const next = hands[turn];
            if (!next.length) break;
            const known = open || bidder === turn;
            const leadScore = c => {
                const keepTrump = known && c.suit === trump ? 3 : 0;
                return master(c) ? 10 + c.value - keepTrump : -c.power - keepTrump;
            };
            choice = next.reduce((best, c, i) => leadScore(c) > leadScore(next[best]) ? i : best, 0);
            continue;
        }
        turn = (turn + 1) % 4;
        const next = hands[turn];
        const follows = next.some(c => c.suit === lead);
        const pot = points(trick);
        const last = trick.length === 3;
        let forced = false;
        if (!follows && !open && !sameTeam(turn, winner.player) && (pot > 0 || next.length <= 2)) {
            open = true;
            forced = next.some(c => c.suit === trump);
            winner = ISMCTS.evaluateWinner(trick, lead, trump, true);
        }
        let best = -Infinity;
        for (let i = 0; i < next.length; i++) {
            const c = next[i];
            if ((follows && c.suit !== lead) || (forced && c.suit !== trump)) continue;
            const cut = open && c.suit === trump;
            const wins = cut && winner.card.suit !== trump ||
                (c.suit === winner.card.suit && c.power > winner.card.power);
            const safe = sameTeam(turn, winner.player) && (last || master(winner.card));
            const value = safe ? c.value * 3 - (wins ? 4 : 0) - (cut || master(c) ? 7 : 0)
                : wins ? 9 + (!last && master(c) && !cut ? 2 : 0) - (cut && !pot ? 10 : 0)
                : -c.value * 3 - (cut || master(c) ? 4 : 0);
            const utility = value - c.power * 0.15;
            if (utility > best) { best = utility; choice = i; }
        }
    }
    return score;
}

export class ISMCTS {
    static selectBestPlay(params) {
        const {hand, validIndices, playerIdx: seat, trickCards: table = [], inference,
            currentBid = 16, highestBidder: bidder, t1Points = 0, t2Points = 0,
            trumpSuit, trumpRevealed: open, difficulty, movePriors, pairDeclared} = params;
        const legal = validIndices.filter(i => hand[i]);
        if (!legal.length) return null;
        if (legal.length === 1 && !params.canReveal) return { reveal:false, index:legal[0] };
        const shown = [...(params.bidderPlays || []), ...table.filter(t => t.player === bidder).map(t => t.card)];
        const remainingRanks = {};
        for (const c of inference.allCards) {
            if (inference.remainingBySuit[c.suit].includes(c.rank)) {
                remainingRanks[c.suit] = (remainingRanks[c.suit] || 0) | (1 << c.power);
            }
        }
        const teamPoints = seat % 2 ? t2Points : t1Points;
        const need = (sameTeam(seat, bidder) ? currentBid : 29 - currentBid) - teamPoints;
        // A guaranteed contract (or set) beats speculative future points.
        // Include the points on our own card and prefer the cheapest winner.
        if (table.length === 3 && need > 0) {
            const pot = points(table);
            const clinchers = legal.filter(i => {
                const card = hand[i];
                if (pot + card.value < need) return false;
                const winner = ISMCTS.evaluateWinner([...table, { player:seat, card }],
                    table[0].card.suit, trumpSuit, open);
                return sameTeam(winner.player, seat);
            });
            if (clinchers.length) {
                const cost = i => hand[i].power + (hand[i].suit === trumpSuit ? 10 : 0);
                return { reveal:false, index:clinchers.reduce((a,b) => cost(a) <= cost(b) ? a : b) };
            }
        }
        const remaining = 28 - t1Points - t2Points;
        const counts = [0,1,2,3].map(p => hand.length - Number(table.some(t => t.player === p)));
        const pair = trumpSuit && !pairDeclared && ['K','Q'].every(r =>
            hand.some(c => c.suit === trumpSuit && c.rank === r));
        const partnerAhead = ISMCTS.evaluateWinner(table, table[0]?.card.suit, trumpSuit, open)?.player === (seat + 2) % 4;
        const preference = i => {
            const c = hand[i];
            const prior = Number(movePriors?.[c.rank + c.suit]) || 0;
            const protect = pair && c.suit === trumpSuit && ['K','Q'].includes(c.rank);
            const feed = partnerAhead && table.length === 3 && c.suit !== trumpSuit && !inference.isBossCard(c);
            // Cash outside winners before opponents run out of that suit.
            // Preserve the lead in trump when it can stop a later cut.
            const cash = !table.length && c.suit !== trumpSuit && inference.isBossCard(c);
            const leadBonus = cash && hand.length >= 5 ? 1.2 : 0;
            return leadBonus + (feed ? c.value * 0.4 : 0) - (protect ? 1.8 : 0) - c.power * 0.016
                + Math.max(0, Math.min(1, prior)) * 0.12;
        };

        // Use the same sampled deal for every action, including the last
        // iteration before the deadline, so hand order cannot starve a move.
        const hard = difficulty === 'hard';
        const deadline = performance.now() + (hard ? 32 : 15);
        const totals = hand.map(() => 0);
        // A reveal discloses the suit, not the distribution. Average each
        // legal response across all worlds with that suit before choosing.
        const revealed = new Map();
        const utility = gain => gain + (need > 0 && gain >= need ? 22 : 0);
        const exact = open && hand.length <= 4;
        const candidates = legal.map(i => hand[i]);
        let samples = 0;
        while (samples < (hard ? 128 : 48) && (!samples || performance.now() < deadline)) {
            const world = inference.sampleHypotheticalWorld(seat, hand, counts);
            if (!world) break;
            const trump = trumpSuit || sampleTrump(inference, world[bidder], shown,
                params.trumpPriors || inference.trumpSuitPriors);
            if (params.canReveal) {
                if (!revealed.has(trump)) {
                    const cuts = legal.filter(i => hand[i].suit === trump);
                    revealed.set(trump, new Map((cuts.length ? cuts : legal).map(i => [i, 0])));
                }
                const responses = revealed.get(trump);
                for (const [i, total] of responses) {
                    const gain = rollout(world, seat, i, table, trump, true, bidder, remainingRanks);
                    responses.set(i, total + utility(gain));
                }
            }
            const eq = exact && TwentyEightDDS.evaluateMoveEquities(world, seat, table,
                DDS_SUITS.indexOf(trump), true, candidates);
            for (const i of legal) {
                const ns = exact && eq[hand[i].rank + hand[i].suit];
                const gain = exact ? (seat % 2 ? remaining - ns : ns)
                    : rollout(world, seat, i, table, trump, open, bidder, remainingRanks);
                totals[i] += utility(gain);
            }
            samples++;
        }
        if (!samples) return null;
        const score = i => totals[i] / samples + preference(i);
        const index = legal.reduce((a,b) => score(b) > score(a) ? b : a);
        if (params.canReveal) {
            let total = 0;
            for (const responses of revealed.values()) total += Math.max(...responses.values());
            // Require a margin to give up secrecy and offset sampling noise.
            if (total / samples > score(index) + 0.1) return { reveal:true, index:0 };
        }
        return { reveal:false, index };
    }

    static evaluateWinner(trickCards, leadSuit, trumpSuit, trumpRevealed) {
        if (!trickCards || trickCards.length === 0) return null;
        let winner = trickCards.find(tc => tc && tc.card) || null;
        if (!winner) return null;
        for (let tc of trickCards) {
            if (!tc || !tc.card) continue;
            let isCurrentTrump = trumpRevealed && trumpSuit && (tc.card.suit === trumpSuit);
            let isWinnerTrump = trumpRevealed && trumpSuit && (winner.card.suit === trumpSuit);
            if (isCurrentTrump && !isWinnerTrump) {
                winner = tc;
            } else if (isCurrentTrump && isWinnerTrump) {
                if (tc.card.power > winner.card.power) winner = tc;
            } else if (!isCurrentTrump && !isWinnerTrump) {
                if (tc.card.suit === leadSuit && tc.card.power > winner.card.power) {
                    winner = tc;
                }
            }
        }
        return winner;
    }
}
