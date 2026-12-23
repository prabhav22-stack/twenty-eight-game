import { analyzeRound } from '../dds/telemetry.js';
import { I18N as defaultI18N, currentLang as defaultLang } from './i18n.js';

function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function toggleTacticalReportCard(engine = null, lang = null, i18nObj = null) {
    if (typeof document === 'undefined') return;
    const box = document.getElementById('end-coach-box');
    const label = document.getElementById('trc-toggle-label');
    const arrow = document.getElementById('trc-toggle-arrow');
    if (!box) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isHidden = (box.style.display === 'none' || !box.style.display);
    document.getElementById('toggle-tactical-card-btn')?.setAttribute('aria-expanded', String(isHidden));
    const resolvedLang = lang || defaultLang || 'en';
    const dict = i18nObj || defaultI18N;
    const t = (dict && dict[resolvedLang]) || (dict && dict.en) || {};
    const isHi = (resolvedLang === 'hi');

    if (isHidden) {
        box.style.display = 'block';
        if (label) label.innerText = t.hideTacticalAnalysis || (isHi ? 'सामरिक विश्लेषण छिपाएं' : 'Hide Tactical Analysis');
        if (arrow) arrow.innerText = '▴';
        if (!reduced && window.gsap) {
            window.gsap.fromTo(box, { opacity: 0, y: -8 }, { opacity: 1, y: 0, duration: 0.35, ease: 'power2.out' });
            window.gsap.fromTo('.round-note', { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.25, stagger: 0.06, ease: 'power2.out' });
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
    const box = document.getElementById('end-coach-box');
    if (!box) return;
    const report = analyzeRound(engine, seat);
    const hi = lang === 'hi';
    if (!report) {
        box.textContent = hi ? 'इस दौर की पूरी जानकारी उपलब्ध नहीं है।' : 'A complete play record is unavailable for this round.';
        return;
    }
    const {tricks, peak, totals, partner, support, option, decisive} = report;
    const name = n => escapeHtml(names[n]);
    const card = c => escapeHtml(c.rank + c.suit);
    const winning = t => card(t.plays.find(p => p.player === t.winningPlayer).card);
    const trick = t => (hi ? 'चाल ' : 'Trick ') + t.trickNum;
    const pointsLabel = n => hi ? `${n} अंक` : `${n} ${n === 1 ? 'point' : 'points'}`;
    const section = (title, body) => `<section class="round-note"><h4>${title}</h4>${body}</section>`;
    const target = engine.currentBid;
    const bidder = engine.highestBidder;
    const score = totals[bidder % 2];
    const margin = score-target;
    const result = hi ? (margin < 0 ? `${-margin} अंक कम` : margin ? `${margin} अंक अधिक` : 'लक्ष्य पूरा')
        : margin < 0 ? `${-margin} short` : margin ? `${margin} above target` : 'Exactly on target';
    let html = section(hi ? 'अंतिम लक्ष्य' : 'Final contract',
        `<b>${name(bidder)} · ${score} / ${target}</b> · ${result}` +
        (decisive ? `<div>${hi ? 'निर्णायक चाल' : margin < 0 ? 'Bid stopped on trick' : 'Target reached on trick'} ${decisive.trickNum} · ${name(decisive.winningPlayer)} ${winning(decisive)} (+${decisive.points})</div>` : ''));
    if (option) {
        const {trick:t, played, card:other, points, kind, winner} = option;
        const action = kind === 'take'
            ? (hi ? `${card(other)} से ${winning(t)} को हराकर आप ${points} अंक जीतते।` : `${card(other)} beats ${winning(t)} and wins ${pointsLabel(points)}.`)
            : kind === 'save'
            ? (hi ? `${card(other)} पर विरोधी को ${t.points} की जगह ${points} अंक मिलते।` : `With ${card(other)}, the opponents take ${points} instead of ${pointsLabel(t.points)}.`)
            : (hi ? `${card(other)} पर ${name(winner)} जीतते और टीम को ${t.points} की जगह ${points} अंक मिलते।` : `With ${card(other)}, your team takes ${pointsLabel(points)} instead of ${t.points}.`);
        html += section(`${trick(t)} · ${hi ? 'आखिरी चाल का विकल्प' : 'Last to play'}`,
            `<b>${hi ? 'आपने खेला' : 'You played'} ${card(played)}</b> · ${name(t.winningPlayer)} ${winning(t)} (+${t.points})<p>${action}</p><small>${hi ? 'केवल इसी चाल की तुलना।' : 'This compares one trick. Later plays could change.'}</small>`);
    }
    if (!option && partner !== null) {
        const lost = tricks.filter(t => t.winningPlayer % 2 !== seat % 2);
        const mine = t => t.plays.find(p => p.player === seat).card;
        const costly = lost.sort((a,b) => mine(b).value - mine(a).value || b.points - a.points)[0];
        if (costly && mine(costly).value > 0) {
            const lead = costly.plays[0].card.suit;
            const held = tricks.slice(costly.trickNum - 1).map(mine);
            const followers = held.filter(c => c.suit === lead);
            const forced = followers.length === 1 && costly.plays[0].player !== seat;
            const explanation = forced
                ? (hi ? `${lead} का यही एक पत्ता था। इसे खेलना ज़रूरी था।` : `You had to follow ${lead}. It was your only card in that suit.`)
                : (hi ? `${name(costly.winningPlayer)} ने ${winning(costly)} से ${costly.points} अंक जीते।`
                    : `${name(costly.winningPlayer)} took ${pointsLabel(costly.points)} with ${winning(costly)}.`);
            html += section(`${trick(costly)} · ${hi ? 'विरोधी को मिले अंक' : 'Points conceded'}`,
                `<b>${card(mine(costly))} · ${pointsLabel(mine(costly).value)}</b> · ${explanation}`);
        }
    }
    html += section(hi ? 'सबसे अधिक अंक' : 'Highest scoring trick',
        `<b>${trick(peak)} · ${name(peak.winningPlayer)} · +${pointsLabel(peak.points)}</b>
        <div class="round-plays">${peak.plays.map(p => `<span class="${p.player === peak.winningPlayer ? 'took' : ''}">${name(p.player)}<b>${card(p.card)}</b>+${p.card.value}</span>`).join('')}</div>`);
    if (partner !== null) {
        const count = tricks.filter(t => t.winningPlayer === partner).length;
        html += section(hi ? 'साझेदारी' : 'Partnership', hi ? `साथी ने ${count} चालें जीतीं। इनमें आपके पत्तों से ${support} अंक मिले।`
            : `Your partner won ${count} of 8 tricks.${count ? ` Your cards contributed ${pointsLabel(support)} on those tricks.` : ''}`);
    }
    box.innerHTML = html + `<details><summary>${hi ? 'सभी चालें' : 'All eight tricks'}</summary>${tricks.map(t =>
        `<div class="round-line"><b>${t.trickNum}</b><span>${name(t.winningPlayer)}</span><b>${winning(t)}</b>+${t.points}</div>`).join('')}</details>`;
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
