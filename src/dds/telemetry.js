/**
 * telemetry.js - Exact, Zero-Hallucination Post-Round Tactical Analysis Engine
 * Combines verified single-trick counterfactuals, exact alpha-beta double-dummy
 * endgame solving (post-reveal, <= 20 cards with strict abort budgets), honor
 * economy tracking, auction/pair impact, trump-reveal auditing, and seat metrics.
 */
import { TwentyEightDDS, DDS_SUITS } from './TwentyEightDDS.js';

const VALID_SUITS = ['♥', '♦', '♣', '♠'];
const validSeat = n => Number.isInteger(n) && n >= 0 && n < 4;
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
const cardKey = c => `${c.rank}${c.suit}`;

// Compare only the last move. Earlier substitutions could change how others respond.
function lastPlayOptions(trick, later, seat) {
    const { plays, activeTrump, revealedBy } = trick;
    const played = plays[3].card;
    if (plays[3].player !== seat || activeTrump === undefined) return [];
    const cards = [played, ...later.map(t => t.plays.find(p => p.player === seat).card)];
    const lead = plays[0].card.suit;
    const required = cards.some(c => c.suit === lead) ? lead :
        revealedBy === seat && cards.some(c => c.suit === activeTrump) ? activeTrump : null;
    const strength = c => (c.suit === activeTrump ? 20 : c.suit === lead ? 10 : 0) + c.power;
    const best = plays.slice(0, 3).reduce((a, b) => strength(a.card) > strength(b.card) ? a : b);
    const winner = c => strength(c) > strength(best.card) ? seat : best.player;
    if (winner(played) !== trick.winningPlayer || (required && played.suit !== required)) return [];

    const won = trick.winningPlayer % 2 === seat % 2;
    return cards.slice(1).filter(c => !required || c.suit === required).map(card => {
        const wins = winner(card) % 2 === seat % 2;
        const points = trick.points - played.value + card.value;
        const kind = !won && wins ? 'take' : won && wins && points > trick.points ? 'bank'
            : !won && !wins && points < trick.points ? 'save' : null;
        return { kind, card, played, points, trick, winner: winner(card) };
    }).filter(o => o.kind);
}

export function cardStrength(c, leadSuit, activeTrump) {
    return (activeTrump && c.suit === activeTrump ? 20 : c.suit === leadSuit ? 10 : 0) + c.power;
}

function isTrumpCut(trick) {
    if (!trick.activeTrump) return false;
    const leadSuit = trick.plays[0].card.suit;
    if (leadSuit === trick.activeTrump) return false;
    const winPlay = trick.plays.find(p => p.player === trick.winningPlayer);
    return Boolean(winPlay && winPlay.card.suit === trick.activeTrump);
}

function auditHonors(tricks) {
    const jacks = [];
    const nines = [];
    const teamJacks = [0, 0];
    const teamNines = [0, 0];
    const teamAces = [0, 0];
    const teamTens = [0, 0];
    const teamHonorPts = [0, 0];
    const teamMinorPts = [0, 0];

    for (const t of tricks) {
        const team = t.winningPlayer % 2;
        for (const p of t.plays) {
            const c = p.card;
            if (c.rank === 'J') {
                jacks.push({ card: c, trickNum: t.trickNum, playedBy: p.player, wonBy: t.winningPlayer, wonTeam: team });
                teamJacks[team]++;
                teamHonorPts[team] += 3;
            } else if (c.rank === '9') {
                nines.push({ card: c, trickNum: t.trickNum, playedBy: p.player, wonBy: t.winningPlayer, wonTeam: team });
                teamNines[team]++;
                teamHonorPts[team] += 2;
            } else if (c.rank === 'A') {
                teamAces[team]++;
                teamMinorPts[team] += 1;
            } else if (c.rank === '10') {
                teamTens[team]++;
                teamMinorPts[team] += 1;
            }
        }
    }

    return {
        jacks,
        nines,
        t1Jacks: teamJacks[0],
        t2Jacks: teamJacks[1],
        t1Nines: teamNines[0],
        t2Nines: teamNines[1],
        t1Aces: teamAces[0],
        t2Aces: teamAces[1],
        t1Tens: teamTens[0],
        t2Tens: teamTens[1],
        t1HonorPts: teamHonorPts[0],
        t2HonorPts: teamHonorPts[1],
        t1MinorPts: teamMinorPts[0],
        t2MinorPts: teamMinorPts[1]
    };
}

function auditTrump(tricks, highestBidder, fallbackSuit) {
    const revealTrick = tricks.find(t => t.revealedBy >= 0 || t.activeTrump !== null) || null;
    const suit = revealTrick?.activeTrump || (VALID_SUITS.includes(fallbackSuit) ? fallbackSuit : null);
    const revealedByTrick = tricks.find(t => validSeat(t.revealedBy)) || null;
    const wasAutoEnd = !revealedByTrick;
    const revealedTrickNum = revealedByTrick ? revealedByTrick.trickNum : (revealTrick ? revealTrick.trickNum : null);
    const revealedBy = revealedByTrick ? revealedByTrick.revealedBy : -1;
    const wasBidderTeam = revealedBy >= 0 ? (revealedBy % 2 === highestBidder % 2) : null;
    const trickPointsAtReveal = revealedByTrick ? revealedByTrick.points : 0;
    const revealerWonTrick = revealedByTrick ? (revealedByTrick.winningPlayer === revealedBy) : null;

    const trumpTricksWon = [0, 0];
    const trumpCuts = [0, 0];
    const trumpCardsPlayed = [0, 0];
    const tricksWithTrump = [];

    for (const t of tricks) {
        if (!t.activeTrump) continue;
        const hasTrump = t.plays.some(p => p.card.suit === t.activeTrump);
        if (hasTrump) tricksWithTrump.push(t.trickNum);
        const winPlay = t.plays.find(p => p.player === t.winningPlayer);
        const team = t.winningPlayer % 2;
        if (winPlay && winPlay.card.suit === t.activeTrump) {
            trumpTricksWon[team]++;
            if (t.plays[0].card.suit !== t.activeTrump) trumpCuts[team]++;
        }
        for (const p of t.plays) {
            if (p.card.suit === t.activeTrump) trumpCardsPlayed[p.player % 2]++;
        }
    }

    return {
        suit,
        revealedTrick: revealedTrickNum,
        revealedBy,
        wasAutoEnd,
        wasBidderTeam,
        trickPointsAtReveal,
        revealerWonTrick,
        trumpTricksWon,
        trumpCuts,
        trumpCardsPlayed,
        tricksWithTrump
    };
}

function auditSeatStats(tricks) {
    const stats = [0, 1, 2, 3].map(seat => ({
        seat,
        tricksWon: 0,
        ptsCaptured: 0,
        trumpWins: 0,
        jacksWon: 0,
        ninesWon: 0,
        fedPartnerPts: 0,
        concededPts: 0,
        optionalConcededPts: 0,
        overtookPartner: 0,
        leadsTotal: 0,
        leadsWon: 0
    }));

    for (let i = 0; i < tricks.length; i++) {
        const t = tricks[i];
        const later = tricks.slice(i + 1);
        const winSeat = t.winningPlayer;
        const winTeam = winSeat % 2;
        const leadPlay = t.plays[0];
        const leadSuit = leadPlay.card.suit;

        stats[leadPlay.player].leadsTotal++;
        if (winSeat === leadPlay.player) stats[leadPlay.player].leadsWon++;

        stats[winSeat].tricksWon++;
        stats[winSeat].ptsCaptured += t.points;
        const winPlay = t.plays.find(p => p.player === winSeat);
        if (t.activeTrump && winPlay && winPlay.card.suit === t.activeTrump) {
            stats[winSeat].trumpWins++;
        }
        for (const p of t.plays) {
            if (p.card.rank === 'J') stats[winSeat].jacksWon++;
            if (p.card.rank === '9') stats[winSeat].ninesWon++;
        }

        for (let pos = 0; pos < 4; pos++) {
            const p = t.plays[pos];
            const s = p.player;
            const partner = (s + 2) % 4;
            if (winSeat === partner) {
                stats[s].fedPartnerPts += p.card.value;
            } else if (winTeam !== s % 2) {
                stats[s].concededPts += p.card.value;
                if (p.card.value > 0) {
                    const held = [p.card, ...later.map(lt => lt.plays.find(lp => lp.player === s).card)];
                    const required = pos > 0 && held.some(c => c.suit === leadSuit) ? leadSuit :
                        t.revealedBy === s && held.some(c => c.suit === t.activeTrump) ? t.activeTrump : null;
                    const legalCount = required ? held.filter(c => c.suit === required).length : held.length;
                    if (legalCount > 1) {
                        stats[s].optionalConcededPts += p.card.value;
                    }
                }
            }

            if (s === winSeat && pos > 0) {
                const priorBest = t.plays.slice(0, pos).reduce((a, b) =>
                    cardStrength(a.card, leadSuit, t.activeTrump) > cardStrength(b.card, leadSuit, t.activeTrump) ? a : b
                );
                if (priorBest.player === partner) {
                    stats[s].overtookPartner++;
                }
            }
        }
    }

    return stats;
}

function auditPlayPatterns(tricks, seat, partner) {
    if (!validSeat(seat)) return { bestFeed: null, costlyConcession: null, overtakes: [] };

    let bestFeed = null;
    const overtakes = [];

    for (let i = 0; i < tricks.length; i++) {
        const t = tricks[i];
        const later = tricks.slice(i + 1);
        const pos = t.plays.findIndex(p => p.player === seat);
        const myPlay = t.plays[pos];
        const leadSuit = t.plays[0].card.suit;

        if (t.winningPlayer === partner && myPlay.card.value > 0) {
            if (!bestFeed || myPlay.card.value > bestFeed.card.value ||
                (myPlay.card.value === bestFeed.card.value && t.points > bestFeed.trickPoints)) {
                bestFeed = { trickNum: t.trickNum, card: myPlay.card, trickPoints: t.points, trick: t };
            }
        }

        if (t.winningPlayer === seat && pos > 0) {
            const priorBest = t.plays.slice(0, pos).reduce((a, b) =>
                cardStrength(a.card, leadSuit, t.activeTrump) > cardStrength(b.card, leadSuit, t.activeTrump) ? a : b
            );
            if (priorBest.player === partner) {
                let avoidable = false;
                if (pos === 3) {
                    const held = [myPlay.card, ...later.map(lt => lt.plays.find(lp => lp.player === seat).card)];
                    const required = held.some(c => c.suit === leadSuit) ? leadSuit :
                        t.revealedBy === seat && held.some(c => c.suit === t.activeTrump) ? t.activeTrump : null;
                    const pStr = cardStrength(priorBest.card, leadSuit, t.activeTrump);
                    avoidable = held.slice(1).some(c =>
                        (!required || c.suit === required) &&
                        cardStrength(c, leadSuit, t.activeTrump) < pStr
                    );
                }
                overtakes.push({
                    trickNum: t.trickNum,
                    played: myPlay.card,
                    partnerCard: priorBest.card,
                    points: t.points,
                    wasFourthSeat: pos === 3,
                    avoidable
                });
            }
        }
    }

    const lost = tricks.filter(t => t.winningPlayer % 2 !== seat % 2);
    const mine = t => t.plays.find(p => p.player === seat).card;
    const costly = [...lost].sort((a, b) => mine(b).value - mine(a).value || b.points - a.points)[0] || null;
    let costlyConcession = null;
    if (costly && mine(costly).value > 0) {
        const lead = costly.plays[0].card.suit;
        const held = tricks.slice(costly.trickNum - 1).map(mine);
        const followers = held.filter(c => c.suit === lead);
        const forced = followers.length === 1 && costly.plays[0].player !== seat;
        costlyConcession = {
            trick: costly,
            trickNum: costly.trickNum,
            card: mine(costly),
            forced,
            leadSuit: lead
        };
    }

    return { bestFeed, costlyConcession, overtakes };
}

function auditAuction(engine, tricks, totals, trumpSuit, viewerSeat) {
    const bidder = engine.highestBidder;
    const bid = engine.currentBid;
    const bidTeam = bidder % 2;
    const score = totals[bidTeam];
    const oppScore = totals[1 - bidTeam];
    const margin = score - bid;
    const made = score >= bid;

    const rawSeq = Array.isArray(engine.biddingHistory)
        ? engine.biddingHistory.filter(b => b && validSeat(b.player) && (b.bid === 'Pass' || (Number.isInteger(Number(b.bid)) && Number(b.bid) >= 16 && Number(b.bid) <= 28)))
        : [];
    const sequence = rawSeq.map(b => ({ player: b.player, bid: b.bid === 'Pass' ? 'Pass' : Number(b.bid) }));

    const passEntries = sequence.filter(b => b.bid === 'Pass').length;
    const numericBids = sequence.filter(b => typeof b.bid === 'number');
    const forcedAllPass = sequence.length === 4 && passEntries === 4;
    const openingBid = numericBids.length > 0 ? numericBids[0].bid : (forcedAllPass ? 16 : bid);
    const raiseCount = Math.max(0, numericBids.length - 1);

    let pair = null;
    if (engine.pairDeclared && engine.lastPairDeclaration && typeof engine.lastPairDeclaration === 'object') {
        const lp = engine.lastPairDeclaration;
        const oldBid = Number.isInteger(lp.oldBid) ? lp.oldBid : bid;
        const newBid = Number.isInteger(lp.newBid) ? lp.newBid : bid;
        const delta = newBid - oldBid;
        const oldMade = score >= oldBid;
        pair = {
            player: validSeat(lp.player) ? lp.player : -1,
            team: lp.team === 1 || lp.team === 2 ? lp.team - 1 : (validSeat(lp.player) ? lp.player % 2 : -1),
            oldBid,
            newBid,
            delta,
            trickNum: Number.isInteger(lp.trickNum) ? lp.trickNum : null,
            suit: VALID_SUITS.includes(lp.suit) ? lp.suit : trumpSuit,
            changedOutcome: oldMade !== made
        };
    }

    // Read Deal 1 strictly if present locally for the viewer (never leak opponents' hidden Deal 1)
    let deal1 = null;
    const d1Seat = validSeat(viewerSeat) ? viewerSeat : null;
    if (d1Seat !== null && Array.isArray(engine.deal1Hands) && Array.isArray(engine.deal1Hands[d1Seat]) && engine.deal1Hands[d1Seat].length === 4) {
        const cards = engine.deal1Hands[d1Seat].filter(c => c && VALID_SUITS.includes(c.suit) && typeof c.value === 'number');
        if (cards.length === 4) {
            const pts = cards.reduce((sum, c) => sum + c.value, 0);
            const trumps = trumpSuit ? cards.filter(c => c.suit === trumpSuit).length : 0;
            const honors = cards.filter(c => c.rank === 'J' || c.rank === '9').length;
            deal1 = { seat: d1Seat, cards, pts, trumps, honors };
        }
    }

    return {
        bidder,
        bid,
        bidTeam,
        target: bid,
        oppTarget: 29 - bid,
        score,
        oppScore,
        margin,
        made,
        forcedAllPass,
        openingBid,
        raiseCount,
        sequence,
        pair,
        deal1
    };
}

function reconstructHandsBeforeTrick(tricks, startIdx) {
    const hands = [[], [], [], []];
    for (let i = startIdx; i < tricks.length; i++) {
        for (const p of tricks[i].plays) {
            hands[p.player].push(p.card);
        }
    }
    return hands;
}

function runExactEndgameDDS(tricks, seat, highestBidder, currentBid) {
    const emptyResult = {
        available: false,
        startTrick: null,
        parTeam1: null,
        parBidder: null,
        actualBidder: null,
        parDelta: null,
        parOutcomeShift: false,
        trickPars: {},
        evaluatedDecisions: [],
        topMistakes: [],
        totalRegret: 0,
        cleanEndgame: false,
        skippedPreReveal: true
    };

    const bidTeam = highestBidder % 2;
    const isPlayer = validSeat(seat);
    const myTeam = isPlayer ? seat % 2 : bidTeam;
    const myTarget = myTeam === bidTeam ? currentBid : 29 - currentBid;
    const overallDeadline = nowMs() + 90;

    // Candidate start: Trick 4 (20 cards) if post-reveal, else first post-reveal trick with <= 16 cards
    const trickPars = {};
    let startTrick = null;
    let parTeam1 = null;
    let skippedPreReveal = false;

    for (let i = 0; i < tricks.length; i++) {
        const t = tricks[i];
        const remainingCards = (8 - i) * 4;
        if (remainingCards > 20) continue;
        if (!t.activeTrump) {
            skippedPreReveal = true;
            continue;
        }
        const trumpIdx = DDS_SUITS.indexOf(t.activeTrump);
        if (trumpIdx < 0) continue;

        const remTime = overallDeadline - nowMs();
        if (remTime <= 4) break;

        const hands = reconstructHandsBeforeTrick(tricks, i);
        const lead = t.plays[0].player;
        const perSolveMs = remainingCards > 16 ? Math.min(24, remTime) : Math.min(20, remTime);
        const maxNodes = remainingCards > 16 ? 32000 : 50000;
        const budget = { deadlineMs: nowMs() + perSolveMs, maxNodes, nodes: 0, aborted: false, nowFn: nowMs };
        const t1Remaining = TwentyEightDDS.solvePar(hands, lead, trumpIdx, true, { exactThreshold: 20, budget });

        if (!budget.aborted && Number.isFinite(t1Remaining)) {
            const t1Before = i > 0 ? tricks[i - 1].t1TotalAfter : 0;
            const totalParT1 = t1Before + t1Remaining;
            trickPars[t.trickNum] = totalParT1;
            if (startTrick === null) {
                startTrick = t.trickNum;
                parTeam1 = totalParT1;
            }
        }
    }

    if (startTrick === null || parTeam1 === null) {
        return { ...emptyResult, skippedPreReveal };
    }

    const finalT1 = tricks[7].t1TotalAfter;
    const parBidder = bidTeam === 0 ? parTeam1 : 28 - parTeam1;
    const actualBidder = bidTeam === 0 ? finalT1 : 28 - finalT1;
    const parDelta = actualBidder - parBidder;
    const parOutcomeShift = (parBidder >= currentBid) !== (actualBidder >= currentBid);

    // Evaluate every post-reveal decision for the analyzed seat within <= 20 cards
    const evaluatedDecisions = [];
    if (isPlayer) {
        for (let i = startTrick - 1; i < tricks.length; i++) {
            const t = tricks[i];
            if (!t.activeTrump) continue;
            const remainingCards = (8 - i) * 4;
            if (remainingCards > 20) continue;
            const trumpIdx = DDS_SUITS.indexOf(t.activeTrump);
            if (trumpIdx < 0) continue;

            const pos = t.plays.findIndex(p => p.player === seat);
            const playsBefore = t.plays.slice(0, pos).map(p => ({ player: p.player, card: p.card }));
            const playedCard = t.plays[pos].card;
            const hands = reconstructHandsBeforeTrick(tricks, i);
            const hand = hands[seat];
            const leadSuit = pos > 0 ? t.plays[0].card.suit : null;
            const required = leadSuit && hand.some(c => c.suit === leadSuit) ? leadSuit :
                (t.revealedBy === seat && hand.some(c => c.suit === t.activeTrump) ? t.activeTrump : null);
            const legalCards = required ? hand.filter(c => c.suit === required) : hand;
            if (legalCards.length < 2) continue;

            const remTime = overallDeadline - nowMs();
            if (remTime <= 4) break;
            const perEvalMs = remainingCards > 16 ? Math.min(26, remTime) : Math.min(22, remTime);
            const maxNodes = remainingCards > 16 ? 35000 : 50000;
            const budget = { deadlineMs: nowMs() + perEvalMs, maxNodes, nodes: 0, aborted: false, nowFn: nowMs };

            const equities = TwentyEightDDS.evaluateMoveEquities(
                hands,
                seat,
                playsBefore,
                trumpIdx,
                true,
                legalCards,
                { exactThreshold: 20, budget }
            );
            if (budget.aborted || !equities || Object.keys(equities).length !== legalCards.length) continue;

            const t1Before = i > 0 ? tricks[i - 1].t1TotalAfter : 0;
            const t2Before = i > 0 ? tricks[i - 1].t2TotalAfter : 0;
            const myBefore = myTeam === 0 ? t1Before : t2Before;

            const entries = legalCards.map(c => {
                const rawT1Rem = equities[cardKey(c)];
                const myRem = myTeam === 0 ? rawT1Rem : ((28 - (t1Before + t2Before)) - rawT1Rem);
                const myTotal = myBefore + myRem;
                return { card: c, key: cardKey(c), myTotal };
            });
            if (entries.some(e => !Number.isFinite(e.myTotal))) continue;

            const playedEntry = entries.find(e => e.key === cardKey(playedCard));
            if (!playedEntry) continue;

            let bestTotal = -Infinity;
            for (const e of entries) {
                if (e.myTotal > bestTotal) bestTotal = e.myTotal;
            }
            const regret = Math.max(0, bestTotal - playedEntry.myTotal);
            const bestCandidates = entries.filter(e => e.myTotal === bestTotal);
            bestCandidates.sort((a, b) => a.card.value - b.card.value || a.card.power - b.card.power);
            const optimalEntry = regret === 0 ? playedEntry : bestCandidates[0];
            const flippedOutcome = playedEntry.myTotal < myTarget && bestTotal >= myTarget;

            const sortedEquities = [...entries]
                .sort((a, b) => b.myTotal - a.myTotal || a.card.power - b.card.power)
                .map(e => ({
                    card: e.card,
                    teamTotal: e.myTotal,
                    regret: Math.max(0, bestTotal - e.myTotal),
                    isPlayed: e.key === playedEntry.key,
                    isOptimal: e.key === optimalEntry.key
                }));

            evaluatedDecisions.push({
                trickNum: t.trickNum,
                seatPos: pos + 1,
                played: playedCard,
                optimal: optimalEntry.card,
                actualTotal: playedEntry.myTotal,
                bestTotal,
                regret,
                flippedOutcome,
                myTarget,
                isExact: true,
                equities: sortedEquities
            });
        }
    }

    const topMistakes = evaluatedDecisions
        .filter(d => d.regret >= 1)
        .sort((a, b) => Number(b.flippedOutcome) - Number(a.flippedOutcome) || b.regret - a.regret || a.trickNum - b.trickNum);
    const totalRegret = evaluatedDecisions.reduce((sum, d) => sum + d.regret, 0);

    return {
        available: true,
        startTrick,
        parTeam1,
        parBidder,
        actualBidder,
        parDelta,
        parOutcomeShift,
        trickPars,
        evaluatedDecisions,
        topMistakes,
        totalRegret,
        cleanEndgame: evaluatedDecisions.length > 0 && topMistakes.length === 0,
        skippedPreReveal
    };
}

function buildVerdict({ isPlayer, made, isBidderTeam, dds, option, partner, support }) {
    if (!isPlayer) {
        return { code: 'spectator', tone: 'neutral' };
    }
    const teamWon = isBidderTeam ? made : !made;
    const topDds = dds.topMistakes[0] || null;
    if (topDds && (topDds.flippedOutcome || topDds.regret >= 3)) {
        return { code: 'costly', tone: 'warn' };
    }
    if (!topDds && option && option.kind === 'take' && option.points >= 3) {
        return { code: 'costly', tone: 'warn' };
    }
    if (topDds || (option && (option.kind === 'take' || option.points - option.trick.points >= 2 || option.trick.points - option.points >= 2))) {
        return { code: 'minor_slip', tone: 'amber' };
    }
    if (dds.cleanEndgame && teamWon && dds.evaluatedDecisions.length >= 2) {
        return { code: 'clutch', tone: 'good' };
    }
    if (dds.cleanEndgame && !option) {
        return { code: 'perfect', tone: 'good' };
    }
    if (teamWon && partner !== null && support >= 3) {
        return { code: 'clutch', tone: 'good' };
    }
    return { code: 'solid', tone: teamWon ? 'good' : 'neutral' };
}

export function analyzeRound(engine, seat) {
    if (!engine || typeof engine !== 'object') return null;
    const { roundTricks: tricks, highestBidder, currentBid, values, power } = engine;
    if (!Array.isArray(tricks) || tricks.length !== 8 || !validSeat(highestBidder)
        || !Number.isInteger(currentBid) || currentBid < 16 || currentBid > 28 || !values || !power) return null;

    const seen = new Set();
    const totals = [0, 0];
    let peak, decisive;
    for (const [i, t] of tricks.entries()) {
        if (t?.trickNum !== i + 1 || !Array.isArray(t.plays) || t.plays.length !== 4 ||
            !validSeat(t.winningPlayer) || new Set(t.plays.map(p => p?.player)).size !== 4) return null;
        let sum = 0;
        for (const play of t.plays) {
            const c = play?.card;
            if (!validSeat(play?.player) || !c || !VALID_SUITS.includes(c.suit) ||
                typeof c.rank !== 'string' || !Object.hasOwn(values, c.rank) || c.value !== values[c.rank] || c.power !== power[c.rank]) return null;
            seen.add(c.rank + c.suit);
            sum += c.value;
        }
        if (sum !== t.points) return null;
        const team = t.winningPlayer % 2;
        totals[team] += sum;
        const target = team === highestBidder % 2 ? currentBid : 29 - currentBid;
        if (!decisive && totals[team] >= target) decisive = t;
        if (!peak || sum > peak.points) peak = t;
    }
    if (seen.size !== 32 || totals[0] !== engine.t1TrickPts || totals[1] !== engine.t2TrickPts) return null;

    const isPlayer = validSeat(seat);
    const options = isPlayer ? tricks.flatMap((t, i) => lastPlayOptions(t, tricks.slice(i + 1), seat)) : [];
    const gain = o => o.kind === 'take' ? o.points : Math.abs(o.points - o.trick.points);
    options.sort((a, b) => gain(b) - gain(a) || a.card.power - b.card.power);
    const option = options[0];

    const partner = isPlayer ? (seat + 2) % 4 : null;
    const support = isPlayer
        ? tricks.filter(t => t.winningPlayer === partner).reduce((n, t) => n + t.plays.find(p => p.player === seat).card.value, 0)
        : 0;
    const partnerSupport = isPlayer
        ? tricks.filter(t => t.winningPlayer === seat).reduce((n, t) => n + t.plays.find(p => p.player === partner).card.value, 0)
        : 0;

    const honors = auditHonors(tricks);
    const trumpAudit = auditTrump(tricks, highestBidder, engine.trumpSuit);
    const auction = auditAuction(engine, tricks, totals, trumpAudit.suit, seat);
    const seatStats = auditSeatStats(tricks);
    const playPatterns = auditPlayPatterns(tricks, seat, partner);
    const dds = runExactEndgameDDS(tricks, seat, highestBidder, currentBid);

    // Build enriched trick-by-trick ledger with pace & DDS markers
    const ddsByTrick = new Map(dds.evaluatedDecisions.map(d => [d.trickNum, d]));
    const optByTrick = new Map();
    for (const o of options) {
        if (!optByTrick.has(o.trick.trickNum)) optByTrick.set(o.trick.trickNum, o);
    }

    const bidTeam = highestBidder % 2;
    const trickLedger = tricks.map(t => {
        const winPlay = t.plays.find(p => p.player === t.winningPlayer);
        const bidderAfter = bidTeam === 0 ? t.t1TotalAfter : t.t2TotalAfter;
        const paceTarget = Math.round(((currentBid * t.trickNum) / 8) * 10) / 10;
        const ddsDecision = ddsByTrick.get(t.trickNum) || null;
        const opt = optByTrick.get(t.trickNum) || null;
        const parT1 = dds.trickPars[t.trickNum];
        const ddsParBidderAfter = parT1 !== undefined ? (bidTeam === 0 ? parT1 : 28 - parT1) : null;
        return {
            trickNum: t.trickNum,
            leader: t.plays[0].player,
            winningPlayer: t.winningPlayer,
            winningTeam: t.winningPlayer % 2,
            winningCard: winPlay.card,
            points: t.points,
            activeTrump: t.activeTrump,
            revealedBy: t.revealedBy,
            isTrumpWin: Boolean(t.activeTrump && winPlay.card.suit === t.activeTrump),
            isTrumpCut: isTrumpCut(t),
            isDecisive: Boolean(decisive && decisive.trickNum === t.trickNum),
            isPeak: Boolean(peak && peak.trickNum === t.trickNum),
            isRevealTrick: trumpAudit.revealedTrick === t.trickNum && !trumpAudit.wasAutoEnd,
            isPairTrick: Boolean(auction.pair && auction.pair.trickNum === t.trickNum),
            t1After: t.t1TotalAfter,
            t2After: t.t2TotalAfter,
            bidderAfter,
            paceTarget,
            paceDelta: Math.round((bidderAfter - paceTarget) * 10) / 10,
            ddsParBidderAfter,
            plays: t.plays,
            ddsDecision,
            option: ddsDecision ? null : opt
        };
    });

    const combinedTricks = isPlayer ? seatStats[seat].tricksWon + seatStats[partner].tricksWon : 0;
    const partnerTricksWon = isPlayer ? seatStats[partner].tricksWon : 0;
    const overtookPartnerCount = isPlayer ? seatStats[seat].overtookPartner : 0;
    const avoidableOvertakes = playPatterns.overtakes.filter(o => o.avoidable);

    const partnership = {
        partner,
        partnerTricksWon,
        supportPts: support,
        partnerSupportPts: partnerSupport,
        combinedTricks,
        overtookPartnerCount,
        avoidableOvertakes
    };

    // Select single highest-impact verified coaching moment
    let bestDecision = null;
    if (dds.topMistakes.length > 0) {
        bestDecision = { source: 'dds', data: dds.topMistakes[0] };
    } else if (options.some(o => !ddsByTrick.has(o.trick.trickNum))) {
        // A short-term gain can conflict with the best result over the rest of the hand.
        const immediate = options.find(o => !ddsByTrick.has(o.trick.trickNum));
        bestDecision = { source: 'last_play', data: immediate };
    } else if (playPatterns.costlyConcession) {
        bestDecision = { source: 'concession', data: playPatterns.costlyConcession };
    } else if (avoidableOvertakes.length > 0) {
        bestDecision = { source: 'overtake', data: avoidableOvertakes[0] };
    }

    const verdict = buildVerdict({
        isPlayer,
        made: auction.made,
        isBidderTeam: isPlayer ? seat % 2 === bidTeam : false,
        dds,
        option,
        partner,
        support
    });

    return {
        // Preserved backward-compatible properties (used by tests/bots.test.mjs)
        tricks,
        peak,
        decisive,
        totals,
        support,
        option,
        partner,
        // Deep tactical analysis properties
        seat: isPlayer ? seat : 99,
        options,
        honors,
        trumpAudit,
        auction,
        seatStats,
        playPatterns,
        dds,
        trickLedger,
        partnership,
        bestDecision,
        verdict
    };
}

export function formatRoundSummaryText(report, names, lang = 'en') {
    if (!report) return '';
    const hi = lang === 'hi';
    const name = n => (Array.isArray(names) && names[n] ? String(names[n]) : `P${n}`);
    const card = c => `${c.rank}${c.suit}`;
    const { auction, trumpAudit, honors, dds, decisive, bestDecision } = report;
    const lines = [];
    lines.push(hi ? 'अट्ठाईस (28) — राउंड विश्लेषण' : 'Twenty-Eight (28) — Round Analysis');
    lines.push(`${hi ? 'बोली' : 'Contract'}: ${name(auction.bidder)} · ${auction.score}/${auction.bid} (${auction.made ? (hi ? 'पूरा' : 'Made') : (hi ? 'अधूरा' : 'Broken')})`);
    if (trumpAudit.suit) {
        const rev = trumpAudit.wasAutoEnd
            ? (hi ? 'अंत तक गुप्त' : 'Hidden all round')
            : `${hi ? 'चाल' : 'Trick'} ${trumpAudit.revealedTrick} (${name(trumpAudit.revealedBy)})`;
        lines.push(`${hi ? 'हुकुम' : 'Trump'}: ${trumpAudit.suit} · ${rev}`);
    }
    lines.push(`${hi ? 'सम्मान पत्ते' : 'Honors'}: T1 ${honors.t1Jacks}J/${honors.t1Nines}9 (${honors.t1HonorPts}p) · T2 ${honors.t2Jacks}J/${honors.t2Nines}9 (${honors.t2HonorPts}p)`);
    if (decisive) {
        lines.push(`${hi ? 'निर्णायक चाल' : 'Decisive'}: #${decisive.trickNum} (${name(decisive.winningPlayer)} +${decisive.points})`);
    }
    if (dds.available) {
        lines.push(`DDS ${hi ? 'एंडगेम पार' : 'Endgame Par'} (T${dds.startTrick}+): ${dds.actualBidder} vs ${dds.parBidder} (${dds.parDelta >= 0 ? '+' : ''}${dds.parDelta})`);
    }
    if (bestDecision?.source === 'dds') {
        const d = bestDecision.data;
        lines.push(`${hi ? 'मुख्य सुधार' : 'Key play'} (T${d.trickNum}): ${card(d.played)} -> ${card(d.optimal)} (−${d.regret} pts)`);
    } else if (bestDecision?.source === 'last_play') {
        const o = bestDecision.data;
        lines.push(`${hi ? 'आखिरी चाल विकल्प' : 'Last-to-play'} (T${o.trick.trickNum}): ${card(o.played)} -> ${card(o.card)}`);
    }
    return lines.join('\n');
}
