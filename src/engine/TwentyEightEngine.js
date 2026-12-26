/**
 * TwentyEightEngine - Authoritative 28 Card Game Rules & State Machine
 * Handles bidding, dealing, trick resolution, score calculation, and telemetry.
 */
import { InferenceMatrix } from './InferenceMatrix.js';
import { ISMCTS } from './ISMCTS.js';
import { playSound } from '../ui/AudioHaptics.js';
import { currentLang } from '../ui/i18n.js';
import { broadcastNetMessage } from '../net/network.js';

const COMPASS_FULL = ['South', 'East', 'North', 'West'];

export class TwentyEightEngine {
    getOpponentProfile() {
        const defaults = { thetaBluff: 0.20, thetaBait: 0.20, thetaTrumpHoard: 0.20, roundsCount: 0 };
        try {
            let p = localStorage.getItem('28_opponent_profile');
            if (!p) return defaults;
            let parsed = JSON.parse(p);
            if (!parsed || typeof parsed !== 'object') return defaults;
            return {
                thetaBluff: Number.isFinite(parsed.thetaBluff) ? parsed.thetaBluff : 0.20,
                thetaBait: Number.isFinite(parsed.thetaBait) ? parsed.thetaBait : 0.20,
                thetaTrumpHoard: Number.isFinite(parsed.thetaTrumpHoard) ? parsed.thetaTrumpHoard : 0.20,
                roundsCount: Number.isFinite(parsed.roundsCount) ? parsed.roundsCount : 0
            };
        } catch(e) {
            return defaults;
        }
    }

    updateOpponentProfile(observed) {
        if (!observed || typeof observed !== 'object') return this.getOpponentProfile();
        let p = this.getOpponentProfile();
        const alpha = 0.25;
        if (typeof observed.bluffObserved === 'number' && Number.isFinite(observed.bluffObserved)) {
            p.thetaBluff = Math.round((alpha * observed.bluffObserved + (1 - alpha) * p.thetaBluff) * 1000) / 1000;
        }
        if (typeof observed.baitObserved === 'number' && Number.isFinite(observed.baitObserved)) {
            p.thetaBait = Math.round((alpha * observed.baitObserved + (1 - alpha) * p.thetaBait) * 1000) / 1000;
        }
        if (typeof observed.trumpHoardObserved === 'number' && Number.isFinite(observed.trumpHoardObserved)) {
            p.thetaTrumpHoard = Math.round((alpha * observed.trumpHoardObserved + (1 - alpha) * p.thetaTrumpHoard) * 1000) / 1000;
        }
        p.roundsCount = (p.roundsCount || 0) + 1;
        try {
            localStorage.setItem('28_opponent_profile', JSON.stringify(p));
        } catch(e) {}
        return p;
    }

    getSessionMemory() {
        const defaults = { humanOverbids: 0, humanBaitsJacks: 0, roundsPlayed: 0 };
        try {
            let data = localStorage.getItem('28_session_memory');
            if (!data) return defaults;
            let parsed = JSON.parse(data);
            return (parsed && typeof parsed === 'object') ? parsed : defaults;
        } catch (e) {
            return defaults;
        }
    }

    updateSessionMemory(update) {
        try {
            let mem = this.getSessionMemory();
            Object.assign(mem, update);
            localStorage.setItem('28_session_memory', JSON.stringify(mem));
        } catch (e) {}
    }

    constructor() {
        this.suits = ['♥', '♦', '♣', '♠'];
        this.ranks = ['J', '9', 'A', '10', 'K', 'Q', '8', '7'];
        this.values = { 'J': 3, '9': 2, 'A': 1, '10': 1, 'K': 0, 'Q': 0, '8': 0, '7': 0 };
        this.power = { 'J': 8, '9': 7, 'A': 6, '10': 5, 'K': 4, 'Q': 3, '8': 2, '7': 1 };
        this.t1GamePts = 0; this.t2GamePts = 0;
        this.roundStarter = 0;
        this.roundId = 0;
        this.stateSeq = 0;
        this.callbacks = { onLog: (msg) => {}, onBid: (pIndex, val) => {}, onBidWon: (pIndex, val) => {} };
        this.playedCardsHistory = []; 
        this.players = [[], [], [], []];
        this.phase = 'LOBBY';
        this.trickCards = [];
        this.playerBids = [null, null, null, null];
        this.roundTricks = [];
        this.trumpRevealEvent = null;
        this.justRevealedInCurrentTrick = false;
        this.justRevealedByPlayer = -1;
        this.inference = new InferenceMatrix();
        this.deal1Hands = [[], [], [], []];
        this.deal2Hands = [[], [], [], []];
        this.biddingHistory = [];
        this.roundEventLog = null;
    }

    resetRound() {
        this.roundId = (this.roundId || 0) + 1;
        this.stateSeq = (this.stateSeq || 0) + 1;
        this.deck = []; this.players = [[], [], [], []]; 
        this.currentBid = 15; this.highestBidder = -1;
        this.trumpSuit = null; this.trumpRevealed = false; this.phase2Hands = null;
        this.hasPassed = [false, false, false, false];
        this.playerBids = [null, null, null, null];
        this.hiddenTrumpCard = null; this.hasHiddenTrump = false;
        this.trumpSet = false;
        this.justRevealedBy = -1;
        this.pairDeclared = false; this.pairDeclaringTeam = -1;
        this.lastPairDeclaration = null;
        this.roundSuccess = false; this.gamePointsWon = 0;
        this.lastBotBehavior = null;
        this.tricksWonByTeam = [0, 0];
        this.trickCards = []; this.leadSuit = null;
        this.t1TrickPts = 0; this.t2TrickPts = 0;
        this.currentTurn = this.roundStarter;
        this.roundStarter = (this.roundStarter + 1) % 4;
        this.passCount = 0; this.playedCardsHistory = [];
        this.roundTricks = [];
        this.trumpRevealEvent = null;
        this.justRevealedInCurrentTrick = false;
        this.justRevealedByPlayer = -1;
        this.voidInSuit = [
            {'♥':false, '♦':false, '♣':false, '♠':false},
            {'♥':false, '♦':false, '♣':false, '♠':false},
            {'♥':false, '♦':false, '♣':false, '♠':false},
            {'♥':false, '♦':false, '♣':false, '♠':false}
        ];
        this.bidderExcludedTrumps = new Set();
        this.remainingBySuit = {
            '♥': [...this.ranks],
            '♦': [...this.ranks],
            '♣': [...this.ranks],
            '♠': [...this.ranks]
        };
        this.inference = new InferenceMatrix();
        this.deal1Hands = [[], [], [], []];
        this.deal2Hands = [[], [], [], []];
        this.biddingHistory = [];
        this.roundEventLog = null;
    }

    log(msg) {
        this.callbacks.onLog(msg);
        if (typeof gameMode !== 'undefined' && gameMode === 'multi' && typeof isHost !== 'undefined' && isHost) {
            broadcastNetMessage({type: 'UI_EVENT', log: msg});
        }
    }

    reshuffleRound(pIndex = 0) {
        let sameStarter = (this.roundStarter - 1 + 4) % 4;
        this.roundStarter = sameStarter;
        this.resetRound();
        this.phase2Hands = null;
        for (let suit of this.suits) {
            for (let rank of this.ranks) {
                this.deck.push({ suit, rank, value: this.values[rank], power: this.power[rank], isNew: false });
            }
        }
        for (let i = this.deck.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]];
        }
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                let c = this.deck.pop();
                c.isNew = true;
                this.players[j].push(c);
            }
        }
        this.sortHand(0); this.sortHand(1); this.sortHand(2); this.sortHand(3);
        this.deal1Hands = this.players.map(p => p.map(c => ({ suit: c.suit, rank: c.rank, value: c.value, power: c.power })));
        const hSeatRedeal = (typeof mySeat !== 'undefined' && mySeat !== 99 && mySeat >= 0 && mySeat < 4) ? mySeat : 0;
        this.roundEventLog = {
            roundId: Date.now(),
            bidding: {
                sequence: [],
                winner: null,
                contract: 16,
                trumpSuit: null,
                parPoints: 16,
                humanDeal1: (this.players && this.players[hSeatRedeal]) ? this.players[hSeatRedeal].map(c => `${c.rank}${c.suit}`) : []
            },
            trumpReveal: null,
            tricks: [],
            swingMoments: [],
            outcome: null
        };
        this.phase = 'DEALING_1';
        this.log(`🔄 Redeal requested by Player ${pIndex} (0 points in hand). Fresh hands dealt!`);
    }

    startRound() {
        this.resetRound();
        this.phase2Hands = null;
        for (let suit of this.suits) {
            for (let rank of this.ranks) {
                this.deck.push({ suit, rank, value: this.values[rank], power: this.power[rank], isNew: false });
            }
        }
        for (let i = this.deck.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]];
        }
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                let c = this.deck.pop();
                c.isNew = true;
                this.players[j].push(c);
            }
        }
        this.sortHand(0); this.sortHand(1); this.sortHand(2); this.sortHand(3);
        this.deal1Hands = this.players.map(p => p.map(c => ({ suit: c.suit, rank: c.rank, value: c.value, power: c.power })));
        const humanSeat = (typeof mySeat !== 'undefined' && mySeat !== 99 && mySeat >= 0 && mySeat < 4) ? mySeat : 0;
        this.roundEventLog = {
            roundId: Date.now(),
            bidding: {
                sequence: [],
                winner: null,
                contract: 16,
                trumpSuit: null,
                parPoints: 16,
                humanDeal1: (this.players && this.players[humanSeat]) ? this.players[humanSeat].map(c => `${c.rank}${c.suit}`) : []
            },
            trumpReveal: null,
            tricks: [],
            swingMoments: [],
            outcome: null
        };
        this.phase = 'DEALING_1';
        this.log("♣ Dealing first 4 cards — Bidding begins!");
    }

    finishDealAnimation() {
        for (let p of this.players) {
            if (!p) continue;
            for (let c of p) {
                if (c) c.isNew = false;
            }
        }
        for (let i = 0; i < 4; i++) this.sortHand(i);
        if (this.phase === 'DEALING_1') {
            this.phase = 'BIDDING';
            this.stateSeq = (this.stateSeq || 0) + 1;
        }
        if (this.phase === 'DEALING_2') {
            this.phase = 'PLAYING';
            this.stateSeq = (this.stateSeq || 0) + 1;
        }
    }

    sortHand(pIndex) {
        this.players[pIndex].sort((a,b) => this.suits.indexOf(a.suit) - this.suits.indexOf(b.suit) || this.power[b.rank] - this.power[a.rank]);
    }

    submitBid(pIndex, val) {
        if (this.currentTurn !== pIndex || this.phase !== 'BIDDING') return;
        if (this.hasPassed[pIndex]) return;

        const isMultiHost = (typeof gameMode !== 'undefined' && gameMode === 'multi' && typeof isHost !== 'undefined' && isHost);
        const isPass = (val === 'Pass');
        let numericBid = null;
        if (!isPass) {
            numericBid = parseInt(val, 10);
            if (!Number.isInteger(numericBid) || numericBid < 16 || numericBid > 28 || numericBid <= this.currentBid) {
                console.warn(`[submitBid] Rejected invalid bid ${val} from player ${pIndex} (currentBid=${this.currentBid})`);
                return;
            }
        }

        this.stateSeq = (this.stateSeq || 0) + 1;
        this.playerBids[pIndex] = isPass ? 'Pass' : numericBid;
        this.biddingHistory.push({ player: pIndex, bid: isPass ? 'Pass' : numericBid });
        if (this.roundEventLog && this.roundEventLog.bidding) {
            this.roundEventLog.bidding.sequence.push({ player: pIndex, bid: isPass ? 'Pass' : numericBid });
        }

        if (isPass) { 
            this.hasPassed[pIndex] = true;
            this.passCount++;
            this.log(`Player ${pIndex} passed.`);
            playSound('pass');
            if(this.callbacks.onBid) this.callbacks.onBid(pIndex, 'Pass');
            if(isMultiHost) broadcastNetMessage({type:'UI_EVENT', bidEvent:{pIndex, val:'Pass', won:false}});
        } else { 
            this.currentBid = numericBid;
            this.highestBidder = pIndex;
            this.log(`Player ${pIndex} bids ${this.currentBid}`);
            playSound('bid');
            if(this.callbacks.onBid) this.callbacks.onBid(pIndex, this.currentBid);
            if(isMultiHost) broadcastNetMessage({type:'UI_EVENT', bidEvent:{pIndex, val:this.currentBid, won:false}});
        }

        let passedCount = this.hasPassed.filter(p => p).length;

        // 1. All 4 players passed without any bid -> Forced dealer bid at 16
        if (passedCount >= 4 && this.highestBidder === -1) {
            this.log("🔄 All passed — Dealer forced to 16.");
            this.currentBid = 16;
            this.highestBidder = pIndex;
            this.playerBids[pIndex] = 16;
            if (this.roundEventLog && this.roundEventLog.bidding) {
                this.roundEventLog.bidding.winner = this.highestBidder;
                this.roundEventLog.bidding.contract = 16;
            }
            this.phase = 'SET_TRUMP';
            this.currentTurn = this.highestBidder;
            if(this.callbacks.onBidWon) this.callbacks.onBidWon(this.highestBidder, 16);
            if(isMultiHost) {
                broadcastNetMessage({type:'UI_EVENT', bidEvent:{pIndex:this.highestBidder, val:16, won:true}});
                if (typeof ui !== 'undefined' && ui) ui.broadcastGameState();
            }
            return;
        }

        // 2. Three players passed and contract was bid -> Auction won!
        if (passedCount >= 3 && this.highestBidder !== -1) { 
            this.phase = 'SET_TRUMP'; 
            this.currentTurn = this.highestBidder;
            if (this.roundEventLog && this.roundEventLog.bidding) {
                this.roundEventLog.bidding.winner = this.highestBidder;
                this.roundEventLog.bidding.contract = this.currentBid;
            }
            this.log(`🎯 Player ${this.highestBidder} wins contract at ${this.currentBid}`); 
            if(this.callbacks.onBidWon) this.callbacks.onBidWon(this.highestBidder, this.currentBid);
            if(isMultiHost) {
                broadcastNetMessage({type:'UI_EVENT', bidEvent:{pIndex:this.highestBidder, val:this.currentBid, won:true}});
                if (typeof ui !== 'undefined' && ui) ui.broadcastGameState();
            }
            return;
        }

        // 3. Advance to the next active player who has NOT passed
        let nextTurn = (this.currentTurn + 1) % 4;
        let loopGuard = 0;
        while (this.hasPassed[nextTurn] && loopGuard < 4) {
            nextTurn = (nextTurn + 1) % 4;
            loopGuard++;
        }
        this.currentTurn = nextTurn;

        if(isMultiHost) {
            if (typeof ui !== 'undefined' && ui) ui.broadcastGameState();
        }
    }


    async getAIBidAsync() {
        if (this.highestBidder === (this.currentTurn + 2) % 4) return 'Pass';
        let pIndex = this.currentTurn;
        this.lastBotBehavior = null;
        try {
            if (globalThis.cloudBots && typeof BackendAPI !== 'undefined' && BackendAPI && BackendAPI.getBotBrain) {
                let payload = {
                    seat: COMPASS_FULL[pIndex],
                    player_idx: pIndex,
                    personality: pIndex === 2 ? 'Wingman' : (pIndex === 1 ? 'Striker' : 'Saboteur'),
                    phase: 'BIDDING',
                    botHand: (this.players[pIndex] || []).map(c => `${c.rank}${c.suit}`),
                    current_bid: this.currentBid,
                    highest_bidder: this.highestBidder,
                    sessionMemory: this.getSessionMemory(),
                    language: typeof currentLang !== 'undefined' ? currentLang : 'en'
                };
                let brainRes = await BackendAPI.getBotBrain(payload);
                if (brainRes && brainRes.chosenAction && brainRes.chosenAction.bid !== undefined) {
                    const rawBid = brainRes.chosenAction.bid;
                    if (typeof rawBid === 'string' && rawBid.toLowerCase() === 'pass') {
                        this.lastBotBehavior = brainRes.humanBehavior;
                        return 'Pass';
                    }
                    const parsedBid = parseInt(rawBid, 10);
                    if (Number.isInteger(parsedBid) && parsedBid >= 16 && parsedBid <= 28 && parsedBid > this.currentBid) {
                        this.lastBotBehavior = brainRes.humanBehavior;
                        return parsedBid;
                    }
                }
            }
        } catch (e) {
            console.warn('Backend bot-brain bid error, using local AI:', e);
        }
        return this.getAIBid();
    }

    async getAITrumpAsync() {
        let pIndex = this.highestBidder;
        this.lastBotBehavior = null;
        try {
            if (globalThis.cloudBots && typeof BackendAPI !== 'undefined' && BackendAPI && BackendAPI.getBotBrain) {
                let payload = {
                    seat: COMPASS_FULL[pIndex],
                    player_idx: pIndex,
                    personality: pIndex === 2 ? 'Wingman' : (pIndex === 1 ? 'Striker' : 'Saboteur'),
                    phase: 'SET_TRUMP',
                    botHand: (this.players[pIndex] || []).map(c => `${c.rank}${c.suit}`),
                    sessionMemory: this.getSessionMemory(),
                    language: typeof currentLang !== 'undefined' ? currentLang : 'en'
                };
                let brainRes = await BackendAPI.getBotBrain(payload);
                if (brainRes && brainRes.chosenAction && brainRes.chosenAction.suit) {
                    const avail = this.getAvailableSuits(pIndex);
                    if (avail.includes(brainRes.chosenAction.suit)) {
                        this.lastBotBehavior = brainRes.humanBehavior;
                        return brainRes.chosenAction.suit;
                    }
                }
            }
        } catch (e) {
            console.warn('Backend bot-brain trump error, using local AI:', e);
        }
        return this.getAITrump();
    }

    async getAIPlayAsync() {
        let pIndex = this.currentTurn;
        this.lastBotBehavior = null;
        try {
            if (globalThis.cloudBots && typeof BackendAPI !== 'undefined' && BackendAPI && BackendAPI.getBotBrain) {
                let knownTrumpSuit = (this.trumpRevealed || pIndex === this.highestBidder) ? this.trumpSuit : null;
                let payload = {
                    seat: COMPASS_FULL[pIndex],
                    player_idx: pIndex,
                    personality: pIndex === 2 ? 'Wingman' : (pIndex === 1 ? 'Striker' : 'Saboteur'),
                    phase: 'PLAYING',
                    botHand: (this.players[pIndex] || []).map(c => `${c.rank}${c.suit}`),
                    currentTrick: (this.trickCards || []).map(tc => ({
                        seat: COMPASS_FULL[tc.player],
                        card: `${tc.card.rank}${tc.card.suit}`
                    })),
                    bidState: {
                        winner: COMPASS_FULL[this.highestBidder],
                        target: this.currentBid,
                        trumpRevealed: this.trumpRevealed,
                        trumpSuit: knownTrumpSuit
                    },
                    playedCardsHistory: (this.playedCardsHistory || []).map(c => `${c.rank}${c.suit}`),
                    knownVoids: this.voidInSuit,
                    teamPoints: { NS: this.t1TrickPts, EW: this.t2TrickPts },
                    sessionMemory: this.getSessionMemory(),
                    language: typeof currentLang !== 'undefined' ? currentLang : 'en'
                };
                let brainRes = await BackendAPI.getBotBrain(payload);
                if (brainRes && brainRes.chosenAction && typeof brainRes.chosenAction.cardIndex === 'number') {
                    let valids = this.getValidPlayIndices(pIndex);
                    if (valids.includes(brainRes.chosenAction.cardIndex)) {
                        this.lastBotBehavior = brainRes.humanBehavior;
                        return {
                            reveal: Boolean(brainRes.chosenAction.revealTrump && this.canRevealTrump(pIndex)
                                && this._getCurrentTrickWinner()?.player !== (pIndex + 2) % 4),
                            index: brainRes.chosenAction.cardIndex,
                            behavior: brainRes.humanBehavior
                        };
                    }
                }
            }
        } catch (e) {
            console.warn('Backend bot-brain play error, using local AI:', e);
        }
        return this.getAIPlay();
    }

    // Only the opening hand is available at auction time. Evaluate the
    // same candidate suits for both the bid limit and the actual selection.
    evaluateOpening(hand) {
        const suits = [...new Set(hand.map(c => c.suit))];
        const long = suits.filter(s => hand.filter(c => c.suit === s).length >= 2);
        const options = long.length ? long : suits;
        const plans = options.map(suit => {
            const trumps = hand.filter(c => c.suit === suit);
            const has = rank => trumps.some(c => c.rank === rank);
            const sideJacks = hand.filter(c => c.suit !== suit && c.rank === 'J').length;
            const support = hand.filter(c => c.suit !== suit && ['9', 'A'].includes(c.rank)).length;
            const controls = (has('J') ? 3.5 : 0) + (has('9') ? 2 : 0)
                + (has('J') && has('9') ? 1 : 0) + (has('A') ? 0.6 : 0);
            const strength = 12 + trumps.length * 1.5 + controls + sideJacks * 2 + support * 0.5
                + (has('K') && has('Q') ? 0.6 : 0) - (long.length ? 0 : 2);
            return { suit, strength, power: trumps.reduce((sum, c) => sum + c.power, 0) };
        });
        return plans.sort((a,b) => b.strength - a.strength || b.power - a.power)[0];
    }

    isOpponentBot(seat) {
        const human = globalThis.mySeat;
        const home = Number.isInteger(human) && human >= 0 && human < 4 ? human : 0;
        return seat % 2 !== home % 2;
    }

    getAIBid() {
        const seat = this.currentTurn;
        const hand = this.players[seat];
        if (!hand?.length || this.highestBidder === (seat + 2) % 4) return 'Pass';
        if (this.highestBidder === -1 && this.passCount === 3) return 16;
        const diff = globalThis.currentDifficulty || 'medium';
        if (diff === 'easy' && this.isOpponentBot(seat)) return 'Pass';

        // Leave room for an unhelpful second deal, particularly when the
        // next bid doubles the game points at stake.
        const { strength } = this.evaluateOpening(hand);
        const limit = Math.min(diff === 'hard' ? 23 : 21,
            Math.floor(16 + (strength - 16) * 0.7 + (diff === 'hard' ? 0.4 : 0)));
        const next = Math.max(16, this.currentBid + 1);
        return next <= limit ? next : 'Pass';
    }

    getAvailableSuits(pIndex) { return [...new Set(this.players[pIndex].map(c => c.suit))]; }

    setTrump(suit) {
        if (this.phase !== 'SET_TRUMP') return;
        if (!this.suits.includes(suit)) {
            const avail = this.getAvailableSuits(this.highestBidder);
            suit = (avail && avail.length > 0) ? avail[0] : this.suits[0];
        }
        this.stateSeq = (this.stateSeq || 0) + 1;
        this.trumpSuit = suit;
        this.trumpSet = true;
        this.hiddenTrumpCard = null;
        this.hasHiddenTrump = false;
        if (this.roundEventLog && this.roundEventLog.bidding) {
            this.roundEventLog.bidding.trumpSuit = suit;
            this.roundEventLog.bidding.winner = this.highestBidder;
            this.roundEventLog.bidding.contract = this.currentBid;
        }
        this.log(`🤫 Player ${this.highestBidder} chose Secret Trump.`);
        playSound('trump_select');

        if (this.phase2Hands && this.phase2Hands.length === 4) {
            for (let j = 0; j < 4; j++) {
                for (let c of this.phase2Hands[j]) {
                    c.isNew = true;
                    this.players[j].push(c);
                }
            }
            this.phase2Hands = null;
        } else {
            for (let i = 0; i < 4; i++) {
                for (let j = 0; j < 4; j++) {
                    let c = this.deck.pop();
                    if (c) {
                        c.isNew = true;
                        this.players[j].push(c);
                    }
                }
            }
        }
        this.deal2Hands = [
            this.players[0].slice(4).map(c => ({ suit: c.suit, rank: c.rank, value: c.value, power: c.power })),
            this.players[1].slice(4).map(c => ({ suit: c.suit, rank: c.rank, value: c.value, power: c.power })),
            this.players[2].slice(4).map(c => ({ suit: c.suit, rank: c.rank, value: c.value, power: c.power })),
            this.players[3].slice(4).map(c => ({ suit: c.suit, rank: c.rank, value: c.value, power: c.power }))
        ];
        // Defer hand sorting until round 2 dealing animation finishes to avoid vanished cards and scrambled slots
        this.phase = 'DEALING_2';
        this.currentTurn = this.highestBidder;
    }

    getAITrump() {
        const hand = this.players[this.highestBidder];
        return hand?.length ? this.evaluateOpening(hand).suit : this.suits[0];
    }

    hasPair(pIndex) {
        if (!this.trumpRevealed || !this.trumpSuit) return false;
        let hand = this.players[pIndex] || [];
        let hasKing = hand.some(c => c && c.suit === this.trumpSuit && c.rank === 'K');
        let hasQueen = hand.some(c => c && c.suit === this.trumpSuit && c.rank === 'Q');
        return hasKing && hasQueen;
    }

    canDeclarePair(pIndex) {
        if (this.phase !== 'PLAYING' || this.pairDeclared || !this.hasPair(pIndex)) return false;
        let teamIdx = (pIndex === 0 || pIndex === 2) ? 0 : 1;
        let roundTricksWon = (this.roundTricks || []).filter(t => {
            let winP = (t.winner !== undefined) ? t.winner : (t.winningPlayer !== undefined ? t.winningPlayer : -1);
            if (winP < 0 || winP > 3) return false;
            return ((winP === 0 || winP === 2) ? 0 : 1) === teamIdx;
        }).length;
        return (this.tricksWonByTeam[teamIdx] > 0 || roundTricksWon > 0);
    }

    declarePair(pIndex) {
        if (!this.canDeclarePair(pIndex)) return;
        this.stateSeq = (this.stateSeq || 0) + 1;
        let team = (pIndex === 0 || pIndex === 2) ? 1 : 2;
        let biddingTeam = (this.highestBidder === 0 || this.highestBidder === 2) ? 1 : 2;
        this.pairDeclared = true;
        this.pairDeclaringTeam = team;
        playSound('pair');

        let oldBid = this.currentBid;
        if (team === biddingTeam) {
            // Rule: Contract cannot drop below 16 (16 is minimum ceiling/floor)
            this.currentBid = Math.max(16, this.currentBid - 4);
            let diff = oldBid - this.currentBid;
            let reductionMsg = diff > 0 
                ? `Target reduced from ${oldBid} to ${this.currentBid} (-${diff} pts).`
                : `Target remains 16 pts (minimum contract ceiling).`;
            this.log(`👑 Player ${pIndex} declared Royal K-Q Pair! ${reductionMsg}`);
        } else {
            this.currentBid = Math.min(28, this.currentBid + 4);
            let diff = this.currentBid - oldBid;
            this.log(`👑 Player ${pIndex} declared Royal K-Q Pair! Target raised from ${oldBid} to ${this.currentBid} (+${diff} pts).`);
        }
        this.lastPairDeclaration = {
            player: pIndex,
            team,
            oldBid,
            newBid: this.currentBid,
            suit: this.trumpSuit,
            trickNum: (this.roundTricks || []).length + 1
        };
    }

    canRevealTrump(pIndex) {
        if (this.trumpRevealed) return false;
        // Secret trump must have been chosen by bidder (direct suit or hidden trump in multiplayer)
        if (!this.trumpSet && !this.hasHiddenTrump && !this.trumpSuit) return false;
        if (this.phase !== 'PLAYING') return false;
        if (this.currentTurn !== pIndex) return false;
        // The player starting the hand can NEVER open the trump:
        if (this.trickCards.length === 0 || !this.leadSuit) return false;
        // Allowed in ANY hand (first, second, or later) if the player does NOT have the suit of the card being played:
        let hand = this.players[pIndex] || [];
        let hasLeadSuit = hand.some(c => c.suit === this.leadSuit);
        if (hasLeadSuit) return false;
        return true;
    }

    getValidPlayIndices(pIndex) {
        let hand = this.players[pIndex] || [];
        if (hand.length === 0) return [];

        // 1. LEADING A TRICK: Player can lead any card from their hand
        if (this.trickCards.length === 0) {
            return hand.map((_, i) => i);
        }

        // 2. FOLLOWING THE SUIT LED
        let hasLeadSuit = hand.some(c => c.suit === this.leadSuit);
        if (hasLeadSuit) {
            return hand.map((c, i) => c.suit === this.leadSuit ? i : -1).filter(i => i !== -1);
        }

        // 3. VOID IN SUIT LED
        // If this player just explicitly revealed trump on this turn, they must play trump if they have one
        if (this.justRevealedBy === pIndex && this.trumpRevealed) {
            let trumps = hand.map((c, i) => c.suit === this.trumpSuit ? i : -1).filter(i => i !== -1);
            if (trumps.length > 0) return trumps;
        }

        return hand.map((_, i) => i);
    }

    playCard(pIndex, cardIndex) {
        if (this.currentTurn !== pIndex || this.phase !== 'PLAYING') return; 
        let hand = this.players[pIndex];
        if (!hand || hand.length === 0) return;

        let validIndices = this.getValidPlayIndices(pIndex);
        if (!validIndices || validIndices.length === 0) validIndices = hand.map((_, i) => i);
        if (typeof cardIndex !== 'number' || cardIndex < 0 || cardIndex >= hand.length || !validIndices.includes(cardIndex)) {
            cardIndex = validIndices[0];
        }

        let card = hand.splice(cardIndex, 1)[0];
        if (!card) return;

        if (this.trickCards.length === 0) {
            this.leadSuit = card.suit;
            // Any lead is legal, so it cannot exclude a hidden suit.
        } else if (this.leadSuit && card.suit !== this.leadSuit) {
            if (this.voidInSuit && this.voidInSuit[pIndex]) {
                this.voidInSuit[pIndex][this.leadSuit] = true;
            }
        }

        // CardMemory Matrix: Remove played card from remainingBySuit for dynamic boss promotion
        if (this.remainingBySuit && this.remainingBySuit[card.suit]) {
            let rIdx = this.remainingBySuit[card.suit].indexOf(card.rank);
            if (rIdx !== -1) this.remainingBySuit[card.suit].splice(rIdx, 1);
        }

        this.stateSeq = (this.stateSeq || 0) + 1;
        this.justRevealedBy = -1;
        this.trickCards.push({ card, player: pIndex });
        this.playedCardsHistory.push(card);
        if (this.inference) this.inference.recordCardPlay(pIndex, card, this.leadSuit);
        this.log(`🃏 Player ${pIndex} plays ${card.rank}${card.suit}`);

        this.currentTurn = (this.currentTurn + 1) % 4;
        if (this.trickCards.length === 4) this.phase = 'TRICK_OVER';
    }

    _isCardHighestRemaining(card) {
        if (!card) return false;
        if (this.remainingBySuit && this.remainingBySuit[card.suit]) {
            let remaining = this.remainingBySuit[card.suit];
            if (remaining.length === 0) return true;
            return card.rank === remaining[0]; // Remaining ranks are sorted J -> 9 -> A -> 10 -> ...
        }
        if (card.rank === 'J') return true;
        let higherRanks = this.ranks.filter(r => this.power[r] > this.power[card.rank]);
        for (let r of higherRanks) {
            let played = this.playedCardsHistory.some(c => c.rank === r && c.suit === card.suit);
            let inTrick = this.trickCards.some(tc => tc.card.rank === r && tc.card.suit === card.suit);
            if (!played && !inTrick) return false;
        }
        return true;
    }

    _getBossCardOfSuit(suit) {
        if (this.remainingBySuit && this.remainingBySuit[suit] && this.remainingBySuit[suit].length > 0) {
            return this.remainingBySuit[suit][0];
        }
        return null;
    }

    _countPointsInTrick() { return this.trickCards.reduce((sum, tc) => sum + tc.card.value, 0); }

    _getCurrentTrickWinner() {
        if (this.trickCards.length === 0) return null;
        let winningPlay = this.trickCards[0];
        for (let tc of this.trickCards) {
            let isTcTrump = (this.trumpRevealed && tc.card.suit === this.trumpSuit);
            let isWinnerTrump = (this.trumpRevealed && winningPlay.card.suit === this.trumpSuit);
            if (isTcTrump && !isWinnerTrump) winningPlay = tc;
            else if (isTcTrump && isWinnerTrump && tc.card.power > winningPlay.card.power) winningPlay = tc;
            else if (!isTcTrump && !isWinnerTrump && tc.card.suit === this.leadSuit && tc.card.power > winningPlay.card.power) winningPlay = tc;
        }
        return winningPlay;
    }

    getAIPlay() {
        let pIndex = this.currentTurn;
        let hand = this.players[pIndex];
        if (!hand || hand.length === 0) return { reveal: false, index: 0 };
        let partnerIndex = (pIndex + 2) % 4;

        // Difficulty adjustment for offline/local AI fallback
        const diff = (typeof currentDifficulty !== 'undefined' && currentDifficulty) ? currentDifficulty : 'medium';
        const isEnemy = this.isOpponentBot(pIndex);
        if (diff === 'easy' && isEnemy) {
            let validIndices = this.getValidPlayIndices(pIndex);
            if (validIndices.length === 0) validIndices = hand.map((_, i) => i);
            if (this.trickCards.length > 0 && !validIndices.some(i => hand[i].suit === this.leadSuit)) {
                let nonTrumps = validIndices.filter(i => !this.trumpRevealed || hand[i].suit !== this.trumpSuit);
                if (nonTrumps.length > 0) {
                    nonTrumps.sort((a, b) => hand[a].power - hand[b].power);
                    return { reveal: false, index: nonTrumps[0] };
                }
            }
            validIndices.sort((a, b) => hand[a].power - hand[b].power);
            return { reveal: false, index: validIndices[0] };
        }

        let knownTrumpSuit = (this.trumpRevealed || pIndex === this.highestBidder) ? this.trumpSuit : null;
        const winningPlay = this._getCurrentTrickWinner();
        const isLastPlayer = this.trickCards.length === 3;
        const isPartnerWinning = winningPlay?.player === partnerIndex;
        const canReveal = this.canRevealTrump(pIndex) && !isPartnerWinning &&
            (!knownTrumpSuit || hand.some(c => c.suit === knownTrumpSuit));
        const validIndices = this.getValidPlayIndices(pIndex);
        if (!canReveal && validIndices.length === 1) return { reveal: false, index: validIndices[0] };

        const discardCost = (idx) => {
            let c = hand[idx];
            let isTrump = (knownTrumpSuit && c.suit === knownTrumpSuit) ? 1 : 0;
            return (isTrump * 50) + (c.value * 10) + c.power;
        };

        try {
            const decision = ISMCTS.selectBestPlay({
                canReveal,
                bidderPlays: knownTrumpSuit ? [] : this.roundTricks.flatMap(t =>
                    (t.plays || []).filter(p => p.player === this.highestBidder).map(p => p.card)),
                hand: hand,
                validIndices: validIndices,
                trickCards: this.trickCards,
                leadSuit: this.leadSuit,
                trumpSuit: knownTrumpSuit,
                trumpRevealed: this.trumpRevealed,
                playerIdx: pIndex,
                pairDeclared: this.pairDeclared,
                inference: this.inference,
                currentBid: this.currentBid,
                t1Points: this.t1TrickPts,
                t2Points: this.t2TrickPts,
                highestBidder: this.highestBidder,
                difficulty: diff
            });
            if (decision && (decision.reveal ? canReveal : validIndices.includes(decision.index))) {
                return decision;
            }
        } catch (mctsErr) {
            console.warn("ISMCTS evaluation error, executing tactical fallback:", mctsErr);
        }

        // Incomplete public histories can prevent a consistent sample.
        if (canReveal && (this._countPointsInTrick() > 0 || hand.length <= 2)) {
            return { reveal: true, index: 0 };
        }
        if (isPartnerWinning) {
            let partnerSafe = isLastPlayer || (winningPlay.card && this._isCardHighestRemaining(winningPlay.card));
            if (partnerSafe) {
                let smearCandidates = [...validIndices].sort((a, b) => {
                    let aTrump = (knownTrumpSuit && hand[a].suit === knownTrumpSuit) ? 1 : 0;
                    let bTrump = (knownTrumpSuit && hand[b].suit === knownTrumpSuit) ? 1 : 0;
                    if (aTrump !== bTrump) return aTrump - bTrump;
                    return hand[b].value - hand[a].value || hand[a].power - hand[b].power;
                });
                return { reveal: false, index: smearCandidates[0] };
            }
            validIndices.sort((a, b) => discardCost(a) - discardCost(b));
            return { reveal: false, index: validIndices[0] };
        } else {
            let winningIndices = validIndices.filter(i => {
                let c = hand[i];
                let isCTrump = (this.trumpRevealed && c.suit === this.trumpSuit);
                let isWTrump = (winningPlay && this.trumpRevealed && winningPlay.card && winningPlay.card.suit === this.trumpSuit);
                if (isCTrump && !isWTrump) return true;
                if (isCTrump && isWTrump && winningPlay.card && c.power > winningPlay.card.power) return true;
                if (!isCTrump && !isWTrump && c.suit === this.leadSuit && winningPlay && winningPlay.card && c.power > winningPlay.card.power) return true;
                return false;
            });

            if (winningIndices.length > 0) {
                if (isLastPlayer) {
                    winningIndices.sort((a, b) => hand[a].power - hand[b].power);
                    return { reveal: false, index: winningIndices[0] };
                } else {
                    let masterWinners = winningIndices.filter(i => this._isCardHighestRemaining(hand[i]));
                    if (masterWinners.length > 0) return { reveal: false, index: masterWinners[0] };
                    winningIndices.sort((a, b) => hand[a].power - hand[b].power);
                    return { reveal: false, index: winningIndices[0] };
                }
            }

            validIndices.sort((a, b) => discardCost(a) - discardCost(b));
            return { reveal: false, index: validIndices[0] };
        }
    }

    playBotDecision(seat, decision) {
        if (this.phase !== 'PLAYING' || this.currentTurn !== seat) return;
        if (decision?.reveal && this.canRevealTrump(seat)) {
            this.revealTrump(seat);
            if (this.canDeclarePair(seat)) this.declarePair(seat);
            decision = this.getAIPlay();
        }
        const valid = this.getValidPlayIndices(seat);
        this.playCard(seat, valid.includes(decision?.index) ? decision.index : valid[0]);
    }

    resolveTrick() {
        if (!this.trickCards || this.trickCards.length !== 4) {
            console.warn(`[resolveTrick] Aborted: trick has ${this.trickCards ? this.trickCards.length : 0} cards (expected 4)`);
            return;
        }
        let winningPlay = this._getCurrentTrickWinner();
        if (!winningPlay) winningPlay = { player: (this.trickCards[0] ? this.trickCards[0].player : 0), card: (this.trickCards[0] ? this.trickCards[0].card : null) };
        let trickPoints = Number(this._countPointsInTrick()) || 0;
        this.stateSeq = (this.stateSeq || 0) + 1;
        
        let winTeam = (winningPlay.player === 0 || winningPlay.player === 2) ? 0 : 1;
        if (this.trumpRevealed) this.tricksWonByTeam[winTeam]++;

        if (winTeam === 0) this.t1TrickPts = (Number(this.t1TrickPts) || 0) + trickPoints;
        else this.t2TrickPts = (Number(this.t2TrickPts) || 0) + trickPoints;

        // Preserve the public cards and trump state as they were when the trick ended.
        let trickHonors = (this.trickCards || [])
            .filter(tc => tc.card && tc.card.value > 0)
            .map(tc => ({
                rank: tc.card.rank,
                suit: tc.card.suit,
                pts: tc.card.value,
                player: tc.player,
                seat: COMPASS_FULL[tc.player] || `Player ${tc.player}`
            }));

        let currentTrickNum = this.roundTricks.length + 1;
        let trickRecord = {
            trickNum: currentTrickNum,
            activeTrump: this.trumpRevealed ? this.trumpSuit : null,
            revealedBy: this.justRevealedByPlayer,
            leader: this.trickCards[0] ? this.trickCards[0].player : 0,
            leaderSeat: this.trickCards[0] ? COMPASS_FULL[this.trickCards[0].player] : 'South',
            winningPlayer: winningPlay.player,
            winningSeat: COMPASS_FULL[winningPlay.player] || `Player ${winningPlay.player}`,
            winningTeam: winTeam + 1,
            winningCard: winningPlay.card ? `${winningPlay.card.rank}${winningPlay.card.suit}` : '',
            points: trickPoints,
            honors: trickHonors,
            plays: (this.trickCards || []).map(tc => ({
                player: tc.player,
                card: tc.card ? { suit: tc.card.suit, rank: tc.card.rank, value: tc.card.value, power: tc.card.power } : null
            })),
            trumpRevealedThisTrick: this.justRevealedInCurrentTrick ? {
                by: this.justRevealedByPlayer,
                seat: COMPASS_FULL[this.justRevealedByPlayer] || `Player ${this.justRevealedByPlayer}`,
                suit: this.trumpSuit
            } : null,
            t1TotalAfter: this.t1TrickPts,
            t2TotalAfter: this.t2TrickPts
        };
        this.roundTricks.push(trickRecord);
        if (this.roundEventLog) {
            this.roundEventLog.tricks.push({
                trickNum: trickRecord.trickNum,
                leadSeat: trickRecord.leader,
                plays: (this.trickCards || []).map(tc => ({
                    player: tc.player,
                    card: tc.card ? `${tc.card.rank}${tc.card.suit}` : '',
                    pts: (tc.card && tc.card.value !== undefined) ? tc.card.value : 0
                })),
                winningPlayer: trickRecord.winningPlayer,
                winningTeam: trickRecord.winningTeam,
                points: trickRecord.points,
                t1Total: trickRecord.t1TotalAfter,
                t2Total: trickRecord.t2TotalAfter
            });
        }
        this.justRevealedInCurrentTrick = false;
        this.justRevealedByPlayer = -1;

        playSound('trick');
        this.log(`🏆 Player ${winningPlay.player} wins trick (+${trickPoints} pts)`);
        this.trickCards = [];
        this.leadSuit = null; 
        this.currentTurn = winningPlay.player;
        
        let totalRemaining = this.players[0].length + this.players[1].length + this.players[2].length + this.players[3].length;
        if (totalRemaining === 0 && this.roundTricks.length >= 8) {
            if (!this.trumpRevealed) this.revealTrump(this.highestBidder, true);
            this.calculateRoundScore();
            if (this.roundEventLog) {
                this.roundEventLog.outcome = {
                    t1Pts: this.t1TrickPts,
                    t2Pts: this.t2TrickPts,
                    contract: this.currentBid,
                    biddingTeam: (this.highestBidder === 0 || this.highestBidder === 2) ? 1 : 2,
                    success: this.roundSuccess
                };
            }
            this.phase = 'ROUND_OVER';
        } else {
            this.phase = 'PLAYING';
        }
    }


    calculateRoundScore() {
        let bidTeam = (this.highestBidder === 0 || this.highestBidder === 2) ? 1 : 2;
        let bidTeamPts = bidTeam === 1 ? this.t1TrickPts : this.t2TrickPts;
        this.roundSuccess = bidTeamPts >= this.currentBid;
        this.gamePointsWon = this.currentBid < 20 ? 1 : (this.currentBid < 25 ? 2 : 3);
        
        if (this.roundSuccess) {
            if (bidTeam === 1) this.t1GamePts += this.gamePointsWon; else this.t2GamePts += this.gamePointsWon;
        } else {
            if (bidTeam === 1) this.t1GamePts -= this.gamePointsWon; else this.t2GamePts -= this.gamePointsWon;
        }
    }

    revealTrump(requesterIndex, autoEndReveal = false) {
        if (this.trumpRevealed) return;
        if (!autoEndReveal && !this.canRevealTrump(requesterIndex)) {
            console.warn(`Illegal trump reveal rejected for player ${requesterIndex}`);
            return;
        }
        this.stateSeq = (this.stateSeq || 0) + 1;
        this.trumpRevealed = true;
        this.justRevealedBy = autoEndReveal ? -1 : requesterIndex;
        if (!autoEndReveal) {
            this.justRevealedInCurrentTrick = true;
            this.justRevealedByPlayer = requesterIndex;
            if (!this.trumpRevealEvent) {
                this.trumpRevealEvent = {
                    trickNum: this.roundTricks.length + 1,
                    player: requesterIndex,
                    seat: COMPASS_FULL[requesterIndex] || `Player ${requesterIndex}`,
                    suit: this.trumpSuit
                };
            }
            if (this.roundEventLog && !this.roundEventLog.trumpReveal) {
                this.roundEventLog.trumpReveal = {
                    trickNum: this.roundTricks.length + 1,
                    player: requesterIndex,
                    seat: COMPASS_FULL[requesterIndex] || `Player ${requesterIndex}`,
                    suit: this.trumpSuit
                };
            }
        }
        playSound('reveal');
        this.log(`🚨 Player ${requesterIndex} revealed Trump: ${this.trumpSuit}!`);
        this.hiddenTrumpCard = null;
        this.hasHiddenTrump = false;
    }

    exportStateForClient(clientSeat) {
        if (typeof PeerManager === 'undefined' || !PeerManager) return null;
        return PeerManager.getSanitizedStateForPeer(this, clientSeat);
    }

    syncFromMasterState(state) {
        if (!state) return;

        if (state.stateSeq !== undefined) {
            this.stateSeq = state.stateSeq;
        }

        // 1. Detect Round Transition: Wipe stale round tricks, anim flags, and deal locks
        let isNewRound = (state.roundId !== undefined && state.roundId !== this.roundId);
        if (isNewRound) {
            this.roundId = state.roundId;
            this.roundTricks = [];
            this.trickCards = [];
            if (typeof ui !== 'undefined' && ui) {
                ui.lastAnimatedDealKey = null;
                if (typeof ui.clearActiveDealAnimation === 'function') ui.clearActiveDealAnimation();
                ui.animatingTrick = false;
                ui.animatingReveal = false;
                ui.pendingMasterState = null;
                ui._lastEndedRoundId = null;
            }
        } else if (state.roundId !== undefined) {
            this.roundId = state.roundId;
        }

        const seatLocal = (typeof mySeat !== 'undefined') ? mySeat : 0;

        if (state.autoPlaySeats) {
            if (typeof window !== 'undefined') window.autoPlaySeats = state.autoPlaySeats;
            else if (typeof autoPlaySeats !== 'undefined') autoPlaySeats = state.autoPlaySeats;
            if (seatLocal !== 99 && seatLocal >= 0 && seatLocal < 4 && typeof document !== 'undefined') {
                const banner = document.getElementById('afk-resume-banner');
                if (banner) banner.style.display = state.autoPlaySeats[seatLocal] ? 'flex' : 'none';
            }
        }

        if (state.turnDeadline !== undefined) {
            this.turnDeadline = state.turnDeadline;
            this.turnDurationMs = state.turnDurationMs || 30000;
        }
        if (state.humanSeats) {
            if (typeof window !== 'undefined') window.humanSeats = state.humanSeats;
            else if (typeof humanSeats !== 'undefined') humanSeats = state.humanSeats;
        }
        if (state.playerCustomNames) {
            if (typeof window !== 'undefined') window.playerCustomNames = state.playerCustomNames;
            else if (typeof playerCustomNames !== 'undefined') playerCustomNames = state.playerCustomNames;
        }

        this.t1TrickPts = state.t1TrickPts || 0; this.t2TrickPts = state.t2TrickPts || 0;
        this.t1GamePts = state.t1GamePts || 0; this.t2GamePts = state.t2GamePts || 0;
        this.currentBid = state.currentBid || 15; this.currentTurn = state.currentTurn !== undefined ? state.currentTurn : 0;

        if (Array.isArray(state.roundTricks)) {
            this.roundTricks = state.roundTricks;
            this.playedCardsHistory = [
                ...state.roundTricks.flatMap(trick => trick.plays),
                ...(state.trickCards || [])
            ].map(play => play.card);
        }

        // Align localTricksCount with master to prevent ghost tricks across rounds
        let localTricksCount = (this.roundTricks || []).length;
        let masterTricksCount = state.roundTricksCount !== undefined ? state.roundTricksCount : localTricksCount;
        if (state.roundTricksCount !== undefined && localTricksCount > masterTricksCount) {
            this.roundTricks.length = masterTricksCount;
            localTricksCount = masterTricksCount;
        }

        // Deal Phase Regression Guard: Never regress client back to DEALING if client already finished this deal
        let isDealRegress = !isNewRound && (
            (state.phase === 'DEALING_1' && this.phase !== 'DEALING_1' && this.phase !== 'LOBBY') ||
            (state.phase === 'DEALING_2' && (this.phase === 'PLAYING' || this.phase === 'TRICK_OVER' || this.phase === 'ROUND_OVER'))
        );

        if (state.phase === 'TRICK_OVER' && localTricksCount > masterTricksCount) {
            // Already resolved this trick locally - keep current playing state
        } else if (!isDealRegress) {
            this.phase = state.phase;
            this.trickCards = state.trickCards || [];
        } else {
            this.trickCards = state.trickCards || [];
        }
        this.leadSuit = state.leadSuit;
        this.trumpRevealed = !!state.trumpRevealed; this.trumpSuit = state.trumpSuit;
        this.highestBidder = state.highestBidder !== undefined ? state.highestBidder : -1;
        this.hasHiddenTrump = !!state.hasHiddenTrump;
        this.trumpSet = !!state.trumpSet;
        this.justRevealedBy = state.justRevealedBy !== undefined ? state.justRevealedBy : -1;
        this.hasPassed = state.hasPassed || [false, false, false, false]; this.playerBids = state.playerBids || [null, null, null, null];
        this.tricksWonByTeam = state.tricksWonByTeam || [0, 0];
        this.roundSuccess = state.roundSuccess; this.gamePointsWon = state.gamePointsWon;
        this.pairDeclared = !!state.pairDeclared; this.pairDeclaringTeam = state.pairDeclaringTeam;
        if (Array.isArray(state.biddingHistory)) {
            this.biddingHistory = state.biddingHistory.map(b => ({ player: b.player, bid: b.bid }));
        }
        if (state.lastPairDeclaration && typeof state.lastPairDeclaration === 'object') {
            this.lastPairDeclaration = { ...state.lastPairDeclaration };
        } else if (!this.pairDeclared) {
            this.lastPairDeclaration = null;
        }
        if (state.trumpRevealEvent && typeof state.trumpRevealEvent === 'object' && this.trumpRevealed) {
            this.trumpRevealEvent = { ...state.trumpRevealEvent };
        }
        if (this.phase === 'ROUND_OVER' && Array.isArray(state.myDeal1) && seatLocal !== 99 && seatLocal >= 0 && seatLocal < 4) {
            if (!Array.isArray(this.deal1Hands) || this.deal1Hands.length !== 4) this.deal1Hands = [[], [], [], []];
            this.deal1Hands[seatLocal] = state.myDeal1.map(c => ({ suit: c.suit, rank: c.rank, value: c.value, power: c.power }));
        }

        if (!this.trumpRevealed && typeof ui !== 'undefined' && ui) ui.uiTrumpRevealed = false;
        if (this.phase !== 'ROUND_OVER' && typeof document !== 'undefined') {
            const endM = document.getElementById('end-modal');
            if (endM) endM.style.display = 'none';
        }
        
        let isDealPhase = (this.phase === 'DEALING_1' || this.phase === 'DEALING_2');
        let sizes = state.handSizes || [0, 0, 0, 0];
        if (seatLocal !== 99 && seatLocal >= 0 && seatLocal < 4) {
            this.players[seatLocal] = state.myHand || []; 
            for(let i=0; i<4; i++) {
                if(i !== seatLocal) this.players[i] = Array.from({ length: sizes[i] || 0 }, () => ({ isNew: isDealPhase }));
            }
        } else {
            for(let i=0; i<4; i++) this.players[i] = Array.from({ length: sizes[i] || 0 }, () => ({ isNew: isDealPhase }));
        }
    }
}
