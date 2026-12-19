/**
 * stats.js - Career Stats & Elo Rating Engine
 * Tracks win/loss history, streaks, contract success rates, and Elo ranking titles.
 */
// ==================== CAREER STATS & ELO ENGINE ====================
function getCareerStats() {
    let defaultStats = {
        elo: 1200,
        gamesPlayed: 0,
        gamesWon: 0,
        contractsAttempted: 0,
        contractsMade: 0,
        highestBidWon: 0,
        totalTrickPoints: 0,
        currentStreak: 0,
        bestStreak: 0,
        pairsDeclared: 0
    };
    try {
        if (typeof localStorage === 'undefined') return defaultStats;
        let saved = localStorage.getItem('twenty_eight_career_stats');
        if (saved) {
            let parsed = JSON.parse(saved);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const toNonNegInt = (v, fallback = 0) => {
                    const n = Number(v);
                    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
                };
                const rawElo = Number(parsed.elo);
                return {
                    elo: Number.isFinite(rawElo) ? Math.max(800, Math.round(rawElo)) : defaultStats.elo,
                    gamesPlayed: toNonNegInt(parsed.gamesPlayed),
                    gamesWon: toNonNegInt(parsed.gamesWon),
                    contractsAttempted: toNonNegInt(parsed.contractsAttempted),
                    contractsMade: toNonNegInt(parsed.contractsMade),
                    highestBidWon: toNonNegInt(parsed.highestBidWon),
                    totalTrickPoints: toNonNegInt(parsed.totalTrickPoints),
                    currentStreak: toNonNegInt(parsed.currentStreak),
                    bestStreak: toNonNegInt(parsed.bestStreak),
                    pairsDeclared: toNonNegInt(parsed.pairsDeclared)
                };
            }
        }
    } catch(e) {}
    return defaultStats;
}

function saveCareerStats(stats) {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('twenty_eight_career_stats', JSON.stringify(stats));
        }
    } catch(e) {}
}

function getEloRankTitle(elo) {
    const safeElo = Number.isFinite(Number(elo)) ? Number(elo) : 1200;
    if (safeElo < 1100) return 'Apprentice ♠';
    if (safeElo < 1300) return 'Club Challenger ♣';
    if (safeElo < 1500) return 'Diamond Tactician ♦';
    if (safeElo < 1700) return 'Heart Master ♥';
    return 'Grandmaster of 28 👑';
}

function recordMatchInCareer(isWin, humanBidder, bidWon, currentBid, trickPtsScored, diffLevel) {
    let s = getCareerStats();
    const safeBid = Number.isFinite(Number(currentBid)) ? Number(currentBid) : 0;
    const safePts = Number.isFinite(Number(trickPtsScored)) ? Math.max(0, Math.round(Number(trickPtsScored))) : 0;
    s.gamesPlayed++;
    if (isWin) {
        s.gamesWon++;
        s.currentStreak++;
        if (s.currentStreak > s.bestStreak) s.bestStreak = s.currentStreak;
    } else {
        s.currentStreak = 0;
    }

    if (humanBidder) {
        s.contractsAttempted++;
        if (bidWon) {
            s.contractsMade++;
            if (safeBid > s.highestBidWon) s.highestBidWon = safeBid;
        }
    }

    s.totalTrickPoints += safePts;

    // Dynamic Elo Rating update
    let kFactor = diffLevel === 'hard' ? 24 : (diffLevel === 'medium' ? 16 : 10);
    let eloDelta = isWin ? kFactor : -Math.round(kFactor * 0.75);
    const baseElo = Number.isFinite(s.elo) ? s.elo : 1200;
    s.elo = Math.max(800, baseElo + eloDelta);

    saveCareerStats(s);
}

function recordPairDeclaredInCareer() {
    let s = getCareerStats();
    s.pairsDeclared = (s.pairsDeclared || 0) + 1;
    saveCareerStats(s);
}

function openStatsModal() {
    if (typeof document === 'undefined') return;
    let s = getCareerStats();
    let modal = document.getElementById('stats-modal');
    if (!modal) return;
    const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.innerText = val;
    };
    
    setText('stats-elo-num', s.elo);
    setText('stats-rank-title', getEloRankTitle(s.elo));
    setText('stats-matches-won', `${s.gamesWon} / ${s.gamesPlayed}`);
    let winRate = s.gamesPlayed > 0 ? Math.round((s.gamesWon / s.gamesPlayed) * 100) : 0;
    setText('stats-win-rate', `Win Rate: ${winRate}%`);
    setText('stats-current-streak', `${s.currentStreak} 🔥`);
    setText('stats-best-streak', `Best: ${s.bestStreak}`);
    setText('stats-contracts-made', `${s.contractsMade} / ${s.contractsAttempted}`);
    let cRate = s.contractsAttempted > 0 ? Math.round((s.contractsMade / s.contractsAttempted) * 100) : 0;
    setText('stats-contracts-rate', `Success: ${cRate}%`);
    setText('stats-total-pts', s.totalTrickPoints);
    setText('stats-pairs-declared', `K-Q Pairs: ${s.pairsDeclared}`);
    
    modal.style.display = 'flex';
}

function closeStatsModal() {
    if (typeof document === 'undefined') return;
    let modal = document.getElementById('stats-modal');
    if (modal) modal.style.display = 'none';
}



export {
    getCareerStats,
    saveCareerStats,
    getEloRankTitle,
    recordMatchInCareer,
    recordPairDeclaredInCareer,
    openStatsModal,
    closeStatsModal
};
