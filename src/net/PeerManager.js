/**
 * PeerManager & State Redaction
 * Enforces host-authoritative state projections so connected peers
 * cannot inspect opponent hands or secret trumps via Chrome DevTools or network sniffing.
 */
export class PeerManager {
    /**
     * Projects a strictly sanitized, player-specific view of the game state.
     * @param {object} masterEngine - The authoritative TwentyEightEngine on the host
     * @param {number} clientSeat - The seat index of the recipient (0: South, 1: East, 2: North, 3: West, 99: Spectator)
     * @returns {object} Sanitized state projection safe to transmit across WebRTC
     */
    static getSanitizedStateForPeer(masterEngine, clientSeat) {
        if (!masterEngine) return null;

        const players = Array.isArray(masterEngine.players) ? masterEngine.players : [];
        const handSizes = [
            Array.isArray(players[0]) ? players[0].length : 0,
            Array.isArray(players[1]) ? players[1].length : 0,
            Array.isArray(players[2]) ? players[2].length : 0,
            Array.isArray(players[3]) ? players[3].length : 0
        ];

        const isValidPlayerSeat = Number.isInteger(clientSeat) && clientSeat >= 0 && clientSeat < 4;
        let clientHand = [];
        if (isValidPlayerSeat && Array.isArray(players[clientSeat])) {
            clientHand = players[clientSeat]
                .filter(card => card && typeof card === 'object')
                .map(card => ({
                    suit: card.suit,
                    rank: card.rank,
                    value: card.value,
                    power: card.power
                }));
        }

        const trumpRevealed = !!masterEngine.trumpRevealed;
        const canSeeTrump = trumpRevealed || (isValidPlayerSeat && clientSeat === masterEngine.highestBidder);
        const projectedTrumpSuit = canSeeTrump ? (masterEngine.trumpSuit || null) : null;

        const safeAutoPlay = (typeof autoPlaySeats !== 'undefined' && Array.isArray(autoPlaySeats))
            ? autoPlaySeats.slice(0, 4)
            : ((typeof window !== 'undefined' && Array.isArray(window.autoPlaySeats)) ? window.autoPlaySeats.slice(0, 4) : [false, false, false, false]);
        const safeHumanSeats = (typeof humanSeats !== 'undefined' && Array.isArray(humanSeats))
            ? humanSeats.slice()
            : ((typeof window !== 'undefined' && Array.isArray(window.humanSeats)) ? window.humanSeats.slice() : [0]);
        const safeCustomNames = (typeof playerCustomNames !== 'undefined' && Array.isArray(playerCustomNames))
            ? playerCustomNames.slice(0, 4)
            : ((typeof window !== 'undefined' && Array.isArray(window.playerCustomNames)) ? window.playerCustomNames.slice(0, 4) : ["SOUTH", "EAST", "NORTH", "WEST"]);

        return {
            speedMultiplier: (typeof window !== 'undefined' && window.GAME_SPEED_MULTIPLIER) || 1.0,
            roundId: masterEngine.roundId || 1,
            stateSeq: masterEngine.stateSeq || 1,
            t1TrickPts: masterEngine.t1TrickPts,
            t2TrickPts: masterEngine.t2TrickPts,
            t1GamePts: masterEngine.t1GamePts,
            t2GamePts: masterEngine.t2GamePts,
            currentBid: masterEngine.currentBid,
            currentTurn: masterEngine.currentTurn,
            phase: masterEngine.phase,
            trickCards: (Array.isArray(masterEngine.trickCards) ? masterEngine.trickCards : [])
                .filter(tc => tc && tc.card && typeof tc.card === 'object')
                .map(tc => ({
                    card: { suit: tc.card.suit, rank: tc.card.rank, value: tc.card.value, power: tc.card.power },
                    player: tc.player
                })),
            leadSuit: masterEngine.leadSuit,
            myHand: clientHand,
            handSizes: handSizes,
            trumpRevealed: trumpRevealed,
            trumpSuit: projectedTrumpSuit,
            highestBidder: masterEngine.highestBidder,
            hasHiddenTrump: (!trumpRevealed && !!masterEngine.trumpSuit),
            trumpSet: !!masterEngine.trumpSuit,
            justRevealedBy: masterEngine.justRevealedBy,
            hasPassed: Array.isArray(masterEngine.hasPassed) ? masterEngine.hasPassed.slice(0, 4) : [false, false, false, false],
            playerBids: Array.isArray(masterEngine.playerBids) ? masterEngine.playerBids.slice(0, 4) : [null, null, null, null],
            tricksWonByTeam: Array.isArray(masterEngine.tricksWonByTeam) ? masterEngine.tricksWonByTeam.slice(0, 2) : [0, 0],
            roundSuccess: masterEngine.roundSuccess,
            gamePointsWon: masterEngine.gamePointsWon,
            pairDeclared: masterEngine.pairDeclared,
            pairDeclaringTeam: masterEngine.pairDeclaringTeam,
            lastPairDeclaration: (masterEngine.pairDeclared && trumpRevealed && masterEngine.lastPairDeclaration && typeof masterEngine.lastPairDeclaration === 'object')
                ? {
                    player: masterEngine.lastPairDeclaration.player,
                    team: masterEngine.lastPairDeclaration.team,
                    oldBid: masterEngine.lastPairDeclaration.oldBid,
                    newBid: masterEngine.lastPairDeclaration.newBid,
                    suit: masterEngine.lastPairDeclaration.suit,
                    trickNum: masterEngine.lastPairDeclaration.trickNum
                }
                : null,
            trumpRevealEvent: (trumpRevealed && masterEngine.trumpRevealEvent && typeof masterEngine.trumpRevealEvent === 'object')
                ? {
                    trickNum: masterEngine.trumpRevealEvent.trickNum,
                    player: masterEngine.trumpRevealEvent.player,
                    seat: masterEngine.trumpRevealEvent.seat,
                    suit: masterEngine.trumpRevealEvent.suit
                }
                : null,
            biddingHistory: Array.isArray(masterEngine.biddingHistory)
                ? masterEngine.biddingHistory
                    .filter(b => b && typeof b === 'object')
                    .map(b => ({ player: b.player, bid: b.bid }))
                : [],
            myDeal1: (masterEngine.phase === 'ROUND_OVER' && isValidPlayerSeat && Array.isArray(masterEngine.deal1Hands) && Array.isArray(masterEngine.deal1Hands[clientSeat]))
                ? masterEngine.deal1Hands[clientSeat]
                    .filter(c => c && typeof c === 'object')
                    .map(c => ({ suit: c.suit, rank: c.rank, value: c.value, power: c.power }))
                : null,
            // Only completed tricks are public. A rejoining player needs these
            // to reconstruct the tracker and the last-trick view.
            roundTricks: (masterEngine.roundTricks || []).map(t => ({
                activeTrump: t.activeTrump, revealedBy: t.revealedBy,
                trickNum: t.trickNum, leader: t.leader, winningPlayer: t.winningPlayer,
                winningTeam: t.winningTeam, points: t.points, winningCard: t.winningCard,
                t1TotalAfter: t.t1TotalAfter, t2TotalAfter: t.t2TotalAfter,
                plays: (t.plays || []).map(({player, card}) => ({
                    player, card: {rank: card.rank, suit: card.suit, value: card.value, power: card.power}
                }))
            })),
            roundTricksCount: Array.isArray(masterEngine.roundTricks) ? masterEngine.roundTricks.length : 0,
            autoPlaySeats: safeAutoPlay,
            humanSeats: safeHumanSeats,
            playerCustomNames: safeCustomNames,
            turnDeadline: masterEngine.turnDeadline || null,
            turnDurationMs: masterEngine.turnDurationMs || 30000
        };
    }
}
