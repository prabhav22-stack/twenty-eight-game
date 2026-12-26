/**
 * TwentyEightDDS - Bitmask-based Minimax Double-Dummy Solver
 * Evaluates par contracts, trick equities, and optimal card lines.
 */
export const DDS_SUITS = ['♠', '♥', '♣', '♦'];
export const DDS_RANKS = ['J', '9', 'A', '10', 'K', 'Q', '8', '7'];
export const DDS_RANK_VALUES = [3, 2, 1, 1, 0, 0, 0, 0];
export const DDS_RANK_POWERS = [8, 7, 6, 5, 4, 3, 2, 1];
export const DDS_SUIT_MASKS = [
    0x000000FF,
    0x0000FF00,
    0x00FF0000,
    (0xFF000000 | 0)
];

export class TwentyEightDDS {
    static cardToId(card) {
        if (!card) return -1;
        const s = DDS_SUITS.indexOf(card.suit);
        const r = DDS_RANKS.indexOf(card.rank);
        if (s === -1 || r === -1) return -1;
        return (s << 3) | r;
    }

    static idToCard(id) {
        if (id < 0 || id > 31) return null;
        const s = id >> 3;
        const r = id & 7;
        return {
            suit: DDS_SUITS[s],
            rank: DDS_RANKS[r],
            value: DDS_RANK_VALUES[r],
            power: DDS_RANK_POWERS[r]
        };
    }

    static handToBitmask(cards) {
        let mask = 0;
        if (!cards) return mask;
        for (let c of cards) {
            const id = (typeof c === 'number') ? c : TwentyEightDDS.cardToId(c);
            if (id >= 0 && id < 32) mask |= (1 << id);
        }
        return mask >>> 0;
    }

    static getLegalMovesMask(handMask, leadSuitIdx) {
        if (leadSuitIdx < 0 || leadSuitIdx > 3) return handMask;
        const suitMask = DDS_SUIT_MASKS[leadSuitIdx];
        const inSuit = handMask & suitMask;
        return (inSuit !== 0) ? inSuit : handMask;
    }

    static getCardIdsFromMask(mask) {
        const ids = [];
        let m = mask;
        while (m !== 0) {
            const lowest = m & (-m);
            const id = 31 - Math.clz32(lowest);
            ids.push(id);
            m ^= lowest;
        }
        return ids;
    }

    static evalTrickWinner(trickPlays, trumpSuitIdx, trumpRevealed, trickLen = trickPlays.length) {
        let winPlay = trickPlays[0];
        let winCardId = winPlay.cardId;
        let winSuit = winCardId >> 3;
        let winPower = DDS_RANK_POWERS[winCardId & 7];
        let leadSuit = winSuit;
        let winIsTrump = trumpRevealed && (trumpSuitIdx >= 0) && (winSuit === trumpSuitIdx);

        for (let i = 1; i < trickLen; i++) {
            const play = trickPlays[i];
            const cid = play.cardId;
            const suit = cid >> 3;
            const power = DDS_RANK_POWERS[cid & 7];
            const isTrump = trumpRevealed && (trumpSuitIdx >= 0) && (suit === trumpSuitIdx);

            if (isTrump && !winIsTrump) {
                winPlay = play;
                winCardId = cid;
                winSuit = suit;
                winPower = power;
                winIsTrump = true;
            } else if (isTrump && winIsTrump) {
                if (power > winPower) {
                    winPlay = play;
                    winCardId = cid;
                    winPower = power;
                }
            } else if (!winIsTrump && suit === leadSuit) {
                if (power > winPower) {
                    winPlay = play;
                    winCardId = cid;
                    winPower = power;
                }
            }
        }
        return winPlay;
    }

    static fastRollout(handsBitmask, startPlayer, trumpSuitIdx, trumpRevealed) {
        const hands = new Uint32Array(handsBitmask);
        let turn = startPlayer;
        let t1Pts = 0;
        const trick = [
            { player: 0, cardId: 0 },
            { player: 0, cardId: 0 },
            { player: 0, cardId: 0 },
            { player: 0, cardId: 0 }
        ];

        while (hands[0] !== 0 || hands[1] !== 0 || hands[2] !== 0 || hands[3] !== 0) {
            let leadSuitIdx = -1;
            let trickLen = 0;

            for (let seat = 0; seat < 4; seat++) {
                const player = (turn + seat) & 3;
                const legalMask = TwentyEightDDS.getLegalMovesMask(hands[player], leadSuitIdx);
                if (legalMask === 0) continue;

                // Count set bits and pick a random one with zero array allocations
                let count = 0;
                let m = legalMask;
                while (m !== 0) { count++; m &= (m - 1); }
                let pickIdx = count > 1 ? Math.floor(Math.random() * count) : 0;
                let chosenId = 0;
                m = legalMask;
                while (m !== 0) {
                    const lowest = m & (-m);
                    if (pickIdx === 0) {
                        chosenId = 31 - Math.clz32(lowest);
                        break;
                    }
                    pickIdx--;
                    m ^= lowest;
                }

                hands[player] ^= (1 << chosenId);
                trick[trickLen].player = player;
                trick[trickLen].cardId = chosenId;
                trickLen++;
                if (seat === 0) leadSuitIdx = chosenId >> 3;
            }

            if (trickLen === 4) {
                const winPlay = TwentyEightDDS.evalTrickWinner(trick, trumpSuitIdx, trumpRevealed, 4);
                const pts =
                    DDS_RANK_VALUES[trick[0].cardId & 7] +
                    DDS_RANK_VALUES[trick[1].cardId & 7] +
                    DDS_RANK_VALUES[trick[2].cardId & 7] +
                    DDS_RANK_VALUES[trick[3].cardId & 7];
                if (winPlay.player === 0 || winPlay.player === 2) t1Pts += pts;
                turn = winPlay.player;
            } else {
                break;
            }
        }
        return t1Pts;
    }

    static solveBuf(hands, turnPlayer, trickBuf, trickLen, trumpSuitIdx, trumpRevealed, alpha, beta, tt, depth = 0, budget = null) {
        if (budget) {
            if (budget.aborted) return 0;
            budget.nodes = (budget.nodes || 0) + 1;
            if ((budget.maxNodes && budget.nodes > budget.maxNodes) ||
                ((budget.nodes & 1023) === 0 && budget.deadlineMs && budget.nowFn && budget.nowFn() >= budget.deadlineMs)) {
                budget.aborted = true;
                return 0;
            }
        }
        if (hands[0] === 0 && hands[1] === 0 && hands[2] === 0 && hands[3] === 0 && trickLen === 0) {
            return 0;
        }

        const alphaOrig = alpha;
        const betaOrig = beta;

        let trickKey = 0;
        for (let i = 0; i < trickLen; i++) {
            trickKey = (trickKey << 8) | (trickBuf[i].player << 5) | (trickBuf[i].cardId & 31);
        }
        const ttKey = `${hands[0] >>> 0},${hands[1] >>> 0},${hands[2] >>> 0},${hands[3] >>> 0},${turnPlayer},${trickLen},${trickKey >>> 0},${trumpRevealed ? 1 : 0},${trumpSuitIdx}`;
        if (tt) {
            const entry = tt.get(ttKey);
            if (entry !== undefined) {
                if (entry.flag === 0) return entry.val; // EXACT
                if (entry.flag === 1 && entry.val > alpha) alpha = entry.val; // LOWER
                else if (entry.flag === 2 && entry.val < beta) beta = entry.val; // UPPER
                if (alpha >= beta) return entry.val;
            }
        }

        const isTeam1 = (turnPlayer === 0 || turnPlayer === 2);
        const leadSuitIdx = (trickLen > 0) ? (trickBuf[0].cardId >> 3) : -1;
        const legalMask = TwentyEightDDS.getLegalMovesMask(hands[turnPlayer], leadSuitIdx);
        const legalIds = TwentyEightDDS.getCardIdsFromMask(legalMask);

        if (legalIds.length === 0) return 0;

        if (legalIds.length > 1) {
            legalIds.sort((a, b) => {
                const vA = DDS_RANK_VALUES[a & 7];
                const vB = DDS_RANK_VALUES[b & 7];
                if (vA !== vB) return isTeam1 ? (vB - vA) : (vA - vB);
                const pA = DDS_RANK_POWERS[a & 7];
                const pB = DDS_RANK_POWERS[b & 7];
                return isTeam1 ? (pB - pA) : (pA - pB);
            });
        }

        let bestVal = isTeam1 ? -Infinity : Infinity;
        const slot = trickBuf[trickLen];

        for (let k = 0; k < legalIds.length; k++) {
            const cid = legalIds[k];
            hands[turnPlayer] ^= (1 << cid);
            slot.player = turnPlayer;
            slot.cardId = cid;
            const nextLen = trickLen + 1;
            let score = 0;

            if (nextLen === 4) {
                const winnerPlay = TwentyEightDDS.evalTrickWinner(trickBuf, trumpSuitIdx, trumpRevealed, 4);
                const trickPts =
                    DDS_RANK_VALUES[trickBuf[0].cardId & 7] +
                    DDS_RANK_VALUES[trickBuf[1].cardId & 7] +
                    DDS_RANK_VALUES[trickBuf[2].cardId & 7] +
                    DDS_RANK_VALUES[trickBuf[3].cardId & 7];
                const ptsForTeam1 = (winnerPlay.player === 0 || winnerPlay.player === 2) ? trickPts : 0;

                // Save and restore 4-slot trick state is unnecessary because recursive calls write from index 0
                // and overwrite all 4 slots? Wait: save trickBuf before recursing at index 0!
                const p0 = trickBuf[0].player, c0 = trickBuf[0].cardId;
                const p1 = trickBuf[1].player, c1 = trickBuf[1].cardId;
                const p2 = trickBuf[2].player, c2 = trickBuf[2].cardId;
                const p3 = trickBuf[3].player, c3 = trickBuf[3].cardId;

                const restScore = TwentyEightDDS.solveBuf(
                    hands,
                    winnerPlay.player,
                    trickBuf,
                    0,
                    trumpSuitIdx,
                    trumpRevealed,
                    alpha - ptsForTeam1,
                    beta - ptsForTeam1,
                    tt,
                    depth + 1,
                    budget
                );

                trickBuf[0].player = p0; trickBuf[0].cardId = c0;
                trickBuf[1].player = p1; trickBuf[1].cardId = c1;
                trickBuf[2].player = p2; trickBuf[2].cardId = c2;
                trickBuf[3].player = p3; trickBuf[3].cardId = c3;

                if (budget && budget.aborted) {
                    hands[turnPlayer] |= (1 << cid);
                    return 0;
                }
                score = ptsForTeam1 + restScore;
            } else {
                const nextPlayer = (turnPlayer + 1) & 3;
                score = TwentyEightDDS.solveBuf(
                    hands,
                    nextPlayer,
                    trickBuf,
                    nextLen,
                    trumpSuitIdx,
                    trumpRevealed,
                    alpha,
                    beta,
                    tt,
                    depth + 1,
                    budget
                );
                if (budget && budget.aborted) {
                    hands[turnPlayer] |= (1 << cid);
                    return 0;
                }
            }

            hands[turnPlayer] |= (1 << cid);

            if (isTeam1) {
                if (score > bestVal) bestVal = score;
                if (score > alpha) alpha = score;
            } else {
                if (score < bestVal) bestVal = score;
                if (score < beta) beta = score;
            }

            if (beta <= alpha) {
                break;
            }
        }

        if (!(budget && budget.aborted) && tt && tt.size < 100000) {
            let flag = 0; // EXACT
            if (bestVal <= alphaOrig) flag = 2; // UPPER bound (fail-low)
            else if (bestVal >= betaOrig) flag = 1; // LOWER bound (fail-high)
            tt.set(ttKey, { val: bestVal, flag });
        }
        return bestVal;
    }

    static solve(hands, turnPlayer, currentTrick, trumpSuitIdx, trumpRevealed, alpha, beta, tt, depth = 0) {
        const trickBuf = [
            { player: 0, cardId: 0 },
            { player: 0, cardId: 0 },
            { player: 0, cardId: 0 },
            { player: 0, cardId: 0 }
        ];
        const trickLen = currentTrick ? Math.min(4, currentTrick.length) : 0;
        for (let i = 0; i < trickLen; i++) {
            trickBuf[i].player = currentTrick[i].player;
            trickBuf[i].cardId = currentTrick[i].cardId;
        }
        return TwentyEightDDS.solveBuf(hands, turnPlayer, trickBuf, trickLen, trumpSuitIdx, trumpRevealed, alpha, beta, tt, depth);
    }

    static evaluateMoveEquities(handsArray, turnPlayer, currentTrickCards, trumpSuitIdx, trumpRevealed, candidateCards, options = null) {
        if (!handsArray || handsArray.length < 4) return {};
        if (typeof turnPlayer !== 'number' || turnPlayer < 0 || turnPlayer > 3) return {};

        const exactThreshold = (options && typeof options.exactThreshold === 'number') ? options.exactThreshold : 16;
        const rolloutSamples = (options && typeof options.rolloutSamples === 'number') ? Math.max(1, options.rolloutSamples) : 32;
        const budget = (options && options.budget && typeof options.budget === 'object') ? options.budget : null;

        const hands = new Uint32Array(4);
        let totalCards = 0;
        for (let i = 0; i < 4; i++) {
            hands[i] = (typeof handsArray[i] === 'number') ? handsArray[i] : TwentyEightDDS.handToBitmask(handsArray[i]);
            let m = hands[i];
            while (m !== 0) { totalCards++; m &= (m - 1); }
        }

        const currentTrick = (currentTrickCards || [])
            .filter(tc => tc && tc.player >= 0 && tc.player < 4 && tc.card !== undefined && tc.card !== null)
            .map(tc => ({
                player: tc.player,
                cardId: (typeof tc.card === 'number') ? tc.card : TwentyEightDDS.cardToId(tc.card)
            }))
            .filter(tc => tc.cardId >= 0 && tc.cardId < 32);

        if (currentTrick.length >= 4) return {};

        const equities = {};
        const leadSuitIdx = (currentTrick.length > 0) ? (currentTrick[0].cardId >> 3) : -1;
        const legalMask = TwentyEightDDS.getLegalMovesMask(hands[turnPlayer], leadSuitIdx);
        const legalIds = TwentyEightDDS.getCardIdsFromMask(legalMask);

        const cardsToTest = candidateCards
            ? candidateCards
                .map(c => (typeof c === 'number' ? c : TwentyEightDDS.cardToId(c)))
                .filter(id => id >= 0 && id < 32 && ((legalMask & (1 << id)) !== 0))
            : legalIds;

        if (totalCards <= exactThreshold) {
            const tt = new Map();
            const trickBuf = [
                { player: 0, cardId: 0 },
                { player: 0, cardId: 0 },
                { player: 0, cardId: 0 },
                { player: 0, cardId: 0 }
            ];
            for (const cid of cardsToTest) {
                for (let i = 0; i < currentTrick.length; i++) {
                    trickBuf[i].player = currentTrick[i].player;
                    trickBuf[i].cardId = currentTrick[i].cardId;
                }
                hands[turnPlayer] ^= (1 << cid);
                trickBuf[currentTrick.length].player = turnPlayer;
                trickBuf[currentTrick.length].cardId = cid;
                const nextLen = currentTrick.length + 1;
                let score = 0;

                if (nextLen === 4) {
                    const winnerPlay = TwentyEightDDS.evalTrickWinner(trickBuf, trumpSuitIdx, trumpRevealed, 4);
                    const trickPts =
                        DDS_RANK_VALUES[trickBuf[0].cardId & 7] +
                        DDS_RANK_VALUES[trickBuf[1].cardId & 7] +
                        DDS_RANK_VALUES[trickBuf[2].cardId & 7] +
                        DDS_RANK_VALUES[trickBuf[3].cardId & 7];
                    const ptsForTeam1 = (winnerPlay.player === 0 || winnerPlay.player === 2) ? trickPts : 0;

                    score = ptsForTeam1 + TwentyEightDDS.solveBuf(
                        hands,
                        winnerPlay.player,
                        trickBuf,
                        0,
                        trumpSuitIdx,
                        trumpRevealed,
                        -Infinity,
                        Infinity,
                        tt,
                        0,
                        budget
                    );
                } else {
                    const nextPlayer = (turnPlayer + 1) & 3;
                    score = TwentyEightDDS.solveBuf(
                        hands,
                        nextPlayer,
                        trickBuf,
                        nextLen,
                        trumpSuitIdx,
                        trumpRevealed,
                        -Infinity,
                        Infinity,
                        tt,
                        0,
                        budget
                    );
                }

                hands[turnPlayer] |= (1 << cid);
                if (budget && budget.aborted) return {};
                const cardObj = TwentyEightDDS.idToCard(cid);
                equities[`${cardObj.rank}${cardObj.suit}`] = score;
            }
        } else {
            const numSamples = rolloutSamples;
            for (const cid of cardsToTest) {
                hands[turnPlayer] ^= (1 << cid);
                const nextTrick = currentTrick.concat([{ player: turnPlayer, cardId: cid }]);
                let totalPts = 0;

                for (let s = 0; s < numSamples; s++) {
                    let sTrickPts = 0;
                    let nextPlayer = (turnPlayer + 1) & 3;
                    if (nextTrick.length === 4) {
                        const win = TwentyEightDDS.evalTrickWinner(nextTrick, trumpSuitIdx, trumpRevealed);
                        let pts = 0;
                        for (let p of nextTrick) pts += DDS_RANK_VALUES[p.cardId & 7];
                        if (win.player === 0 || win.player === 2) sTrickPts += pts;
                        nextPlayer = win.player;
                        totalPts += sTrickPts + TwentyEightDDS.fastRollout(hands, nextPlayer, trumpSuitIdx, trumpRevealed);
                    } else {
                        const tempHands = new Uint32Array(hands);
                        const fillTrick = [...nextTrick];
                        let curP = nextPlayer;
                        let lSuit = fillTrick[0].cardId >> 3;
                        while (fillTrick.length < 4) {
                            const lMask = TwentyEightDDS.getLegalMovesMask(tempHands[curP], lSuit);
                            const lIds = TwentyEightDDS.getCardIdsFromMask(lMask);
                            if (lIds.length === 0) break;
                            const pick = lIds[Math.floor(Math.random() * lIds.length)];
                            tempHands[curP] ^= (1 << pick);
                            fillTrick.push({ player: curP, cardId: pick });
                            curP = (curP + 1) & 3;
                        }
                        const win = TwentyEightDDS.evalTrickWinner(fillTrick, trumpSuitIdx, trumpRevealed);
                        let pts = 0;
                        for (let p of fillTrick) pts += DDS_RANK_VALUES[p.cardId & 7];
                        if (win.player === 0 || win.player === 2) sTrickPts += pts;
                        totalPts += sTrickPts + TwentyEightDDS.fastRollout(tempHands, win.player, trumpSuitIdx, trumpRevealed);
                    }
                }

                hands[turnPlayer] |= (1 << cid);
                const cardObj = TwentyEightDDS.idToCard(cid);
                equities[`${cardObj.rank}${cardObj.suit}`] = Math.round((totalPts / numSamples) * 10) / 10;
            }
        }

        return equities;
    }

    static solvePar(handsArray, turnPlayer, trumpSuitIdx, trumpRevealed, options = null) {
        if (!handsArray || handsArray.length < 4) return 0;
        const safeLead = (typeof turnPlayer === 'number' && turnPlayer >= 0 && turnPlayer < 4) ? turnPlayer : 0;
        const exactThreshold = (options && typeof options.exactThreshold === 'number') ? options.exactThreshold : 16;
        const budget = (options && options.budget && typeof options.budget === 'object') ? options.budget : null;
        const hands = new Uint32Array(4);
        let totalCards = 0;
        for (let i = 0; i < 4; i++) {
            hands[i] = (typeof handsArray[i] === 'number') ? handsArray[i] : TwentyEightDDS.handToBitmask(handsArray[i]);
            let m = hands[i];
            while (m !== 0) { totalCards++; m &= (m - 1); }
        }
        if (totalCards <= exactThreshold) {
            const tt = new Map();
            const trickBuf = [
                { player: 0, cardId: 0 },
                { player: 0, cardId: 0 },
                { player: 0, cardId: 0 },
                { player: 0, cardId: 0 }
            ];
            return TwentyEightDDS.solveBuf(hands, safeLead, trickBuf, 0, trumpSuitIdx, trumpRevealed, -Infinity, Infinity, tt, 0, budget);
        } else {
            let total = 0;
            for (let i = 0; i < 50; i++) {
                total += TwentyEightDDS.fastRollout(hands, safeLead, trumpSuitIdx, trumpRevealed);
            }
            return Math.round((total / 50) * 10) / 10;
        }
    }
}

