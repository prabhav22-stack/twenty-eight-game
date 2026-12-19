/**
 * BackendAPI - Client for Python Serverless Backend
 * Provides non-blocking API calls for bot math, bot brains, bidding, and LLM-grounded round recaps.
 */
async function fetchJsonWithTimeout(url, body, timeoutMs) {
    let timer = null;
    try {
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        if (ctrl) {
            timer = setTimeout(() => ctrl.abort(), timeoutMs);
        }
        const opts = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        };
        if (ctrl) opts.signal = ctrl.signal;
        const res = await fetch(url, opts);
        if (!res || !res.ok) return null;
        const data = await res.json();
        return (data && typeof data === 'object') ? data : null;
    } catch (e) {
        return null;
    } finally {
        if (timer !== null) clearTimeout(timer);
    }
}

export const BackendAPI = {
    async getBotMath(state) {
        return fetchJsonWithTimeout('/api/bot-math', { state }, 1800);
    },
    async getBotBrain(payload) {
        return fetchJsonWithTimeout('/api/bot-brain', payload, 2800);
    },
    async getBid(hand, currentBid, highestBidder, playerIdx, passCount, difficulty = 'medium') {
        const diff = difficulty || (typeof window !== 'undefined' && window.currentDifficulty) || 'medium';
        return fetchJsonWithTimeout('/api/bid', {
            hand,
            current_bid: currentBid,
            highest_bidder: highestBidder,
            player_idx: playerIdx,
            pass_count: passCount,
            difficulty: diff
        }, 2000);
    },
    async getTrump(hand, playerIdx) {
        const data = await fetchJsonWithTimeout('/api/trump', { hand, player_idx: playerIdx }, 1500);
        return data ? (data.trump_suit || null) : null;
    },
    async getPlay(hand, trickCards, leadSuit, trumpSuit, trumpRevealed, playerIdx, playedHistory, voidSuits, difficulty = 'medium') {
        const diff = difficulty || (typeof window !== 'undefined' && window.currentDifficulty) || 'medium';
        return fetchJsonWithTimeout('/api/play', {
            hand,
            trick_cards: trickCards,
            lead_suit: leadSuit,
            trump_suit: trumpSuit,
            trump_revealed: trumpRevealed,
            player_idx: playerIdx,
            played_history: playedHistory,
            void_suits: voidSuits,
            difficulty: diff
        }, 2000);
    },
    async getRecap(biddingWinner, contract, biddingTeam, t1Pts, t2Pts, success, trumpSuit, pairDeclared, language, tricks, trumpRevealEvent, customNames, telemetry) {
        return fetchJsonWithTimeout('/api/recap', {
            bidding_winner: biddingWinner,
            contract: contract,
            bidding_team: biddingTeam,
            t1_pts: t1Pts,
            t2_pts: t2Pts,
            success: success,
            trump_suit: trumpSuit,
            pair_declared: pairDeclared,
            language: language || 'en',
            tricks: tricks || [],
            trump_reveal_event: trumpRevealEvent || null,
            custom_names: customNames || null,
            telemetry: telemetry || null,
            event_log: (telemetry && telemetry.event_log) ? telemetry.event_log : null
        }, 7500);
    }
};
