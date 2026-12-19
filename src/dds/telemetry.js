/**
 * telemetry.js - Post-Round Game Analysis & Telemetry Engine
 * Calculates par points, Expected Contract Equity (ECE), move regret, partner synergy, and swing moments.
 */
import { TwentyEightDDS, DDS_SUITS } from './TwentyEightDDS.js';

export function calculateRoundTelemetry(engine, humanSeat = 0, currentLang = 'en') {
    if (!engine) return null;

    let bidTeam = (engine.highestBidder === 0 || engine.highestBidder === 2) ? 1 : 2;
    let isDeclarer = (engine.highestBidder === 0);
    let currentBid = (typeof engine.currentBid === 'number' && Number.isFinite(engine.currentBid)) ? engine.currentBid : 16;
    let team1Target = (bidTeam === 1) ? currentBid : (29 - currentBid);
    let hSeat = (humanSeat !== undefined && humanSeat !== 99 && humanSeat >= 0 && humanSeat < 4) ? humanSeat : 0;
    let isHumanTeam1 = (hSeat === 0 || hSeat === 2);
    let isHumanBidWinner = (engine.highestBidder === hSeat);
    let trumpIdx = DDS_SUITS.indexOf(engine.trumpSuit);
    let isHi = (currentLang === 'hi');

    // 1. Initial Deal & Double-Dummy Par Points (P_par)
    let initialHands = (engine.trickSnapshots && engine.trickSnapshots[0] && engine.trickSnapshots[0].hands)
        ? engine.trickSnapshots[0].hands
        : (engine.deal1Hands && engine.deal2Hands ? [
            [...(engine.deal1Hands[0]||[]), ...(engine.deal2Hands[0]||[])],
            [...(engine.deal1Hands[1]||[]), ...(engine.deal2Hands[1]||[])],
            [...(engine.deal1Hands[2]||[]), ...(engine.deal2Hands[2]||[])],
            [...(engine.deal1Hands[3]||[]), ...(engine.deal2Hands[3]||[])]
          ] : null);

    let parPoints = 16;
    if (initialHands && initialHands.length === 4 && trumpIdx >= 0) {
        try {
            let initLead = (engine.roundTricks && engine.roundTricks[0] && typeof engine.roundTricks[0].leader === 'number')
                ? engine.roundTricks[0].leader : 0;
            let rawPar = TwentyEightDDS.solvePar(initialHands, initLead, trumpIdx, true);
            if (Number.isFinite(rawPar)) parPoints = Math.round(rawPar);
        } catch (e) {
            console.warn("DDS solvePar fallback:", e);
        }
    }

    // 2. Expected Contract Equity (ECE) & Multi-Trick Rollback Regret
    let paceGraph = [];
    let maxRegret = 0;
    let bestInflectionTrick = 0;
    let bestCardPlayed = null;
    let bestOptimalCard = null;
    let bestInflectionDetail = "";
    let prevECE = 0;

    const roundTricks = engine.roundTricks || [];
    for (let i = 0; i < roundTricks.length; i++) {
        let t = roundTricks[i];
        let snap = (engine.trickSnapshots && engine.trickSnapshots[i]) ? engine.trickSnapshots[i] : null;
        let trickNum = t.trickNum || (i + 1);

        let t1PtsSoFar = Number.isFinite(t.t1TotalAfter) ? t.t1TotalAfter : 0;
        let t2PtsSoFar = Number.isFinite(t.t2TotalAfter) ? t.t2TotalAfter : 0;
        let totalPts = t1PtsSoFar + t2PtsSoFar;
        let remainingPar = 0;
        let nextSnap = (engine.trickSnapshots && engine.trickSnapshots[i + 1]) ? engine.trickSnapshots[i + 1] : null;
        if (i < roundTricks.length - 1) {
            if (nextSnap && nextSnap.hands && trumpIdx >= 0) {
                try {
                    let nextLead = (t.winningPlayer !== undefined) ? t.winningPlayer : (t.plays && t.plays[0] ? t.plays[0].player : 0);
                    let rawRem = TwentyEightDDS.solvePar(nextSnap.hands, nextLead, trumpIdx, engine.trumpRevealed);
                    remainingPar = Number.isFinite(rawRem) ? rawRem : 0;
                } catch (e) {
                    remainingPar = Math.max(0, 28 - totalPts) * (totalPts > 0 ? (t1PtsSoFar / totalPts) : 0.5);
                }
            } else {
                remainingPar = Math.max(0, 28 - totalPts) * (totalPts > 0 ? (t1PtsSoFar / totalPts) : 0.5);
            }
        }
        let currentECE = Math.max(-28, Math.min(28, (t1PtsSoFar + remainingPar) - team1Target));
        let deltaECE = currentECE - prevECE;
        prevECE = currentECE;

        let legacyPace = t1PtsSoFar - (team1Target * (totalPts / 28.0));

        paceGraph.push({
            trickNum: trickNum,
            ece: Math.round(currentECE * 10) / 10,
            paceDelta: Math.round(legacyPace * 10) / 10,
            deltaChange: Math.round(deltaECE * 10) / 10,
            pointsInTrick: t.points || 0,
            winningTeam: t.winningTeam
        });

        // Multi-Trick Regret Evaluation for Human Player
        if (snap && snap.hands && Array.isArray(snap.hands[hSeat]) && trumpIdx >= 0) {
            let humanHandAtTrick = snap.hands[hSeat].filter(Boolean);
            let humanPlay = t.plays ? t.plays.find(p => p && p.player === hSeat) : null;
            let cardPlayedStr = humanPlay && humanPlay.card ? `${humanPlay.card.rank}${humanPlay.card.suit}` : null;

            if (cardPlayedStr && humanHandAtTrick.length > 1) {
                let leadSuit = (t.plays && t.plays.length > 0 && t.plays[0] && t.plays[0].card) ? t.plays[0].card.suit : null;
                let legalCards = humanHandAtTrick;
                if (leadSuit && humanHandAtTrick.some(c => c.suit === leadSuit)) {
                    legalCards = humanHandAtTrick.filter(c => c.suit === leadSuit);
                }

                if (legalCards.length > 1) {
                    try {
                        let playsBeforeHuman = [];
                        if (t.plays) {
                            for (let p of t.plays) {
                                if (!p || !p.card) continue;
                                if (p.player === hSeat) break;
                                playsBeforeHuman.push({ player: p.player, card: p.card });
                            }
                        }
                        let equities = TwentyEightDDS.evaluateMoveEquities(
                            snap.hands,
                            hSeat,
                            playsBeforeHuman,
                            trumpIdx,
                            engine.trumpRevealed,
                            legalCards
                        );

                        const toHumanVal = (v) => isHumanTeam1 ? v : (28 - v);
                        let playedVal = (equities[cardPlayedStr] !== undefined && Number.isFinite(equities[cardPlayedStr]))
                            ? toHumanVal(equities[cardPlayedStr])
                            : -Infinity;
                        let maxVal = -Infinity;
                        let optCard = cardPlayedStr;

                        for (let cKey in equities) {
                            if (!Number.isFinite(equities[cKey])) continue;
                            let hv = toHumanVal(equities[cKey]);
                            if (hv > maxVal) {
                                maxVal = hv;
                                optCard = cKey;
                            }
                        }

                        let trickRegret = (maxVal > -Infinity && playedVal > -Infinity) ? (maxVal - playedVal) : 0;
                        if (trickRegret > maxRegret) {
                            maxRegret = trickRegret;
                            bestInflectionTrick = trickNum;
                            bestCardPlayed = cardPlayedStr;
                            bestOptimalCard = optCard;
                        }
                    } catch (e) {
                        console.warn("DDS regret eval error:", e);
                    }
                }
            }
        }
    }

    // Fallback / Alignment for Turning Point
    let trickBlunder = engine.humanBlunders && engine.humanBlunders.length > 0 ? engine.humanBlunders[0] : null;
    if (maxRegret <= 0.5) {
        if (trickBlunder) {
            bestInflectionTrick = trickBlunder.trickNum || 1;
            bestCardPlayed = trickBlunder.cardPlayed || null;
            bestOptimalCard = trickBlunder.optimalCard || bestCardPlayed;
        } else if (roundTricks.length > 0) {
            let decisive = roundTricks[0];
            let bestScore = -1;
            for (let t of roundTricks) {
                let hasHonor = (t.plays || []).some(p => p && p.card && (p.card.rank === 'J' || p.card.rank === '9'));
                let sc = (t.points || 0) * 10 + (hasHonor ? 1 : 0);
                if (sc > bestScore) {
                    bestScore = sc;
                    decisive = t;
                }
            }
            bestInflectionTrick = decisive.trickNum || (roundTricks.indexOf(decisive) + 1);
            let hp = (decisive.plays || []).find(p => p && p.player === hSeat);
            bestCardPlayed = (hp && hp.card) ? `${hp.card.rank}${hp.card.suit}` : null;
            bestOptimalCard = bestCardPlayed;
        }
    } else if (engine.roundEventLog && engine.roundEventLog.swingMoments && engine.roundEventLog.swingMoments.length === 0 && bestCardPlayed) {
        engine.roundEventLog.swingMoments.push({
            trickNum: bestInflectionTrick,
            player: hSeat,
            cardPlayed: bestCardPlayed,
            optimalCard: bestOptimalCard,
            regret: Math.max(0, Math.round(maxRegret * 10) / 10)
        });
    }

    let dropPct = maxRegret > 0.5
        ? Math.min(65, Math.max(15, Math.round((maxRegret / Math.max(1, team1Target || 16)) * 100)))
        : 0;
    let winProbDropStr = dropPct > 0 ? `-${dropPct}%` : `0%`;

    // Partner Synergy calculation
    let partnerSeat = (hSeat + 2) % 4;
    let smearsGiftingPoints = 0;
    let totalSmearsOpportunities = 0;
    for (let t of roundTricks) {
        if (t.winningPlayer === hSeat && t.plays) {
            let pPlay = t.plays.find(p => p.player === partnerSeat);
            if (pPlay && pPlay.card) {
                totalSmearsOpportunities++;
                let pts = (pPlay.card.rank === 'J' ? 3 : (pPlay.card.rank === '9' ? 2 : ((pPlay.card.rank === 'A' || pPlay.card.rank === '10') ? 1 : 0)));
                if (pts > 0) smearsGiftingPoints += pts;
            }
        }
    }
    let partnerSynergyScore = totalSmearsOpportunities > 0 
        ? Math.min(95, Math.max(45, Math.round(50 + (smearsGiftingPoints * 12))))
        : (engine.roundSuccess ? 82 : 60);

    return {
        overallGrade: (maxRegret <= 0.5 && engine.roundSuccess) ? 'A+' : (engine.roundSuccess ? 'A-' : (maxRegret > 2.0 ? 'C-' : 'B')),
        parPoints,
        paceGraph,
        turning_point: {
            trickNumber: bestInflectionTrick,
            cardPlayed: bestCardPlayed,
            optimalCard: bestOptimalCard,
            paceDrop: winProbDropStr,
            pointRegret: Math.max(0, Math.round(maxRegret * 10) / 10)
        },
        partner_synergy: {
            score: partnerSynergyScore,
            note: isHi ? `साझेदार के साथ तालमेल: ${partnerSynergyScore}%` : `Partner Cohesion: ${partnerSynergyScore}%`
        },
        event_log: engine.roundEventLog || null
    };
}
