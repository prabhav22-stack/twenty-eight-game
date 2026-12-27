import { analyzeRound, cardStrength, formatRoundSummaryText } from '../dds/telemetry.js';
import { I18N as defaultI18N, currentLang as defaultLang } from './i18n.js';

function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isRedSuit(suit) {
    return suit === '♥' || suit === '♦';
}

function cardChipHtml(card, extraClass = '') {
    if (!card) return '';
    const red = isRedSuit(card.suit) ? ' suit-red' : ' suit-ink';
    return `<span class="ta-card${red}${extraClass ? ' ' + extraClass : ''}">${escapeHtml(card.rank)}${escapeHtml(card.suit)}</span>`;
}

function suitSpanHtml(suit) {
    const red = isRedSuit(suit) ? ' suit-red' : ' suit-ink';
    return `<span class="${red}">${escapeHtml(suit)}</span>`;
}

function seatName(names, idx, hi) {
    const fallback = hi
        ? ['दक्षिण', 'पूर्व', 'उत्तर', 'पश्चिम']
        : ['South', 'East', 'North', 'West'];
    const raw = (Array.isArray(names) && names[idx]) ? names[idx] : (fallback[idx] || `P${idx}`);
    return escapeHtml(raw);
}

function seatShort(names, idx) {
    const fallback = ['S', 'E', 'N', 'W'];
    const raw = (Array.isArray(names) && names[idx]) ? String(names[idx]).trim() : '';
    if (!raw) return fallback[idx] || `P${idx}`;
    return escapeHtml(raw.length > 9 ? raw.slice(0, 8) + '…' : raw);
}

// Only the fourth player knows the outcome of a substitution on this trick.
function coachingHtml(entry, hi, hasComparison = false) {
    const d = entry.ddsDecision;
    if (d?.regret === 0) {
        return `<div class="ta-insp-note is-good">${hi ? 'सभी पत्ते देखकर भी किसी और चाल से बेहतर अंतिम स्कोर नहीं मिलता।' : 'With all cards visible and best play, your choice tied or beat every alternative.'}</div>`;
    }
    const move = d || entry.option;
    if (!move) return '';
    const played = move.played;
    const other = d ? d.optimal : move.card;
    const from = cardChipHtml(played);
    const to = cardChipHtml(other);
    const pos = d ? d.seatPos - 1 : 3;
    const lead = entry.plays[0].card.suit;
    const strength = c => cardStrength(c, lead, entry.activeTrump);
    const prior = entry.plays.slice(0, pos).reduce((best, p) =>
        !best || strength(p.card) > strength(best.card) ? p : best, null);
    const high = prior && cardChipHtml(prior.card);
    const wins = prior && strength(other) > strength(prior.card);
    const playedWins = prior && strength(played) > strength(prior.card);
    const partnerAhead = prior && prior.player % 2 === entry.plays[pos].player % 2;
    const last = pos === 3;
    let why, tip;
    if (wins && !playedWins && !partnerAhead) {
        const cut = other.suit === entry.activeTrump && prior.card.suit !== other.suit;
        why = hi ? `${to} ${cut ? 'हुकुम है और' : 'उसी रंग में बड़ा है और'} ${high} को हराता है। ${from} से आप पीछे रहते।`
            : `${to} ${cut ? 'is trump, so it beats' : 'ranks above'} ${high}. ${from} leaves the opponent ahead.`;
        tip = cut
            ? (hi ? 'रंग न हो तो मेज़ के अंक गिनें। बड़ी चाल काटने के लिए सबसे छोटा जीतने वाला हुकुम देखें।' : 'When you’re out of the led suit, count the points on the table. Look for the lowest trump that can take them.')
            : (hi ? 'पहले सबसे बड़ा पत्ता देखें। जैक के बाद नौ आता है, फिर इक्का।' : 'Check the highest card first. A Jack beats a 9, and a 9 beats an Ace.');
    } else if (last && !wins && !playedWins && !partnerAhead && other.value < played.value) {
        why = hi ? `दोनों पत्ते ${high} से हारते हैं। ${to} से आप ${played.value - other.value} अंक कम देते हैं।`
            : `Neither card beats ${high}. Playing ${to} gives away ${played.value - other.value} fewer ${played.value - other.value === 1 ? 'point' : 'points'}.`;
        tip = hi ? 'आखिरी बारी में हार तय हो तो सबसे कम अंक वाला वैध पत्ता चुनें।' : 'When you play last and cannot win, discard the lowest-value card you can legally play.';
    } else if (last && (partnerAhead || (wins && playedWins)) && other.value > played.value) {
        why = hi ? `दोनों पत्तों से टीम जीतती है। ${to} के ${other.value} अंक हैं और ${from} के ${played.value}।`
            : `Your team wins either way. ${to} adds ${other.value} to the trick, compared with ${played.value} from ${from}.`;
        tip = hi ? 'जब साथी की जीत तय हो तो ऐसा अंक वाला पत्ता दें जो बाद में खो सकते हैं।' : 'When your side is certain to win, add points from a card you might lose later.';
    } else if (last && partnerAhead && wins !== playedWins) {
        why = hi ? `साथी का ${high} आगे है। ${to} खेलने पर अगली चाल ${wins ? 'आप' : 'साथी'} शुरू करेंगे।`
            : `Your partner’s ${high} is ahead. With ${to}, ${wins ? 'you take the lead from your partner' : 'your partner keeps the lead'} for the next trick.`;
        tip = hi ? 'साथी का पत्ता काटने से पहले सोचें कि अगली चाल किसे शुरू करनी चाहिए।'
            : 'Before overtaking your partner, check which of you can make better use of the next lead.';
    } else if (pos === 0 && played.suit !== other.suit) {
        why = hi ? `${to} से शुरुआत करने पर ${escapeHtml(other.suit)} वाले खिलाड़ियों को वही रंग खेलना होगा। आपके पास ${from} बचता है।`
            : `Leading ${to} forces anyone holding ${escapeHtml(other.suit)} to follow that suit. You keep ${from} for later.`;
        tip = hi ? 'पहला पत्ता चुनते समय पिछली चालें याद करें। किसने इस रंग की जगह दूसरा रंग खेला था?'
            : 'Before leading, recall who discarded another suit last time. A player out of this suit may be able to trump it.';
    } else if (played.suit === entry.activeTrump && other.suit !== played.suit) {
        why = hi ? `${to} खेलने पर ${from} हुकुम बचता है।` : `Playing ${to} keeps ${from} available to trump a later trick.`;
        tip = hi ? 'हुकुम खर्च करने से पहले देखें कि साथी आगे है या नहीं और कितने अंक दाँव पर हैं।' : 'Before spending a trump, check who is ahead and how many points are at stake.';
    } else if (other.suit === played.suit && other.power < played.power) {
        why = hi ? `${to} से उसी रंग का बड़ा पत्ता ${from} बाद के लिए बचता है।` : `${to} keeps the stronger ${from} in your hand.`;
        tip = hi ? 'देखें कि कौन से बड़े पत्ते निकल चुके हैं। छोटा पत्ता काफी हो तो बड़ा बचाएँ।' : 'Count the higher cards already played in this suit. If a smaller card does the job, keep the higher one for later.';
    } else {
        why = hi ? `${to} खेलने से ${from} अगली चालों के लिए बचता है।` : `Playing ${to} leaves you with ${from} for the remaining tricks.`;
        tip = hi ? 'हर विकल्प के बाद बचे पत्ते देखें। सोचें कि अगली चाल कौन शुरू करेगा और आप किस रंग में जीत सकते हैं।' : 'Compare the cards you would have left. Who could lead next, and which suit could you still win?';
    }
    const outcome = d
        ? (hi ? `सभी पत्ते खुले हों और सब सर्वोत्तम खेलें तो आपकी टीम का अंतिम स्कोर ${d.actualTotal} की जगह ${d.bestTotal} होता।`
            : `With all hands visible and best play from here, your team finishes on ${d.bestTotal} instead of ${d.actualTotal}.`)
        : (hi ? `इस चाल में ${move.kind === 'save' ? 'विरोधी' : 'आपकी टीम'} को ${move.points} अंक मिलते।`
            : `${move.kind === 'save' ? 'Opponents' : 'Your team'} would take ${move.points} on this trick alone.`);
    return `<div class="play-reason">
        ${hasComparison ? '' : `<div>${hi ? 'आपने खेला' : 'Played'} ${from} · ${hi ? 'विकल्प' : 'Alternative'} ${to}</div>`}
        <p><b>${hi ? 'क्यों' : 'Why this card'}</b>${why} ${outcome}</p>
        <p><b>${hi ? 'अगली बार' : 'Next time'}</b>${tip}</p>
    </div>`;
}

function buildInspectorHtml(entry, names, hi, isPlayer, seat) {
    if (!entry) return '';
    const winName = seatName(names, entry.winningPlayer, hi);
    const badges = [];
    if (entry.isRevealTrick) badges.push(`<span class="ta-tag tag-gold">${hi ? 'हुकुम खुला' : 'Reveal'}</span>`);
    if (entry.isTrumpCut) badges.push(`<span class="ta-tag tag-mint">${hi ? 'हुकुम कट' : 'Cut'}</span>`);
    if (entry.isPairTrick) badges.push(`<span class="ta-tag tag-gold">${hi ? 'K-Q जोड़ी' : 'K-Q Pair'}</span>`);
    if (entry.isDecisive) badges.push(`<span class="ta-tag tag-gold">${hi ? 'निर्णायक' : 'Key'}</span>`);
    if (entry.isPeak) badges.push(`<span class="ta-tag tag-ink">${hi ? 'सर्वाधिक अंक' : 'Peak'}</span>`);

    const playsHtml = entry.plays.map(p => {
        const isWin = p.player === entry.winningPlayer;
        const isMe = isPlayer && p.player === seat;
        const red = isRedSuit(p.card.suit) ? ' suit-red' : ' suit-ink';
        return `<div class="ta-play-cell${isWin ? ' is-win' : ''}${isMe ? ' is-me' : ''}">
            <span class="ta-play-seat">${seatShort(names, p.player)}</span>
            <strong class="ta-play-rank${red}">${escapeHtml(p.card.rank)}${escapeHtml(p.card.suit)}</strong>
            <span class="ta-play-pts">${p.card.value > 0 ? `+${p.card.value}` : '0'}</span>
        </div>`;
    }).join('');

    const noteHtml = coachingHtml(entry, hi);

    return `<div class="ta-insp-head">
        <span><b>${hi ? 'चाल' : 'Trick'} ${entry.trickNum}</b> · ${winName} <strong>+${entry.points}</strong></span>
        <span class="ta-badges">${badges.join('')}</span>
    </div>
    <div class="ta-plays-grid">${playsHtml}</div>
    <div class="ta-insp-foot">${hi ? 'बोली टीम कुल' : 'Bidding team'}: <b>${entry.bidderAfter}</b> (${entry.paceDelta >= 0 ? '+' : ''}${entry.paceDelta} ${hi ? 'पेस' : 'vs pace'})</div>
    ${noteHtml}`;
}

function buildMomentumSvg(report, hi, selectedTrick) {
    const { trickLedger, auction, trumpAudit, dds } = report;
    const W = 360;
    const H = 152;
    const padL = 28;
    const padR = 14;
    const padT = 16;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const xOf = n => padL + (n / 8) * plotW;
    const yOf = v => padT + plotH - (Math.max(0, Math.min(28, v)) / 28) * plotH;

    const targetY = yOf(auction.target);
    const gridLines = [0, 7, 14, 21, 28].map(v => {
        const y = yOf(v);
        const showLabel = v === 0 || v === 14 || v === 28;
        return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="ta-grid"/>` +
            (showLabel ? `<text x="${padL - 5}" y="${(y + 3).toFixed(1)}" class="ta-axis" text-anchor="end">${v}</text>` : '');
    }).join('');

    const pts = [{ x: xOf(0), y: yOf(0) }, ...trickLedger.map(t => ({ x: xOf(t.trickNum), y: yOf(t.bidderAfter) }))];
    const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L${xOf(8).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(0).toFixed(1)},${yOf(0).toFixed(1)} Z`;

    const paceLine = `M${xOf(0).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(8).toFixed(1)},${targetY.toFixed(1)}`;

    let parPath = '';
    if (dds.available && dds.startTrick !== null) {
        const parPoints = [];
        for (const t of trickLedger) {
            if (t.ddsParBidderAfter !== null) {
                const startX = xOf(t.trickNum - 1);
                const startY = yOf(t.trickNum === 1 ? 0 : trickLedger[t.trickNum - 2].bidderAfter);
                if (parPoints.length === 0) parPoints.push({ x: startX, y: startY });
                parPoints.push({ x: xOf(t.trickNum), y: yOf(t.ddsParBidderAfter) });
            }
        }
        if (parPoints.length >= 2) {
            // Flat projection line showing final par value across remaining tricks
            const startX = xOf(dds.startTrick - 1);
            const parY = yOf(dds.parBidder);
            parPath = `<line x1="${startX.toFixed(1)}" y1="${parY.toFixed(1)}" x2="${xOf(8).toFixed(1)}" y2="${parY.toFixed(1)}" class="ta-par-line"/>` +
                `<circle cx="${xOf(8).toFixed(1)}" cy="${parY.toFixed(1)}" r="3" class="ta-par-dot"/>`;
        }
    }

    const revealLine = (trumpAudit.revealedTrick && !trumpAudit.wasAutoEnd)
        ? `<line x1="${xOf(trumpAudit.revealedTrick).toFixed(1)}" y1="${padT}" x2="${xOf(trumpAudit.revealedTrick).toFixed(1)}" y2="${H - padB}" class="ta-reveal-line"/>` +
          `<text x="${xOf(trumpAudit.revealedTrick).toFixed(1)}" y="${padT - 4}" class="ta-reveal-lbl" text-anchor="middle">${escapeHtml(trumpAudit.suit || 'T')}</text>`
        : '';

    const dots = trickLedger.map(t => {
        const cx = xOf(t.trickNum).toFixed(1);
        const cy = yOf(t.bidderAfter).toFixed(1);
        const isMistake = Boolean((t.ddsDecision && t.ddsDecision.regret >= 1) || t.option);
        const cls = [
            'ta-dot',
            t.winningTeam === auction.bidTeam ? 'is-bidder' : 'is-def',
            t.isDecisive ? 'is-decisive' : '',
            isMistake ? 'is-slip' : '',
            t.trickNum === selectedTrick ? 'is-selected' : ''
        ].filter(Boolean).join(' ');
        const r = t.isDecisive ? 5.2 : (isMistake ? 4.8 : 3.8);
        return `<g class="ta-dot-hit" data-trick-select="${t.trickNum}" role="button" tabindex="0" aria-label="${hi ? 'चाल' : 'Trick'} ${t.trickNum}">
            <circle cx="${cx}" cy="${cy}" r="11" fill="transparent"/>
            <circle cx="${cx}" cy="${cy}" r="${r}" class="${cls}"/>
            <text x="${cx}" y="${H - 8}" class="ta-axis" text-anchor="middle">${t.trickNum}</text>
        </g>`;
    }).join('');

    return `<svg class="ta-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${hi ? 'अंक गति ग्राफ' : 'Contract momentum chart'}">
        <defs>
            <linearGradient id="taScoreGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#f6d695" stop-opacity="0.34"/>
                <stop offset="100%" stop-color="#f6d695" stop-opacity="0.02"/>
            </linearGradient>
        </defs>
        ${gridLines}
        <line x1="${padL}" y1="${targetY.toFixed(1)}" x2="${W - padR}" y2="${targetY.toFixed(1)}" class="ta-target-line"/>
        <text x="${padL + 4}" y="${(targetY <= padT + 14 ? targetY + 11 : targetY - 4).toFixed(1)}" class="ta-target-lbl" text-anchor="start">${hi ? 'लक्ष्य' : 'Target'} ${auction.target}</text>
        <path d="${paceLine}" class="ta-pace-line"/>
        ${parPath}
        ${revealLine}
        <path d="${areaPath}" fill="url(#taScoreGrad)"/>
        <path d="${linePath}" class="ta-score-line"/>
        ${dots}
    </svg>`;
}

function buildSummaryTabHtml(report, names, hi) {
    const { auction, trickLedger, bestDecision, partnership, trumpAudit, playPatterns } = report;
    const name = n => seatName(names, n, hi);
    const team = auction.bidTeam === 0 ? 'N + S' : 'E + W';
    const biddingSide = report.seat === 99 ? team : report.seat % 2 === auction.bidTeam
        ? (hi ? 'आपकी टीम' : 'Your team') : (hi ? 'विरोधी टीम' : 'Opponents');
    const key = trickLedger.find(t => t.isDecisive) || trickLedger.find(t => t.isPeak);
    const result = auction.made ? (hi ? 'लक्ष्य पूरा हुआ' : 'Target reached') : (hi ? 'बोली हारी' : 'Bid stopped');
    const score = `<section class="review-score">
        <div>${biddingSide} · ${hi ? 'बोली' : 'Bid by'} ${name(auction.bidder)}</div>
        <strong>${auction.score} <small>/ ${auction.bid} ${hi ? 'अंक' : 'points needed'}</small></strong>
        <meter min="0" max="${auction.bid}" value="${Math.min(auction.bid,auction.score)}" aria-label="${biddingSide}"></meter>
        <p>${result} · ${hi ? 'चाल' : 'Trick'} ${key.trickNum}</p>
        ${name(key.winningPlayer)} ${cardChipHtml(key.winningCard)} +${key.points}
    </section>`;

    let focus = key;
    let title = hi ? 'सबसे अधिक अंक' : 'Biggest trick';
    let comparison = '';
    let advice;
    const d = bestDecision?.data;
    const swap = (played, other) => `<div class="review-swap">
        <span>${hi ? 'आपने खेला' : 'You played'}${cardChipHtml(played)}</span>
        <span aria-hidden="true">→</span>
        <span>${hi ? 'दूसरा विकल्प' : 'Alternative'}${cardChipHtml(other)}</span></div>`;
    if (bestDecision?.source === 'dds' || bestDecision?.source === 'last_play') {
        focus = trickLedger[(d.trickNum ?? d.trick.trickNum) - 1];
        title = hi ? 'आपकी चाल' : 'Your choice';
        comparison = swap(d.played, d.optimal ?? d.card);
        advice = coachingHtml(focus, hi, true);
    } else if (playPatterns.bestFeed) {
        const feed = playPatterns.bestFeed;
        focus = trickLedger[feed.trickNum - 1];
        title = hi ? 'साथी का साथ' : 'Helping your partner';
        advice = hi ? `आपके ${cardChipHtml(feed.card)} से साथी की जीत में ${feed.card.value} अंक जुड़े।`
            : `Your ${cardChipHtml(feed.card)} contributed ${feed.card.value} of the ${focus.points} points your partner won here.`;
    } else {
        focus = trickLedger.find(t => t.isPeak);
        const lead = focus.plays[0];
        advice = hi ? `पहला पत्ता ${cardChipHtml(lead.card)} था। ${name(focus.winningPlayer)} ने ${cardChipHtml(focus.winningCard)} से ${focus.points} अंक जीते।`
            : `${name(lead.player)} led ${cardChipHtml(lead.card)}. ${name(focus.winningPlayer)} won ${focus.points} points with ${cardChipHtml(focus.winningCard)}${focus.isTrumpCut ? ' by playing trump' : ''}.`;
    }
    const lesson = `<section class="review-play"><h4>${title} · ${hi ? 'चाल' : 'Trick'} ${focus.trickNum}</h4>
        ${comparison}${comparison ? advice : `<p>${advice}</p>`}
        <button type="button" data-review-trick="${focus.trickNum}">${hi ? 'चारों पत्ते देखें' : 'See all four cards'} →</button></section>`;
    const teamwork = report.seat === 99 ? '' : `<p class="review-team">${hi
        ? `आपकी टीम ने 8 में से ${partnership.combinedTricks} चालें जीतीं। साथी की जीत में आपके पत्तों से ${partnership.supportPts} अंक मिले।`
        : `Your team won ${partnership.combinedTricks} of 8 tricks. Your cards added ${partnership.supportPts} points to tricks your partner won.`}</p>`;

    const facts = [];
    if (trumpAudit.suit) {
        const revWho = trumpAudit.wasAutoEnd
            ? (hi ? 'पूरे दौर में गुप्त रहा' : 'Stayed hidden all round')
            : `${hi ? 'चाल' : 'T'}${trumpAudit.revealedTrick} · ${seatName(names, trumpAudit.revealedBy, hi)} (${trumpAudit.trickPointsAtReveal}p, ${trumpAudit.revealerWonTrick ? (hi ? 'जीता' : 'won') : (hi ? 'हारा' : 'lost')})`;
        facts.push(`<div class="ta-fact"><span class="ta-fact-k">${hi ? 'हुकुम' : 'Trump'} ${suitSpanHtml(trumpAudit.suit)}</span><span class="ta-fact-v">${revWho}</span></div>`);
    }
    if (auction.pair) {
        const p = auction.pair;
        const delta = p.delta > 0 ? `+${p.delta}` : String(p.delta);
        const shiftTxt = p.oldBid === p.newBid
            ? (hi ? `लक्ष्य ${p.newBid} (सीमा)` : `Stayed ${p.newBid} (cap)`)
            : `${p.oldBid} → ${p.newBid} (${delta})`;
        facts.push(`<div class="ta-fact"><span class="ta-fact-k">${hi ? 'K-Q जोड़ी' : 'Royal Pair'}</span><span class="ta-fact-v">${seatName(names, p.player, hi)} · ${shiftTxt}${p.changedOutcome ? ` · <b>${hi ? 'नतीजा बदला' : 'Flipped result'}</b>` : ''}</span></div>`);
    }
    if (auction.sequence.length > 0) {
        const seqChips = auction.sequence.map(b =>
            `<span class="ta-seq-chip${b.bid === 'Pass' ? ' is-pass' : ''}">${seatShort(names, b.player)} ${b.bid === 'Pass' ? (hi ? 'पास' : 'Pass') : b.bid}</span>`
        ).join('');
        const d1 = auction.deal1
            ? ` · ${hi ? 'प्रारंभिक 4' : 'Deal 1'}: ${auction.deal1.pts}p${trumpAudit.suit ? `, ${auction.deal1.trumps}${suitSpanHtml(trumpAudit.suit)}` : ''}`
            : '';
        facts.push(`<div class="ta-fact ta-fact-stack"><span class="ta-fact-k">${hi ? 'नीलामी' : 'Auction'}${auction.forcedAllPass ? ` (${hi ? 'सब पास→16' : 'all pass→16'})` : ''}${d1}</span><div class="ta-seq-row">${seqChips}</div></div>`);
    }
    if (report.seat !== 99 && playPatterns.bestFeed) {
        const bf = playPatterns.bestFeed;
        facts.push(`<div class="ta-fact"><span class="ta-fact-k">${hi ? 'सर्वोत्तम सहयोग' : 'Partner support'}</span><span class="ta-fact-v">${hi ? 'चाल' : 'T'}${bf.trickNum} · ${cardChipHtml(bf.card)} (+${bf.card.value}) → ${seatName(names, partnership.partner, hi)}</span></div>`);
    }

    return `${score}${lesson}${teamwork}${facts.length ? `<details class="review-details"><summary>${hi ? 'बोली और हुकुम' : 'Bidding and trump'}</summary><div class="ta-facts">${facts.join('')}</div></details>` : ''}`;
}

function buildMomentumTabHtml(report, names, hi, selectedTrick) {
    const { trickLedger, dds } = report;
    const isPlayer = report.seat !== 99;
    const svg = buildMomentumSvg(report, hi, selectedTrick);
    const legend = `<div class="ta-legend">
        <span><i class="lg-score"></i>${hi ? 'बोली टीम' : 'Bid score'}</span>
        <span><i class="lg-target"></i>${hi ? 'लक्ष्य' : 'Target'}</span>
        ${dds.available ? `<span><i class="lg-par"></i>${hi ? 'DDS पार' : 'Projected finish'}</span>` : ''}
        <span><i class="lg-slip"></i>${hi ? 'विकल्प' : 'Option'}</span>
    </div>`;
    const pills = `<div class="ta-trick-pills">${trickLedger.map(t => {
        const hasFlag = Boolean((t.ddsDecision && t.ddsDecision.regret >= 1) || t.option);
        return `<button type="button" class="ta-trick-pill${t.trickNum === selectedTrick ? ' is-active' : ''}${hasFlag ? ' has-slip' : ''}" data-trick-select="${t.trickNum}" aria-pressed="${t.trickNum === selectedTrick}">T${t.trickNum}</button>`;
    }).join('')}</div>`;
    const entry = trickLedger[selectedTrick - 1] || trickLedger[0];
    return `${svg}${legend}${pills}<div class="ta-inspector" id="ta-trick-inspector">${buildInspectorHtml(entry, names, hi, isPlayer, report.seat)}</div>`;
}

function buildTricksTabHtml(report, names, hi) {
    const { honors, seatStats, partnership, trickLedger, seat } = report;
    const isPlayer = seat !== 99;

    const honorStrip = `<div class="ta-subcard">
        <div class="ta-subhead"><span>${hi ? 'मुख्य सम्मान पत्ते (20 अंक)' : 'Honor Economy (20 pts)'}</span><span>${honors.t1HonorPts}–${honors.t2HonorPts}</span></div>
        <div class="ta-honor-row">
            ${[...honors.jacks, ...honors.nines].map(h =>
                `<span class="ta-honor-chip team-${h.wonTeam}" title="${seatName(names, h.wonBy, hi)} · T${h.trickNum}">${cardChipHtml(h.card)}<small>T${h.trickNum}</small></span>`
            ).join('')}
        </div>
    </div>`;

    const matrixRows = seatStats.map(s => {
        const cls = [
            `team-dot-${s.seat % 2}`,
            isPlayer && s.seat === seat ? 'is-me-row' : ''
        ].filter(Boolean).join(' ');
        return `<tr class="${cls}">
            <td><span class="ta-seat-dot t${s.seat % 2}"></span>${seatShort(names, s.seat)}</td>
            <td>${s.tricksWon}</td>
            <td><b>${s.ptsCaptured}</b></td>
            <td>+${s.fedPartnerPts}</td>
            <td>${s.trumpWins}</td>
            <td>${s.jacksWon} · ${s.ninesWon}</td>
        </tr>`;
    }).join('');

    const seatTable = `<div class="ta-subcard">
        <div class="ta-subhead"><span>${hi ? 'खिलाड़ी योगदान' : 'Seat Breakdown'}</span><span>${hi ? 'कुल 8 चाल · 28 अंक' : '8 tricks · 28 pts'}</span></div>
        <table class="ta-table">
            <thead><tr>
                <th>${hi ? 'खिलाड़ी' : 'Seat'}</th>
                <th>${hi ? 'जीती' : 'W'}</th>
                <th>${hi ? 'अंक' : 'Pts'}</th>
                <th>${hi ? 'मदद' : 'Fed'}</th>
                <th>${hi ? 'हुकुम' : 'Tr.'}</th>
                <th>J · 9</th>
            </tr></thead>
            <tbody>${matrixRows}</tbody>
        </table>
    </div>`;

    const partnerCard = isPlayer
        ? `<div class="ta-subcard">
            <div class="ta-subhead"><span>${hi ? 'साझेदारी' : 'Partnership'}</span><span>${partnership.combinedTricks}/8 ${hi ? 'चालें' : 'tricks'}</span></div>
            <div class="ta-partner-stats">
                <span>${hi ? 'आपने साथी को दिए' : 'You fed partner'}: <b>+${partnership.supportPts}</b></span>
                <span>${hi ? 'साथी ने आपको दिए' : 'Partner fed you'}: <b>+${partnership.partnerSupportPts}</b></span>
            </div>
            ${partnership.avoidableOvertakes.length > 0
                ? `<div class="ta-partner-warn">${hi
                    ? `चौथी चाल पर साथी को ${partnership.avoidableOvertakes.length} बार बिना ज़रूरत पछाड़ा।`
                    : `Overtook partner unnecessarily ${partnership.avoidableOvertakes.length}× from 4th seat.`}</div>`
                : ''}
        </div>`
        : '';

    const ledgerRows = trickLedger.map(t => {
        const flags = [];
        if (t.isRevealTrick) flags.push(`<i class="ta-tag tag-gold">${hi ? 'खुला' : 'REV'}</i>`);
        if (t.isTrumpCut) flags.push(`<i class="ta-tag tag-mint">${hi ? 'कट' : 'CUT'}</i>`);
        if (t.isDecisive) flags.push(`<i class="ta-tag tag-gold">${hi ? 'मुख्य' : 'KEY'}</i>`);
        if ((t.ddsDecision && t.ddsDecision.regret >= 1) || t.option) flags.push(`<i class="ta-tag tag-warn">${hi ? 'विकल्प' : 'OPT'}</i>`);
        const playsInline = t.plays.map(p => {
            const isWin = p.player === t.winningPlayer;
            return `<span class="${isWin ? 'is-win' : ''}">${seatShort(names, p.player)} ${cardChipHtml(p.card)}${p.card.value > 0 ? `<small>+${p.card.value}</small>` : ''}</span>`;
        }).join('');
        const detailNote = coachingHtml(t, hi);
        return `<details class="ta-ledger-item">
            <summary>
                <span class="ta-l-num">${t.trickNum}</span>
                <span class="ta-l-win"><span class="ta-seat-dot t${t.winningTeam}"></span>${seatName(names, t.winningPlayer, hi)}</span>
                <span class="ta-l-card">${cardChipHtml(t.winningCard)}</span>
                <span class="ta-l-pts">+${t.points}</span>
                <span class="ta-l-flags">${flags.join('')}</span>
            </summary>
            <div class="ta-ledger-body">
                <div class="ta-ledger-plays">${playsInline}</div>
                ${detailNote}
            </div>
        </details>`;
    }).join('');

    return `<div class="ta-subcard"><div class="ta-subhead"><span>${hi ? 'सभी 8 चालें' : 'All Eight Tricks'}</span><span>${hi ? 'विस्तार के लिए टैप करें' : 'Tap to inspect'}</span></div><div class="ta-ledger">${ledgerRows}</div></div>${honorStrip}${seatTable}${partnerCard}`;
}

function defaultFocusTrick(report) {
    if (report.dds?.topMistakes?.length) return report.dds.topMistakes[0].trickNum;
    if (report.option) return report.option.trick.trickNum;
    if (report.decisive) return report.decisive.trickNum;
    return report.peak?.trickNum || 1;
}

const _state = {
    cacheKey: null,
    report: null,
    names: null,
    lang: 'en',
    activeTab: 'summary',
    selectedTrick: 1
};

function makeCacheKey(engine, lang, seat) {
    if (!engine) return '';
    return `${engine.roundId || 0}:${engine.t1TrickPts}:${engine.t2TrickPts}:${engine.currentBid}:${seat}:${lang}`;
}

function copyTextSafe(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text).catch(() => copyTextFallback(text));
    }
    return Promise.resolve(copyTextFallback(text));
}

function copyTextFallback(text) {
    try {
        if (typeof document === 'undefined') return false;
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch (e) {
        return false;
    }
}

function bindPanelEvents(box) {
    if (!box || box.dataset.taBound === '1') return;
    box.dataset.taBound = '1';

    const switchTab = (tabId, focusTab = false) => {
        if (!['summary', 'momentum', 'tricks'].includes(tabId)) return;
        _state.activeTab = tabId;
        box.querySelectorAll('[role="tab"]').forEach(btn => {
            const active = btn.dataset.taTab === tabId;
            btn.setAttribute('aria-selected', String(active));
            btn.tabIndex = active ? 0 : -1;
            btn.classList.toggle('is-active', active);
            if (active && focusTab) btn.focus();
        });
        box.querySelectorAll('[role="tabpanel"]').forEach(panel => {
            panel.hidden = panel.dataset.taPanel !== tabId;
        });
    };

    const selectTrick = (num) => {
        if (!_state.report) return;
        const n = Math.max(1, Math.min(8, Number(num) || 1));
        _state.selectedTrick = n;
        const entry = _state.report.trickLedger[n - 1];
        const hi = _state.lang === 'hi';
        const inspector = box.querySelector('#ta-trick-inspector');
        if (inspector && entry) {
            inspector.innerHTML = buildInspectorHtml(entry, _state.names, hi, _state.report.seat !== 99, _state.report.seat);
        }
        box.querySelectorAll('.ta-trick-pill').forEach(pill => {
            const active = Number(pill.dataset.trickSelect) === n;
            pill.classList.toggle('is-active', active);
            pill.setAttribute('aria-pressed', String(active));
        });
        box.querySelectorAll('.ta-dot').forEach((dot, idx) => {
            dot.classList.toggle('is-selected', idx + 1 === n);
        });
    };

    box.addEventListener('click', (e) => {
        const replay = e.target.closest?.('[data-review-trick]');
        if (replay) {
            switchTab('momentum', true);
            selectTrick(replay.dataset.reviewTrick);
            box.querySelector('#ta-trick-inspector')?.scrollIntoView({block:'nearest'});
            return;
        }
        const copyBtn = e.target.closest?.('[data-ta-copy]');
        if (copyBtn && _state.report) {
            const hi = _state.lang === 'hi';
            const text = formatRoundSummaryText(_state.report, _state.names, _state.lang);
            copyTextSafe(text).then(() => {
                showGameToast(hi ? 'विश्लेषण कॉपी हो गया' : 'Round analysis copied', 1800);
            });
            return;
        }
        const tabBtn = e.target.closest?.('[data-ta-tab]');
        if (tabBtn) {
            switchTab(tabBtn.dataset.taTab);
            return;
        }
        const trickBtn = e.target.closest?.('[data-trick-select]');
        if (trickBtn) {
            selectTrick(trickBtn.dataset.trickSelect);
        }
    });

    box.addEventListener('keydown', (e) => {
        const tabBtn = e.target.closest?.('[data-ta-tab]');
        if (tabBtn) {
            const tabs = ['summary', 'momentum', 'tricks'];
            const idx = tabs.indexOf(tabBtn.dataset.taTab);
            if (e.key === 'ArrowRight') {
                e.preventDefault();
                switchTab(tabs[(idx + 1) % tabs.length], true);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                switchTab(tabs[(idx + tabs.length - 1) % tabs.length], true);
            } else if (e.key === 'Home') {
                e.preventDefault();
                switchTab(tabs[0], true);
            } else if (e.key === 'End') {
                e.preventDefault();
                switchTab(tabs[tabs.length - 1], true);
            }
            return;
        }
        const trickNode = e.target.closest?.('[data-trick-select]');
        if (trickNode && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            selectTrick(trickNode.dataset.trickSelect);
        }
    });
}

function toggleTacticalReportCard(engine = null, lang = null, i18nObj = null, seat = null, names = null) {
    if (typeof document === 'undefined') return;
    const box = document.getElementById('end-coach-box');
    const label = document.getElementById('trc-toggle-label');
    const arrow = document.getElementById('trc-toggle-arrow');
    if (!box) return;
    const reduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isHidden = (box.style.display === 'none' || !box.style.display);
    document.getElementById('toggle-tactical-card-btn')?.setAttribute('aria-expanded', String(isHidden));
    const resolvedLang = lang || defaultLang || 'en';
    const dict = i18nObj || defaultI18N;
    const t = (dict && dict[resolvedLang]) || (dict && dict.en) || {};
    const isHi = (resolvedLang === 'hi');

    if (isHidden) {
        if (engine) {
            const resolvedSeat = (seat !== null && seat !== undefined)
                ? seat
                : (typeof mySeat !== 'undefined' ? mySeat : 0);
            const resolvedNames = Array.isArray(names)
                ? names
                : (typeof ui !== 'undefined' && ui && Array.isArray(ui.playerNames) ? ui.playerNames : []);
            const key = makeCacheKey(engine, resolvedLang, resolvedSeat);
            if (_state.cacheKey !== key || !box.innerHTML.trim()) {
                renderTacticalReportCard(engine, resolvedLang, resolvedSeat, resolvedNames);
            }
        }
        box.style.display = 'block';
        if (label) label.innerText = t.hideTacticalAnalysis || (isHi ? 'सामरिक विश्लेषण छिपाएं' : 'Hide Tactical Analysis');
        if (arrow) arrow.innerText = '▴';
        if (!reduced && typeof window !== 'undefined' && window.gsap) {
            window.gsap.fromTo(box, { opacity: 0, y: -8 }, { opacity: 1, y: 0, duration: 0.32, ease: 'power2.out' });
        }
        const modal = document.getElementById('end-modal');
        if (modal) {
            setTimeout(() => {
                if (box.isConnected && typeof box.scrollIntoView === 'function') {
                    box.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' });
                }
            }, 80);
        }
    } else {
        box.style.display = 'none';
        if (label) label.innerText = t.viewTacticalAnalysis || (isHi ? 'सामरिक विश्लेषण देखें' : 'View Tactical Analysis');
        if (arrow) arrow.innerText = '▾';
    }
}

function renderTacticalReportCard(engine, lang, seat, names) {
    if (typeof document === 'undefined') return;
    const box = document.getElementById('end-coach-box');
    if (!box) return;
    const resolvedLang = lang || defaultLang || 'en';
    const hi = resolvedLang === 'hi';
    const report = analyzeRound(engine, seat);
    if (!report) {
        _state.cacheKey = null;
        _state.report = null;
        box.textContent = hi ? 'इस दौर की पूरी जानकारी उपलब्ध नहीं है।' : 'A complete play record is unavailable for this round.';
        return;
    }

    _state.report = report;
    _state.names = names;
    _state.lang = resolvedLang;
    _state.cacheKey = makeCacheKey(engine, resolvedLang, seat);
    _state.activeTab = 'summary';
    _state.selectedTrick = defaultFocusTrick(report);


    const tabs = [
        { id: 'summary', label: hi ? 'सारांश' : 'Summary' },
        { id: 'momentum', label: hi ? 'गति' : 'Score chart' },
        { id: 'tricks', label: hi ? 'चालें' : 'Tricks' }
    ];

    const headerHtml = `<div class="ta-header">
        <strong>${hi ? 'राउंड समीक्षा' : 'Round review'}</strong>
        <button type="button" class="ta-copy-btn" data-ta-copy="1" aria-label="${hi ? 'विश्लेषण कॉपी करें' : 'Copy round analysis'}">${hi ? 'कॉपी' : 'Copy'}</button>
    </div>`;

    const tabBarHtml = `<div class="ta-tabs" role="tablist" aria-label="${hi ? 'विश्लेषण टैब' : 'Analysis sections'}">
        ${tabs.map((tab, i) => `<button type="button" role="tab" id="ta-tab-${tab.id}" class="ta-tab${i === 0 ? ' is-active' : ''}" data-ta-tab="${tab.id}" aria-controls="ta-panel-${tab.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${tab.label}</button>`).join('')}
    </div>`;

    box.innerHTML = `${headerHtml}${tabBarHtml}
        <div role="tabpanel" id="ta-panel-summary" data-ta-panel="summary" aria-labelledby="ta-tab-summary">${buildSummaryTabHtml(report, names, hi)}</div>
        <div role="tabpanel" id="ta-panel-momentum" data-ta-panel="momentum" aria-labelledby="ta-tab-momentum" hidden>${buildMomentumTabHtml(report, names, hi, _state.selectedTrick)}</div>
        <div role="tabpanel" id="ta-panel-tricks" data-ta-panel="tricks" aria-labelledby="ta-tab-tricks" hidden>${buildTricksTabHtml(report, names, hi)}</div>`;

    bindPanelEvents(box);
}

// QoL UI IMPROVEMENTS JS
// ===========================

// --- Toast notifications ---
function showGameToast(msg, durationMs) {
    if (typeof document === 'undefined' || msg == null) return;
    durationMs = (Number.isFinite(Number(durationMs)) && Number(durationMs) > 0) ? Number(durationMs) : 2200;
    var container = document.getElementById('game-toast-container');
    if (!container) return;
    var toast = document.createElement('div');
    toast.className = 'game-toast';
    toast.textContent = String(msg);
    if (container.childElementCount >= 2) container.firstElementChild.remove();
    container.appendChild(toast);
    var raf = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame : function(cb) { return setTimeout(cb, 16); };
    raf(function() {
        raf(function() { toast.classList.add('show'); });
    });
    setTimeout(function() {
        toast.classList.add('hiding');
        toast.classList.remove('show');
        setTimeout(function() { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 350);
    }, durationMs);
}

export {
    toggleTacticalReportCard,
    renderTacticalReportCard,
    showGameToast
};
