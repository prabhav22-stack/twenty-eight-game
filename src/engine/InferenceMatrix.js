/**
 * InferenceMatrix - Card Tracking & Belief State Inference
 * Tracks void suits, card counts, bidder leads, and hidden trump priors.
 */
export class InferenceMatrix {
    constructor() {
        this.voidInSuit = [
            { '♠': false, '♥': false, '♣': false, '♦': false },
            { '♠': false, '♥': false, '♣': false, '♦': false },
            { '♠': false, '♥': false, '♣': false, '♦': false },
            { '♠': false, '♥': false, '♣': false, '♦': false }
        ];
        this.playedCards = [];
        this.bidderExcludedTrumps = new Set();
        this.remainingBySuit = {
            '♠': ['J', '9', 'A', '10', 'K', 'Q', '8', '7'],
            '♥': ['J', '9', 'A', '10', 'K', 'Q', '8', '7'],
            '♣': ['J', '9', 'A', '10', 'K', 'Q', '8', '7'],
            '♦': ['J', '9', 'A', '10', 'K', 'Q', '8', '7']
        };
        // Framework 1: Bayesian Prior Distribution over Trump Suits
        this.trumpSuitPriors = { '♠': 0.25, '♥': 0.25, '♦': 0.25, '♣': 0.25 };
        this.allCards = [];
        const suits = ['♠', '♥', '♣', '♦'];
        const ranks = ['7', '8', 'Q', 'K', '10', 'A', '9', 'J'];
        const pts = { 'J': 3, '9': 2, 'A': 1, '10': 1, 'K': 0, 'Q': 0, '8': 0, '7': 0 };
        const pwr = { 'J': 8, '9': 7, 'A': 6, '10': 5, 'K': 4, 'Q': 3, '8': 2, '7': 1 };
        for (let s of suits) {
            for (let r of ranks) {
                this.allCards.push({ suit: s, rank: r, value: pts[r], power: pwr[r] });
            }
        }
    }

    recordBidderLead(suit) {
        const validSuits = ['♠', '♥', '♣', '♦'];
        if (suit && validSuits.includes(suit)) {
            this.bidderExcludedTrumps.add(suit);
            if (this.trumpSuitPriors) {
                this.trumpSuitPriors[suit] = 0.0;
                let tot = 0;
                for (let s of validSuits) {
                    const v = this.trumpSuitPriors[s];
                    if (Number.isFinite(v) && v > 0) tot += v;
                    else this.trumpSuitPriors[s] = 0.0;
                }
                if (tot > 0) {
                    for (let s of validSuits) this.trumpSuitPriors[s] /= tot;
                } else {
                    const remaining = validSuits.filter(s => !this.bidderExcludedTrumps.has(s));
                    if (remaining.length > 0) {
                        for (let s of remaining) this.trumpSuitPriors[s] = 1 / remaining.length;
                    }
                }
            }
        }
    }

    setTrumpSuitPriors(priors) {
        if (!priors || typeof priors !== 'object') return;
        const validSuits = ['♠', '♥', '♣', '♦'];
        const normalized = {};
        let tot = 0;
        for (let s of validSuits) {
            if (this.bidderExcludedTrumps.has(s)) {
                normalized[s] = 0.0;
            } else {
                const v = priors[s];
                normalized[s] = (typeof v === 'number' && Number.isFinite(v) && v > 0) ? v : 0.0;
                tot += normalized[s];
            }
        }
        if (tot > 0) {
            for (let s of validSuits) normalized[s] /= tot;
        } else {
            const remaining = validSuits.filter(s => !this.bidderExcludedTrumps.has(s));
            const fallback = remaining.length > 0 ? remaining : validSuits;
            for (let s of fallback) normalized[s] = 1 / fallback.length;
        }
        this.trumpSuitPriors = normalized;
    }

    sampleSecretTrump(priorsOverride) {
        let priors = (priorsOverride && typeof priorsOverride === 'object')
            ? priorsOverride
            : (this.trumpSuitPriors || { '♠': 0.25, '♥': 0.25, '♦': 0.25, '♣': 0.25 });
        let suits = ['♠', '♥', '♣', '♦'];
        let weights = suits.map(s => {
            if (this.bidderExcludedTrumps.has(s)) return 0;
            const v = priors[s];
            return (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? v : 0.05;
        });
        let total = weights.reduce((a, b) => a + b, 0);
        if (total <= 0) {
            const remaining = suits.filter(s => !this.bidderExcludedTrumps.has(s));
            const pool = remaining.length > 0 ? remaining : suits;
            return pool[Math.floor(Math.random() * pool.length)];
        }
        let r = Math.random() * total;
        let cumulative = 0;
        let lastPositive = suits[0];
        for (let i = 0; i < suits.length; i++) {
            if (weights[i] > 0) lastPositive = suits[i];
            cumulative += weights[i];
            if (r <= cumulative && weights[i] > 0) return suits[i];
        }
        return lastPositive;
    }

    recordCardPlay(playerIndex, card, leadSuit) {
        if (!card || !card.suit || !card.rank) return;
        let alreadyRecorded = false;
        if (this.remainingBySuit[card.suit]) {
            let idx = this.remainingBySuit[card.suit].indexOf(card.rank);
            if (idx !== -1) this.remainingBySuit[card.suit].splice(idx, 1);
            else alreadyRecorded = true;
        }
        if (!alreadyRecorded) {
            this.playedCards.push({ suit: card.suit, rank: card.rank });
        }
        if (leadSuit && card.suit !== leadSuit && this.voidInSuit[playerIndex] && this.voidInSuit[playerIndex][leadSuit] !== undefined) {
            this.voidInSuit[playerIndex][leadSuit] = true;
        }
    }

    isBossCard(card) {
        if (!card || !this.remainingBySuit[card.suit]) return false;
        let rem = this.remainingBySuit[card.suit];
        if (rem.length === 0) return true;
        return rem[0] === card.rank;
    }

    getBossRank(suit) {
        if (!suit || !this.remainingBySuit[suit] || this.remainingBySuit[suit].length === 0) return null;
        return this.remainingBySuit[suit][0];
    }

    isProbableTrump(suit) {
        if (!suit) return false;
        return !this.bidderExcludedTrumps.has(suit);
    }

    sampleHypotheticalWorld(mySeat, myHand, handCounts) {
        const simHands = [[], [], [], []];
        if (typeof mySeat !== 'number' || mySeat < 0 || mySeat > 3) return simHands;
        const safeHand = Array.isArray(myHand) ? myHand.filter(c => c && c.suit && c.rank) : [];
        const safeCounts = Array.isArray(handCounts) ? handCounts : [0, 0, 0, 0];

        const seen = new Set();
        for (let c of this.playedCards) {
            if (c && c.suit && c.rank) seen.add(`${c.rank}${c.suit}`);
        }
        for (let c of safeHand) seen.add(`${c.rank}${c.suit}`);
        const unseen = this.allCards.filter(c => !seen.has(`${c.rank}${c.suit}`));

        for (let i = unseen.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [unseen[i], unseen[j]] = [unseen[j], unseen[i]];
        }
        simHands[mySeat] = [...safeHand];
        const others = [0, 1, 2, 3].filter(s => s !== mySeat);
        const unassigned = [];

        for (let card of unseen) {
            const cands = others.filter(s => {
                const cap = Math.max(0, Number.isFinite(safeCounts[s]) ? safeCounts[s] : 0);
                return simHands[s].length < cap && this.voidInSuit[s] && !this.voidInSuit[s][card.suit];
            });
            if (cands.length > 0) {
                const chosen = cands[Math.floor(Math.random() * cands.length)];
                simHands[chosen].push(card);
            } else {
                unassigned.push(card);
            }
        }
        for (let card of unassigned) {
            const openSeats = others.filter(s => {
                const cap = Math.max(0, Number.isFinite(safeCounts[s]) ? safeCounts[s] : 0);
                return simHands[s].length < cap;
            });
            if (openSeats.length > 0) {
                const chosen = openSeats[Math.floor(Math.random() * openSeats.length)];
                simHands[chosen].push(card);
            }
        }
        return simHands;
    }
}
