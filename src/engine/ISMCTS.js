import { TwentyEightDDS, DDS_SUITS } from '../dds/TwentyEightDDS.js';

const points = trick => trick.reduce((sum, play) => sum + play.card.value, 0);
const sameTeam = (a, b) => (a & 1) === (b & 1);

// Simulate to the end of the deal. Each responding seat sees only its own
// cards and the table. Reveal is committed before inspecting the hidden suit.
function rollout(world, seat, index, table, trump, open, bidder) {
    const hands = world.map(h => h.slice());
    let trick = table.slice(), turn = seat, choice = index, score = 0;
    while (hands[turn].length) {
        const hand = hands[turn];
        trick.push({ player: turn, card: hand.splice(choice, 1)[0] });
        const lead = trick[0].card.suit;
        let winner = ISMCTS.evaluateWinner(trick, lead, trump, open);
        if (trick.length === 4) {
            if (sameTeam(winner.player, seat)) score += points(trick);
            turn = winner.player;
            trick = [];
            const next = hands[turn];
            if (!next.length) break;
            const known = open || bidder === turn;
            const leadScore = c => c.rank === 'J' ? 12 : (known && c.suit === trump ? -3 : 0) - c.power;
            choice = next.reduce((best, c, i) => leadScore(c) > leadScore(next[best]) ? i : best, 0);
            continue;
        }
        turn = (turn + 1) % 4;
        const next = hands[turn];
        const follows = next.some(c => c.suit === lead);
        let forced = false;
        if (!follows && !open && !sameTeam(turn, winner.player) && points(trick) > 0) {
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
            const safe = sameTeam(turn, winner.player) &&
                (trick.length === 3 || winner.card.rank === 'J');
            const value = safe ? c.value * 3 - (wins ? 2 : 0) - (cut ? 6 : 0)
                : wins ? 9 - (cut && !points(trick) ? 10 : 0) : -c.value * 3 - (cut ? 4 : 0);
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
        if (legal.length <= 1) return legal[0] ?? 0;
        const teamPoints = seat % 2 ? t2Points : t1Points;
        const need = (sameTeam(seat, bidder) ? currentBid : 29 - currentBid) - teamPoints;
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
            return (feed ? c.value * 0.18 : 0) - (protect ? 1.8 : 0) - c.power * 0.016
                + Math.max(0, Math.min(1, prior)) * 0.12;
        };

        // Use the same sampled deal for every action, including the last
        // iteration before the deadline, so hand order cannot starve a move.
        const hard = difficulty === 'hard';
        const deadline = performance.now() + (hard ? 32 : 15);
        const totals = hand.map(() => 0);
        const exact = open && hand.length <= 4;
        const candidates = legal.map(i => hand[i]);
        let samples = 0;
        while (samples < (hard ? 96 : 32) && (!samples || performance.now() < deadline)) {
            const world = inference.sampleHypotheticalWorld(seat, hand, counts);
            if (!world) break;
            const trump = trumpSuit || inference.sampleSecretTrump(params.trumpPriors);
            const eq = exact && TwentyEightDDS.evaluateMoveEquities(world, seat, table,
                DDS_SUITS.indexOf(trump), true, candidates);
            for (const i of legal) {
                const ns = exact && eq[hand[i].rank + hand[i].suit];
                const gain = exact ? (seat % 2 ? remaining - ns : ns)
                    : rollout(world, seat, i, table, trump, open, bidder);
                totals[i] += gain + (gain >= need ? 15 : 0);
            }
            samples++;
        }
        const score = i => totals[i] / Math.max(1, samples) + preference(i);
        return legal.reduce((a,b) => score(b) > score(a) ? b : a);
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
