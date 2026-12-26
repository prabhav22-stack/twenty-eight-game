import { analyzeRound, formatRoundSummaryText } from '../dds/telemetry.js';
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

function verdictMeta(code, hi) {
    const table = {
        perfect: { label: hi ? 'सटीक एंडगेम' : 'Exact endgame', icon: '✦' },
        clutch: { label: hi ? 'निर्णायक प्रदर्शन' : 'Clutch round', icon: '★' },
        solid: { label: hi ? 'संतुलित खेल' : 'Solid play', icon: '◆' },
        minor_slip: { label: hi ? 'छोटा अंतर' : 'Minor slip', icon: '△' },
        costly: { label: hi ? 'मुख्य चूक' : 'Costly slip', icon: '!' },
        spectator: { label: hi ? 'राउंड समीक्षा' : 'Round review', icon: '◈' }
    };
    return table[code] || table.solid;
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

    let noteHtml = '';
    if (entry.ddsDecision && entry.ddsDecision.regret >= 1) {
        const d = entry.ddsDecision;
        noteHtml = `<div class="ta-insp-note is-slip">
            ${hi
                ? `एंडगेम DDS: ${cardChipHtml(d.played)} के बजाय ${cardChipHtml(d.optimal)} खेलने से <b>+${d.regret} अंक</b> बेहतर परिणाम था।`
                : `Endgame DDS: ${cardChipHtml(d.optimal)} instead of ${cardChipHtml(d.played)} gained <b>+${d.regret} ${d.regret === 1 ? 'pt' : 'pts'}</b>.`}
        </div>`;
    } else if (entry.ddsDecision && entry.ddsDecision.regret === 0) {
        noteHtml = `<div class="ta-insp-note is-good">
            ${hi ? 'एंडगेम DDS: इस चाल पर आपका पत्ता सर्वोत्तम था।' : 'Endgame DDS: optimal play on this trick.'}
        </div>`;
    } else if (entry.option) {
        const o = entry.option;
        const text = o.kind === 'take'
            ? (hi ? `${cardChipHtml(o.card)} से यह चाल ${o.points} अंकों पर जीती जा सकती थी।` : `${cardChipHtml(o.card)} would win this trick for ${o.points} pts.`)
            : o.kind === 'save'
            ? (hi ? `${cardChipHtml(o.card)} से विरोधी को ${entry.points} की जगह ${o.points} अंक मिलते।` : `${cardChipHtml(o.card)} holds opponents to ${o.points} instead of ${entry.points}.`)
            : (hi ? `${cardChipHtml(o.card)} से टीम को ${entry.points} की जगह ${o.points} अंक मिलते।` : `${cardChipHtml(o.card)} banks ${o.points} instead of ${entry.points} for your team.`);
        noteHtml = `<div class="ta-insp-note is-opt">${text}</div>`;
    }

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

function buildBestCalloutHtml(report, names, hi) {
    const { bestDecision, dds, trickLedger } = report;
    if (!bestDecision) {
        if (dds.cleanEndgame) {
            return `<div class="ta-callout is-good">
                <div class="ta-callout-kicker"><span>✦ ${hi ? 'साफ एंडगेम' : 'Clean endgame'}</span><span class="ta-honesty">${hi ? 'पूर्ण-जानकारी DDS' : 'Exact double-dummy'}</span></div>
                <p>${hi
                    ? `चाल ${dds.startTrick} से अंत तक आपकी सभी ${dds.evaluatedDecisions.length} जाँची गई चालें सर्वोत्तम रहीं (0 अंक नुकसान)।`
                    : `All ${dds.evaluatedDecisions.length} analyzed post-reveal endgame plays from trick ${dds.startTrick} onward were exact (0 pts regret).`}</p>
            </div>`;
        }
        return '';
    }

    if (bestDecision.source === 'dds') {
        const d = bestDecision.data;
        const posLabels = hi ? ['लीड', 'दूसरी', 'तीसरी', 'चौथी'] : ['Lead', '2nd', '3rd', '4th'];
        const posLbl = posLabels[d.seatPos - 1] || `#${d.seatPos}`;
        const maxEq = Math.max(1, ...d.equities.map(e => e.teamTotal));
        const bars = d.equities.slice(0, 5).map(e => {
            const pct = Math.max(8, Math.round((e.teamTotal / maxEq) * 100));
            const cls = e.isOptimal ? 'is-opt' : (e.isPlayed ? 'is-played' : '');
            return `<div class="ta-eq-row ${cls}">
                <span class="ta-eq-card">${cardChipHtml(e.card)}</span>
                <span class="ta-eq-track"><i style="width:${pct}%"></i></span>
                <span class="ta-eq-val">${e.teamTotal}${e.regret > 0 ? ` <small>−${e.regret}</small>` : ''}</span>
            </div>`;
        }).join('');
        return `<div class="ta-callout ${d.flippedOutcome ? 'is-costly' : 'is-slip'}">
            <div class="ta-callout-kicker">
                <span>${hi ? 'चाल' : 'Trick'} ${d.trickNum} · ${posLbl}${d.flippedOutcome ? ` · <b>${hi ? 'नतीजा बदल सकता था' : 'Flips result'}</b>` : ''}</span>
                <span class="ta-honesty">${hi ? 'पूर्ण-जानकारी DDS' : 'Exact double-dummy'}</span>
            </div>
            <div class="ta-swap-row">
                ${cardChipHtml(d.played, 'is-dim')} <span class="ta-arrow">→</span> ${cardChipHtml(d.optimal, 'is-best')}
                <span class="ta-delta">−${d.regret} ${hi ? 'अंक' : (d.regret === 1 ? 'pt' : 'pts')}</span>
            </div>
            <p>${hi
                ? `${cardChipHtml(d.optimal)} खेलने से आपकी टीम ${d.actualTotal} की जगह ${d.bestTotal} अंक तक पहुँच सकती थी।`
                : `Playing ${cardChipHtml(d.optimal)} lifts your team's exact outcome from ${d.actualTotal} to ${d.bestTotal} points.`}</p>
            <div class="ta-eq-list">${bars}</div>
        </div>`;
    }

    if (bestDecision.source === 'last_play') {
        const o = bestDecision.data;
        const t = o.trick;
        const winCard = t.plays.find(p => p.player === t.winningPlayer)?.card;
        const action = o.kind === 'take'
            ? (hi ? `${cardChipHtml(o.card)} से ${cardChipHtml(winCard)} को हराकर आप ${o.points} अंक जीतते।`
                : `${cardChipHtml(o.card)} beats ${cardChipHtml(winCard)} and wins ${o.points} ${o.points === 1 ? 'point' : 'points'}.`)
            : o.kind === 'save'
            ? (hi ? `${cardChipHtml(o.card)} पर विरोधी को ${t.points} की जगह ${o.points} अंक मिलते।`
                : `${cardChipHtml(o.card)} holds opponents to ${o.points} instead of ${t.points}.`)
            : (hi ? `${cardChipHtml(o.card)} पर ${seatName(names, o.winner, hi)} जीतते और टीम को ${t.points} की जगह ${o.points} अंक मिलते।`
                : `${cardChipHtml(o.card)} banks ${o.points} instead of ${t.points} for your team.`);
        return `<div class="ta-callout is-slip">
            <div class="ta-callout-kicker">
                <span>${hi ? 'चाल' : 'Trick'} ${t.trickNum} · ${hi ? 'आखिरी चाल विकल्प' : 'Last to play'}</span>
                <span class="ta-honesty">${hi ? 'केवल इस चाल की तुलना' : 'One-trick check'}</span>
            </div>
            <div class="ta-swap-row">
                ${cardChipHtml(o.played, 'is-dim')} <span class="ta-arrow">→</span> ${cardChipHtml(o.card, 'is-best')}
            </div>
            <p>${action}</p>
        </div>`;
    }

    if (bestDecision.source === 'concession') {
        const c = bestDecision.data;
        const t = c.trick;
        const winCard = t.plays.find(p => p.player === t.winningPlayer)?.card;
        const expl = c.forced
            ? (hi ? `${suitSpanHtml(c.leadSuit)} का यही एक पत्ता शेष था — खेलना अनिवार्य था।` : `Your only remaining ${suitSpanHtml(c.leadSuit)} — forced follow-suit.`)
            : (hi ? `${seatName(names, t.winningPlayer, hi)} ने ${cardChipHtml(winCard)} से ${t.points} अंक जीते।` : `${seatName(names, t.winningPlayer, hi)} took ${t.points} pts with ${cardChipHtml(winCard)}.`);
        return `<div class="ta-callout ${c.forced ? 'is-neutral' : 'is-slip'}">
            <div class="ta-callout-kicker">
                <span>${hi ? 'चाल' : 'Trick'} ${c.trickNum} · ${hi ? 'विरोधी को मिले अंक' : 'Points conceded'}</span>
                <span class="ta-honesty">${c.forced ? (hi ? 'अनिवार्य' : 'Forced') : (hi ? 'वैकल्पिक' : 'Optional')}</span>
            </div>
            <p><b>${cardChipHtml(c.card)} (+${c.card.value})</b> · ${expl}</p>
        </div>`;
    }

    if (bestDecision.source === 'overtake') {
        const ov = bestDecision.data;
        const tEntry = trickLedger[ov.trickNum - 1];
        return `<div class="ta-callout is-slip">
            <div class="ta-callout-kicker">
                <span>${hi ? 'चाल' : 'Trick'} ${ov.trickNum} · ${hi ? 'साथी को पछाड़ा' : 'Overtook partner'}</span>
                <span class="ta-honesty">${hi ? 'चौथी चाल' : '4th seat'}</span>
            </div>
            <p>${hi
                ? `साथी पहले से ${cardChipHtml(ov.partnerCard)} से जीत रहा था — ${cardChipHtml(ov.played)} से ऊँचा खेलना आवश्यक नहीं था (${tEntry?.points ?? ov.points} अंक)।`
                : `Your partner already led with ${cardChipHtml(ov.partnerCard)}; overtaking with ${cardChipHtml(ov.played)} was unnecessary (${tEntry?.points ?? ov.points} pts).`}</p>
        </div>`;
    }
    return '';
}

function buildTakeawayText(report, names, hi) {
    const { auction, honors, trumpAudit, dds, bestDecision, decisive } = report;
    const bidTeam = auction.bidTeam;
    const bJ = bidTeam === 0 ? honors.t1Jacks : honors.t2Jacks;
    const b9 = bidTeam === 0 ? honors.t1Nines : honors.t2Nines;
    const parts = [];
    if (auction.made) {
        parts.push(hi
            ? `बोली टीम ने ${bJ} जैक व ${b9} नौ के सहारे लक्ष्य ${auction.margin > 0 ? `${auction.margin} अंक ऊपर से` : 'ठीक बराबर'} पूरा किया।`
            : `Bidding side captured ${bJ} ${bJ === 1 ? 'Jack' : 'Jacks'} and ${b9} ${b9 === 1 ? 'Nine' : 'Nines'} to ${auction.margin > 0 ? `beat target by ${auction.margin}` : 'land exactly on target'}.`);
    } else {
        parts.push(hi
            ? `विरोधियों ने ${4 - bJ} जैक व ${4 - b9} नौ जीतकर बोली को ${-auction.margin} अंक से रोका।`
            : `Defenders held ${4 - bJ} ${(4 - bJ) === 1 ? 'Jack' : 'Jacks'} and ${4 - b9} ${(4 - b9) === 1 ? 'Nine' : 'Nines'} to stop the bid ${-auction.margin} short.`);
    }
    if (!trumpAudit.wasAutoEnd && trumpAudit.revealerWonTrick !== null) {
        parts.push(hi
            ? `चाल ${trumpAudit.revealedTrick} पर हुकुम खुलते समय ${trumpAudit.revealerWonTrick ? 'खोलने वाले ने चाल जीती।' : 'दूसरी टीम ने चाल जीती।'}`
            : `On trick ${trumpAudit.revealedTrick}'s reveal, ${trumpAudit.revealerWonTrick ? 'the revealer won the trick.' : 'the other side kept the trick.'}`);
    } else if (decisive) {
        parts.push(hi ? `निर्णायक मोड़ चाल ${decisive.trickNum} रही।` : `Decisive point arrived on trick ${decisive.trickNum}.`);
    }
    if (bestDecision?.source === 'dds' && bestDecision.data.flippedOutcome) {
        parts.push(hi ? `चाल ${bestDecision.data.trickNum} का सुधार नतीजा पलट सकता था।` : `Fixing trick ${bestDecision.data.trickNum} alone flips the contract result.`);
    } else if (dds.available && dds.cleanEndgame) {
        parts.push(hi ? `एंडगेम में कोई बड़ी चूक नहीं हुई।` : `Zero endgame regret from trick ${dds.startTrick} onward.`);
    }
    return parts.join(' ');
}

function buildSummaryTabHtml(report, names, hi) {
    const { auction, honors, trumpAudit, dds, decisive, partnership, playPatterns, seat } = report;
    const isPlayer = seat !== 99;
    const myTeam = isPlayer ? seat % 2 : auction.bidTeam;
    const myJ = myTeam === 0 ? honors.t1Jacks : honors.t2Jacks;
    const oppJ = myTeam === 0 ? honors.t2Jacks : honors.t1Jacks;
    const my9 = myTeam === 0 ? honors.t1Nines : honors.t2Nines;
    const opp9 = myTeam === 0 ? honors.t2Nines : honors.t1Nines;

    const kpiPar = dds.available
        ? `<div class="ta-kpi"><span class="ta-kpi-lbl">${hi ? 'DDS पार' : 'DDS Par'}</span><strong>${dds.actualBidder}<small>/${dds.parBidder}</small></strong><span class="ta-kpi-sub ${dds.parDelta >= 0 ? 'is-pos' : 'is-neg'}">${dds.parDelta >= 0 ? '+' : ''}${dds.parDelta} (T${dds.startTrick}+)</span></div>`
        : `<div class="ta-kpi"><span class="ta-kpi-lbl">${hi ? 'निर्णायक' : 'Key trick'}</span><strong>#${decisive ? decisive.trickNum : 8}</strong><span class="ta-kpi-sub">${decisive ? `+${decisive.points} pts` : '—'}</span></div>`;

    const kpiFourth = isPlayer
        ? (dds.evaluatedDecisions.length > 0
            ? `<div class="ta-kpi"><span class="ta-kpi-lbl">${hi ? 'चूक (DDS)' : 'Regret'}</span><strong class="${dds.totalRegret === 0 ? 'is-pos' : 'is-warn'}">${dds.totalRegret === 0 ? '0' : `−${dds.totalRegret}`}</strong><span class="ta-kpi-sub">${dds.evaluatedDecisions.length} ${hi ? 'निर्णय' : 'spots'}</span></div>`
            : `<div class="ta-kpi"><span class="ta-kpi-lbl">${hi ? 'साथी मदद' : 'Fed partner'}</span><strong>+${partnership.supportPts}</strong><span class="ta-kpi-sub">${partnership.partnerTricksWon} ${hi ? 'चालें' : 'tricks'}</span></div>`)
        : `<div class="ta-kpi"><span class="ta-kpi-lbl">${hi ? 'हुकुम चालें' : 'Trump wins'}</span><strong>${trumpAudit.trumpTricksWon[0]}<small>–${trumpAudit.trumpTricksWon[1]}</small></strong><span class="ta-kpi-sub">T1–T2</span></div>`;

    const marginLabel = auction.margin === 0
        ? (hi ? 'ठीक लक्ष्य' : 'exact')
        : (auction.margin > 0 ? `+${auction.margin} ${hi ? 'अधिक' : 'made'}` : `${auction.margin} ${hi ? 'कम' : 'short'}`);
    const kpiHtml = `<div class="ta-kpi-grid">
        <div class="ta-kpi"><span class="ta-kpi-lbl">${hi ? 'बोली' : 'Contract'}</span><strong>${auction.score}<small>/${auction.bid}</small></strong><span class="ta-kpi-sub ${auction.made ? 'is-pos' : 'is-neg'}">${marginLabel}</span></div>
        ${kpiPar}
        <div class="ta-kpi"><span class="ta-kpi-lbl">${hi ? 'जैक · नौ' : 'J · 9'}</span><strong>${myJ} <small>·</small> ${my9}</strong><span class="ta-kpi-sub">${hi ? 'बनाम' : 'vs'} ${oppJ} · ${opp9}</span></div>
        ${kpiFourth}
    </div>`;

    const callout = buildBestCalloutHtml(report, names, hi);
    const takeaway = `<div class="ta-takeaway">${escapeHtml(buildTakeawayText(report, names, hi))}</div>`;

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
        const seqChips = auction.sequence.slice(-8).map(b =>
            `<span class="ta-seq-chip${b.bid === 'Pass' ? ' is-pass' : ''}">${seatShort(names, b.player)} ${b.bid === 'Pass' ? (hi ? 'पास' : 'P') : b.bid}</span>`
        ).join('');
        const d1 = auction.deal1
            ? ` · ${hi ? 'प्रारंभिक 4' : 'Deal 1'}: ${auction.deal1.pts}p${trumpAudit.suit ? `, ${auction.deal1.trumps}${suitSpanHtml(trumpAudit.suit)}` : ''}`
            : '';
        facts.push(`<div class="ta-fact ta-fact-stack"><span class="ta-fact-k">${hi ? 'नीलामी' : 'Auction'}${auction.forcedAllPass ? ` (${hi ? 'सब पास→16' : 'all pass→16'})` : ''}${d1}</span><div class="ta-seq-row">${seqChips}</div></div>`);
    }
    if (isPlayer && playPatterns.bestFeed) {
        const bf = playPatterns.bestFeed;
        facts.push(`<div class="ta-fact"><span class="ta-fact-k">${hi ? 'सर्वोत्तम सहयोग' : 'Best feed'}</span><span class="ta-fact-v">${hi ? 'चाल' : 'T'}${bf.trickNum} · ${cardChipHtml(bf.card)} (+${bf.card.value}) → ${seatName(names, partnership.partner, hi)}</span></div>`);
    }

    const scopeNote = dds.skippedPreReveal
        ? `<div class="ta-footnote">${hi ? 'नोट: हुकुम खुलने से पहले की चालों के लिए पूर्ण-जानकारी DDS अनुमान लागू नहीं होता।' : 'Pre-reveal tricks are excluded from double-dummy solving because trump was hidden.'}</div>`
        : '';

    return `${kpiHtml}${callout}${takeaway}${facts.length ? `<div class="ta-facts">${facts.join('')}</div>` : ''}${scopeNote}`;
}

function buildMomentumTabHtml(report, names, hi, selectedTrick) {
    const { trickLedger, dds } = report;
    const isPlayer = report.seat !== 99;
    const svg = buildMomentumSvg(report, hi, selectedTrick);
    const legend = `<div class="ta-legend">
        <span><i class="lg-score"></i>${hi ? 'बोली टीम' : 'Bid score'}</span>
        <span><i class="lg-target"></i>${hi ? 'लक्ष्य' : 'Target'}</span>
        ${dds.available ? `<span><i class="lg-par"></i>${hi ? 'DDS पार' : 'DDS par'}</span>` : ''}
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
        let detailNote = '';
        if (t.ddsDecision) {
            const d = t.ddsDecision;
            detailNote = d.regret === 0
                ? `<div class="ta-ledger-note is-good">${hi ? 'DDS: सर्वोत्तम चाल' : 'DDS: optimal move'}</div>`
                : `<div class="ta-ledger-note is-slip">${hi ? `DDS: ${cardChipHtml(d.optimal)} (+${d.regret} अंक)` : `DDS: ${cardChipHtml(d.optimal)} (+${d.regret} ${d.regret === 1 ? 'pt' : 'pts'})`}</div>`;
        } else if (t.option) {
            const o = t.option;
            detailNote = `<div class="ta-ledger-note is-opt">${hi ? `विकल्प: ${cardChipHtml(o.card)}` : `Option: ${cardChipHtml(o.card)} (${o.kind})`}</div>`;
        }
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

    return `${honorStrip}${seatTable}${partnerCard}<div class="ta-subcard"><div class="ta-subhead"><span>${hi ? 'सभी 8 चालें' : 'All Eight Tricks'}</span><span>${hi ? 'विस्तार के लिए टैप करें' : 'Tap to inspect'}</span></div><div class="ta-ledger">${ledgerRows}</div></div>`;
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
                    box.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'nearest' });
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

    const vMeta = verdictMeta(report.verdict.code, hi);
    const tabs = [
        { id: 'summary', label: hi ? 'सारांश' : 'Summary' },
        { id: 'momentum', label: hi ? 'गति' : 'Momentum' },
        { id: 'tricks', label: hi ? 'चालें' : 'Tricks' }
    ];

    const headerHtml = `<div class="ta-header">
        <span class="ta-verdict tone-${report.verdict.tone}"><i>${vMeta.icon}</i>${vMeta.label}</span>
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
