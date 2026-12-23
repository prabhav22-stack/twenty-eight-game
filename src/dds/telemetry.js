// Compare only the last move. Earlier substitutions could change how others respond.
function lastPlayOptions(trick, later, seat) {
    const {plays, activeTrump, revealedBy} = trick;
    const played = plays[3].card;
    if (plays[3].player !== seat || activeTrump === undefined) return [];
    const cards = [played, ...later.map(t => t.plays.find(p => p.player === seat).card)];
    const lead = plays[0].card.suit;
    const required = cards.some(c => c.suit === lead) ? lead :
        revealedBy === seat && cards.some(c => c.suit === activeTrump) ? activeTrump : null;
    const strength = c => (c.suit === activeTrump ? 20 : c.suit === lead ? 10 : 0) + c.power;
    const best = plays.slice(0, 3).reduce((a,b) => strength(a.card) > strength(b.card) ? a : b);
    const winner = c => strength(c) > strength(best.card) ? seat : best.player;
    if (winner(played) !== trick.winningPlayer || (required && played.suit !== required)) return [];

    const won = trick.winningPlayer % 2 === seat % 2;
    return cards.slice(1).filter(c => !required || c.suit === required).map(card => {
        const wins = winner(card) % 2 === seat % 2;
        const points = trick.points - played.value + card.value;
        const kind = !won && wins ? 'take' : won && wins && points > trick.points ? 'bank'
            : !won && !wins && points < trick.points ? 'save' : null;
        return {kind, card, played, points, trick, winner: winner(card)};
    }).filter(o => o.kind);
}

export function analyzeRound(engine, seat) {
    const {roundTricks: tricks, highestBidder, currentBid, values, power} = engine;
    const validSeat = n => Number.isInteger(n) && n >= 0 && n < 4;
    if (!Array.isArray(tricks) || tricks.length !== 8 || !validSeat(highestBidder)
        || !Number.isInteger(currentBid) || currentBid < 16 || currentBid > 28 || !values || !power) return null;
    const seen = new Set();
    const totals = [0,0];
    let peak, decisive;
    for (const [i,t] of tricks.entries()) {
        if (t?.trickNum !== i+1 || !Array.isArray(t.plays) || t.plays.length !== 4 ||
            !validSeat(t.winningPlayer) || new Set(t.plays.map(p => p?.player)).size !== 4) return null;
        let sum = 0;
        for (const play of t.plays) {
            const c = play?.card;
            if (!validSeat(play?.player) || !c || !['♥','♦','♣','♠'].includes(c.suit) ||
                typeof c.rank !== 'string' || !Object.hasOwn(values,c.rank) || c.value !== values[c.rank] || c.power !== power[c.rank]) return null;
            seen.add(c.rank + c.suit);
            sum += c.value;
        }
        if (sum !== t.points) return null;
        const team = t.winningPlayer % 2;
        totals[team] += sum;
        const target = team === highestBidder % 2 ? currentBid : 29-currentBid;
        if (!decisive && totals[team] >= target) decisive = t;
        if (!peak || sum > peak.points) peak = t;
    }
    if (seen.size !== 32 || totals[0] !== engine.t1TrickPts || totals[1] !== engine.t2TrickPts) return null;
    const options = validSeat(seat) ? tricks.flatMap((t,i) => lastPlayOptions(t,tricks.slice(i+1),seat)) : [];
    const gain = o => o.kind === 'take' ? o.points : Math.abs(o.points-o.trick.points);
    options.sort((a,b) => gain(b)-gain(a) || a.card.power-b.card.power);
    const partner = validSeat(seat) ? (seat+2)%4 : null;
    const support = tricks.filter(t => t.winningPlayer === partner)
        .reduce((n,t) => n+t.plays.find(p => p.player === seat).card.value,0);
    return {tricks, peak, decisive, totals, support, option: options[0], partner};
}
