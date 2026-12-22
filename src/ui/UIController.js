const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/**
 * UIController - DOM Bindings, POV Projection, HUD Orchestration & Input Controller
 * Bridges authoritative engine state to visual cards, felt table, and tactile animations.
 */
import { recordMatchInCareer } from './stats.js';
import { RenderQueue } from './RenderQueue.js';
import { playSound, triggerHaptic, getAudioContext } from './AudioHaptics.js';
import { BackendAPI } from '../net/BackendAPI.js';
import { toggleTacticalReportCard, renderTacticalReportCard, showGameToast } from './TacticalModal.js';
import { updateTopCompassBar, sendNetMessage, broadcastNetMessage } from '../net/network.js';
import { I18N, currentLang, SUIT_FULL_NAMES } from './i18n.js';
import { getVisualPosition, getPlayerAtVisualPosition, updateScreenMetrics, getBotThinkTimeMs } from './settings.js';

// Context-aware turn duration helper
export function getTurnDurationMs(engine, seat) {
    if (autoPlaySeats[seat]) return 3000; // Fast auto-sub for AFK players
    if (engine.phase === 'BIDDING' || engine.phase === 'SET_TRUMP') return 25000;
    const legal = (typeof engine.getValidPlayIndices === 'function') ? engine.getValidPlayIndices(seat) : [];
    if (legal && legal.length <= 1) return 10000; // Forced move doesn't need 60s
    const pace = Math.max(0.5, Math.min(1.5, window.GAME_SPEED_MULTIPLIER || 1.0));
    return Math.round(35000 * pace);
}

// A single face template for both the hand and the center of the table.
// Keep the index separate so it remains readable in a tightly fanned hand.
function cardFace({rank, suit, value}) {
    const index = `<span>${rank}</span><span class="corner-suit">${suit}</span>`;
    const court = ['J', 'K', 'Q'].includes(rank);
    return `
        ${value > 0 ? `<div class="card-pt-badge">+${value}</div>` : ''}
        <div class="card-corner">${index}</div>
        <div class="card-center-suit${court ? ' court-suit' : ''}">${suit}</div>
        <div class="card-corner bottom">${index}</div>
    `;
}

export class UIController {
    _escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    clearActiveDealAnimation() {
        this._dealAnimSeq = (this._dealAnimSeq || 0) + 1;
        if (Array.isArray(this.dealFlyerTimers)) {
            for (let i = 0; i < this.dealFlyerTimers.length; i++) {
                clearTimeout(this.dealFlyerTimers[i]);
            }
        }
        this.dealFlyerTimers = [];
        const dealLayer = document.getElementById('deal-layer');
        if (dealLayer) {
            if (window.gsap) {
                try { gsap.killTweensOf(dealLayer.querySelectorAll('*')); } catch (e) {}
            }
            dealLayer.innerHTML = '';
        }
        this.dealingAnimationActive = false;
        this.isDealingState = false;
        this._dealFlyersBuilt = false;
    }

    clearActiveRevealAnimation() {
        this._revealAnimSeq = (this._revealAnimSeq || 0) + 1;
        if (this._revealFailsafeTimer) {
            clearTimeout(this._revealFailsafeTimer);
            this._revealFailsafeTimer = null;
        }
        if (Array.isArray(this._revealTimers)) {
            for (let i = 0; i < this._revealTimers.length; i++) {
                clearTimeout(this._revealTimers[i]);
            }
        }
        this._revealTimers = [];
        const blast = document.getElementById('dramatic-reveal');
        if (blast) {
            if (window.gsap) {
                try { gsap.killTweensOf(blast); gsap.killTweensOf(blast.querySelectorAll('*')); } catch (e) {}
            }
            blast.style.display = 'none';
            blast.style.pointerEvents = 'none';
        }
        this.animatingReveal = false;
    }

    clearActivePairAnimation() {
        this._pairAnimSeq = (this._pairAnimSeq || 0) + 1;
        if (this._pairTimer) {
            clearTimeout(this._pairTimer);
            this._pairTimer = null;
        }
        const splash = document.getElementById('royal-pair-splash');
        if (splash) {
            if (window.gsap) {
                try { gsap.killTweensOf(splash); } catch (e) {}
            }
            splash.style.display = 'none';
        }
    }

    updateRecentTrickDock() {
        const dock = document.getElementById('recent-trick-dock');
        const dockText = document.getElementById('recent-trick-dock-text');
        if (dock && !this.engine.roundTricks?.length) dock.style.display = 'none';
        if (dock && dockText && this.engine.roundTricks && this.engine.roundTricks.length > 0) {
            let lastTrk = this.engine.roundTricks[this.engine.roundTricks.length - 1];
            let wName = COMPASS_SHORT[lastTrk.winningPlayer] || `P${lastTrk.winningPlayer}`;
            let isMine = (lastTrk.winningPlayer === mySeat && mySeat !== 99);
            const hi = currentLang === 'hi';
            const who = isMine ? (hi ? 'आप' : 'You') : wName;
            dockText.textContent = `${hi ? 'पिछली चाल' : 'Last trick'} · ${who} +${lastTrk.points}  ›`;
            dock.style.display = 'inline-flex';
        }
    }

    applyPendingMasterState() {
        if (!isHost && this.pendingMasterState) {
            let pState = this.pendingMasterState;
            this.pendingMasterState = null;
            let localTricks = (this.engine.roundTricks || []).length;
            let masterTricks = pState.roundTricksCount !== undefined ? pState.roundTricksCount : localTricks;
            let isStaleTrickOver = (pState.phase === 'TRICK_OVER' && masterTricks <= localTricks && (!pState.trickCards || pState.trickCards.length === 0));
            if (!isStaleTrickOver) {
                this.engine.syncFromMasterState(pState);
                this.renderStaticBoard();
                this.syncTable();
            }
        }
    }

    constructor(engine) {
        this.engine = engine;
        if (this.engine && this.engine.callbacks) {
            this.engine.callbacks.onLog = (msg) => this.renderLog(msg);
            this.engine.callbacks.onBid = (pIndex, val) => this.handleRemoteBidUI(pIndex, val, false);
            this.engine.callbacks.onBidWon = (pIndex, val) => {
                if (typeof mySeat !== 'undefined' && pIndex === mySeat && mySeat !== 99) {
                    // The suit picker includes the winning bid.
                    playSound('trump_select');
                } else {
                    // Remote/Bot winner: Show bid splash banner
                    this.handleRemoteBidUI(pIndex, val, true);
                }
            };
        }
        this.playerNames = ["SOUTH", "EAST", "NORTH", "WEST"];
        this.isDealingState = false; this.uiTrumpRevealed = false; this.animatingReveal = false; 
        this.aiTimer = null; this.trickTimer = null;
        this._aiWatchdogTimer = null; this._trickAnimationWatchdog = null;
        this.animatingTrick = false; this.isAIThinking = false;
        this.isCardDragging = false;
        this.pendingMasterState = null;
        this.lastAnimatedDealKey = null;
        this._dealAnimSeq = 0;
        this.dealFlyerTimers = [];
        this.lastStateUpdateTime = Date.now();
        this.turnSecondsLeft = 60;
        this.turnCountdownTimer = null;
        this.turnTimerSeat = -1;
        this.animQueue = new RenderQueue(this);
        this.sweepAnimations = [];
        this.trickBeat2Timer = null;
        this.trickBreathingTimer = null;
        this._trickAnimSeq = 0;
        this._revealAnimSeq = 0;
        this._revealTimers = [];
        this._pairAnimSeq = 0;
        this._pairTimer = null;
        this._botTellTimer = null;
    }

    clearActiveTrickAnimation() {
        if (this._trickAnimationWatchdog) {
            clearTimeout(this._trickAnimationWatchdog);
            this._trickAnimationWatchdog = null;
        }
        if (this.trickTimer) {
            clearTimeout(this.trickTimer);
            this.trickTimer = null;
        }
        if (this.trickBeat2Timer) {
            clearTimeout(this.trickBeat2Timer);
            this.trickBeat2Timer = null;
        }
        if (this.trickBreathingTimer) {
            clearTimeout(this.trickBreathingTimer);
            this.trickBreathingTimer = null;
        }
        this.sweepAnimations.forEach(animation => animation.cancel());
        this.sweepAnimations = [];
        this._trickAnimSeq = (this._trickAnimSeq || 0) + 1;
    }

    handleRemoteBidUI(pIndex, val, won) {
        playSound(won ? 'trump_select' : val === 'Pass' ? 'pass' : 'bid');
        if (this.engine.phase === 'BIDDING') this.renderStaticBoard();
    }

    updatePlayerNames() {
        let t = I18N[currentLang] || I18N.en;
        const hi = currentLang === 'hi';
        const spectating = mySeat === 99;
        this.playerNames = COMPASS_FULL.map((dir, seat) => {
            const direction = hi ? t.dirs[dir] : ['South', 'East', 'North', 'West'][seat];
            if (seat === mySeat) return hi ? 'आप' : 'You';
            if (humanSeats.includes(seat) && !COMPASS_FULL.includes(playerCustomNames[seat])) {
                return playerCustomNames[seat] || direction;
            }
            if (!spectating && seat === (mySeat + 2) % 4) return hi ? 'साथी' : 'Partner';
            return direction;
        });
        document.getElementById('t1-header').textContent = spectating ? 'N + S' : hi ? 'आपकी टीम' : 'Your team';
        document.getElementById('t2-header').textContent = spectating ? 'E + W' : hi ? 'विरोधी' : 'Opponents';
    }

    renderBidGrid(container) {
        const { playerBids, highestBidder, currentBid, currentTurn } = this.engine;
        const hi = currentLang === 'hi';
        const seats = this.playerNames.map((name, seat) => {
            const badge = document.createElement('div');
            const leading = seat === highestBidder;
            const bid = leading ? currentBid : playerBids?.[seat];
            const passed = bid === 'Pass';
            const active = seat === currentTurn && !passed && !leading;
            badge.className = 'bid-seat-badge';
            badge.classList.toggle('leading', leading);
            badge.classList.toggle('passed', passed);
            badge.classList.toggle('on-turn', active);
            const label = document.createElement('span');
            label.className = 'bid-name';
            label.textContent = name.length > 9 ? `${COMPASS_SHORT[seat]} · ${name}` : name;
            badge.title = name;
            const value = document.createElement('strong');
            value.className = 'seat-action';
            const pending = seat === mySeat ? (hi ? 'बारी' : 'Your turn') : (hi ? 'बोली' : 'Bidding');
            value.textContent = passed ? (hi ? 'पास' : 'Pass') : bid ?? (active ? pending : '—');
            if (active && bid == null) badge.classList.add('awaiting');
            badge.append(label, value);
            return badge;
        });
        container.replaceChildren(...seats);
    }

    renderLiveAuction() {
        const panel = document.getElementById('live-auction');
        const { phase, highestBidder, currentBid, currentTurn } = this.engine;
        panel.hidden = phase !== 'BIDDING';
        if (panel.hidden) return;
        const hi = currentLang === 'hi';
        const leader = this.playerNames[highestBidder];
        const turn = this.playerNames[currentTurn];
        document.getElementById('auction-high').textContent = highestBidder < 0
            ? (hi ? 'न्यूनतम बोली 16' : 'Minimum bid 16')
            : (hi ? `ऊँची बोली ${currentBid} · ${leader}` : `High bid ${currentBid} · ${leader}`);
        document.getElementById('auction-turn').textContent = currentTurn === mySeat
            ? (hi ? 'आपकी बारी' : 'Your turn')
            : (hi ? `${turn} की बारी` : `${turn} to bid`);
        this.renderBidGrid(panel.querySelector('.bid-seat-grid'));
    }

    renderAuctionResult() {
        const result = document.getElementById('auction-result');
        const { phase, highestBidder, currentBid } = this.engine;
        const visible = phase === 'SET_TRUMP' && highestBidder >= 0 && highestBidder !== mySeat;
        document.getElementById('trick-meta-cluster').hidden = phase === 'SET_TRUMP' || phase === 'BIDDING';
        this.renderLiveAuction();
        result.hidden = !visible;
        if (!visible) return;
        const hi = currentLang === 'hi';
        const dir = COMPASS_FULL[highestBidder];
        const seat = hi ? I18N.hi.dirs[dir] : dir;
        const partner = mySeat !== 99 && highestBidder === (mySeat + 2) % 4;
        result.dataset.team = partner ? 'partner' : 'other';
        const title = partner ? (hi ? 'साथी' : 'Partner') : seat;
        const lines = [
            partner ? seat : (hi ? 'बोली' : 'Auction'),
            hi ? `${title} ने बोली जीती` : `${title} won the bid`,
            hi ? 'तुरुप चुन रहे हैं…' : 'Choosing secret trump…',
            String(currentBid)
        ];
        result.querySelectorAll('small,strong,span,b').forEach((node, i) => {
            if (node.textContent !== lines[i]) node.textContent = lines[i];
        });
    }

    renderLog(msg) {
        const l = document.getElementById('log-drawer');
        if (!l) return;
        let safeMsg = this._escapeHtml(msg);
        let formattedMsg = safeMsg.replace(/Player (\d)/g, (match, p1) => {
            const idx = parseInt(p1, 10);
            const pName = this.playerNames[idx] ? this._escapeHtml(this.playerNames[idx]) : match;
            return `<span class='log-highlight'>${pName}</span>`;
        });
        const div = document.createElement('div'); div.className = 'log-entry';
        div.innerHTML = formattedMsg;
        l.insertBefore(div, l.firstChild);
    }

    showSpeechBubble(pIndex, text, emote = '') {
        // In-game bot dialogue comments disabled for clean, distraction-free gameplay
        const bubbles = document.querySelectorAll('.speech-bubble');
        bubbles.forEach(b => b.remove());
        return;
    }


    async animateBotPrePlayTell(pIndex, isSaboteurBluff = false) {
        if (!this.engine || this.engine.phase !== 'PLAYING' || this.engine.currentTurn !== pIndex) return;
        const positions = ['bottom', 'right', 'top', 'left'];
        let visualPos = getVisualPosition(pIndex);
        const seatEl = document.getElementById(`player-${positions[visualPos]}`);
        if (!seatEl || !window.gsap || reduceMotion()) return;

        const cards = seatEl.querySelectorAll('.card, .card-back');
        if (!cards || cards.length === 0) return;

        let targetIdx = Math.floor(Math.random() * cards.length);
        let targetCard = cards[targetIdx];
        let pos = positions[visualPos];

        let moveOffset = (pos === 'top') ? { y: 12 } : (pos === 'left' ? { x: 12 } : (pos === 'right' ? { x: -12 } : { y: -12 }));

        if (isSaboteurBluff && cards.length > 1) {
            let altIdx = (targetIdx + 1) % cards.length;
            let altCard = cards[altIdx];

            playSound('rustle');
            await gsap.to(targetCard, { ...moveOffset, duration: 0.28, ease: "power2.out" });
            await new Promise(r => setTimeout(r, 340));
            if (targetCard.isConnected) {
                await gsap.to(targetCard, { x: 0, y: 0, duration: 0.22, ease: "power2.in", clearProps: 'x,y' });
            }
            if (!this.isAIThinking || this.engine.currentTurn !== pIndex) return;
            await new Promise(r => setTimeout(r, 220));
            if (!this.isAIThinking || this.engine.currentTurn !== pIndex || !altCard.isConnected) return;

            playSound('rustle');
            await gsap.to(altCard, { ...moveOffset, duration: 0.30, ease: "power2.out" });
            this._currentlyLiftedCard = altCard;
        } else {
            playSound('rustle');
            await gsap.to(targetCard, { ...moveOffset, duration: 0.30, ease: "power2.out" });
            this._currentlyLiftedCard = targetCard;
        }
    }

    resetBotPrePlayTell() {
        if (this._currentlyLiftedCard && window.gsap) {
            if (this._currentlyLiftedCard.isConnected) {
                gsap.killTweensOf(this._currentlyLiftedCard);
                gsap.set(this._currentlyLiftedCard, { clearProps: 'x,y' });
            }
            this._currentlyLiftedCard = null;
        }
    }

    async animateCardHoverFakeout(pIndex, cardRaw) {
        const positions = ['bottom', 'right', 'top', 'left'];
        let visualPos = getVisualPosition(pIndex);
        const seatEl = document.getElementById(`player-${positions[visualPos]}`);
        if (!seatEl) return;

        const cards = seatEl.querySelectorAll('.card, .player-card-item, .card-item');
        if (!cards || cards.length === 0) return;

        const targetCard = cards[Math.floor(Math.random() * cards.length)];
        if (window.gsap && targetCard && !reduceMotion()) {
            let pos = positions[visualPos];
            let move = (pos === 'top') ? { y: 14 } : (pos === 'left' ? { x: 14 } : (pos === 'right' ? { x: -14 } : { y: -14 }));
            await gsap.to(targetCard, { ...move, duration: 0.30, ease: "power2.out" });
            await new Promise(r => setTimeout(r, 480));
            await gsap.to(targetCard, { x: 0, y: 0, duration: 0.24, ease: "power2.in" });
        }
    }

    generateGamePointsHTML(pts) {
        const label = currentLang === 'hi' ? 'गेम अंक' : 'Game points';
        return `<span title="${label}" aria-label="${label} ${pts}"><small>${currentLang === 'hi' ? 'गेम' : 'Game'}</small> ${pts > 0 ? '+' : ''}${Number(pts)}</span>`;
    }

    updateNumberAnim(elementId, newValue) {
        const el = document.getElementById(elementId);
        if (!el) return;
        if (el.innerText !== String(newValue)) {
            el.innerText = newValue;
            if (window.gsap && !reduceMotion()) {
                gsap.fromTo(el,
                    { scale: 1.45, color: '#fef08a' },
                    { scale: 1, color: 'inherit', duration: 0.35, ease: 'back.out(2)' }
                );
            } else {
                el.classList.remove('anim-bump');
                void el.offsetWidth;
                el.classList.add('anim-bump');
            }
        }
    }

    playCardFromUI(cardIndex, cardEl = null) {
        if (uiLocked || this.animatingTrick || this.animatingReveal || this.dealingAnimationActive || mySeat === 99 || this.engine.currentTurn !== mySeat || this.engine.phase !== 'PLAYING') return false;
        if (typeof mySeat !== 'undefined' && mySeat >= 0 && mySeat < 4) consecutiveTimeouts[mySeat] = 0;
        if (autoPlaySeats[mySeat]) { this.resumeManualControl(); }
        uiLocked = true;
        clearTimeout(window._uiLockSafetyTimer);
        window._uiLockSafetyTimer = setTimeout(() => { uiLocked = false; }, 2000);

        if (cardEl) {
            const rect = cardEl.getBoundingClientRect();
            this.playOrigin = {x:rect.left + rect.width / 2, y:rect.top + rect.height / 2,
                card:this.engine.players[mySeat][cardIndex], time:performance.now()};
        }
        if (gameMode === 'multi') sendNetMessage({type:'PLAY_CARD', player:mySeat, cardIndex});
        else { this.engine.playCard(mySeat, cardIndex); this.gameLoop(); }
        return true;
    }

    attachDragAndFlick(cardEl, cardIndex, playerIndex) {
        let startX = 0, startY = 0, startTime = 0;
        let isDragging = false, hasMoved = false;
        let baseRot = parseFloat(cardEl.style.getPropertyValue('--rot')) || 0;
        const centerTable = document.getElementById('center-table');

        const snapBackCard = () => {
            if (window.gsap) {
                gsap.killTweensOf(cardEl);
                gsap.to(cardEl, {
                    x: 0,
                    y: 0,
                    scale: 1,
                    rotation: baseRot,
                    duration: 0.24,
                    ease: "back.out(2)",
                    clearProps: "x,y,scale,rotation",
                    onComplete: () => {
                        cardEl.style.transform = 'rotate(var(--rot)) translateY(var(--y-lift))';
                        cardEl.style.zIndex = (cardIndex + 10).toString();
                    }
                });
            } else {
                cardEl.style.transform = 'rotate(var(--rot)) translateY(var(--y-lift))';
                cardEl.style.zIndex = (cardIndex + 10).toString();
            }
        };

        const onPointerDown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            if (uiLocked || this.animatingTrick || this.animatingReveal || this.dealingAnimationActive || mySeat === 99 || this.engine.currentTurn !== mySeat || this.engine.phase !== 'PLAYING') return;
            startX = e.clientX;
            startY = e.clientY;
            startTime = performance.now();
            isDragging = true;
            hasMoved = false;
            this.isCardDragging = true;
            try { cardEl.setPointerCapture(e.pointerId); } catch(err) {}
            cardEl.style.setProperty('--drag', getComputedStyle(cardEl).transform);
            cardEl.classList.add('dragging-card');
            cardEl.style.zIndex = '300';
        };

        const onPointerMove = (e) => {
            if (!isDragging) return;
            let dx = e.clientX - startX;
            let dy = e.clientY - startY;
            if (!hasMoved && Math.hypot(dx, dy) > 8) {
                hasMoved = true;
            }
            if (hasMoved) {
                dy = Math.min(dy, 12);
                let dragRot = baseRot + dx * 0.12;
                cardEl.style.setProperty('--drag', `translate(${dx}px, ${dy}px) rotate(${dragRot}deg) scale(1.08)`);
                if (dy < -55) {
                    if (centerTable) centerTable.classList.add('drag-target-active');
                } else {
                    if (centerTable) centerTable.classList.remove('drag-target-active');
                }
            }
        };

        const onPointerCancel = (e) => {
            if (!isDragging) return;
            isDragging = false;
            this.isCardDragging = false;
            try { cardEl.releasePointerCapture(e.pointerId); } catch(err) {}
            cardEl.classList.remove('dragging-card');
            if (centerTable) centerTable.classList.remove('drag-target-active');
            snapBackCard();
        };

        const onPointerUp = (e) => {
            if (!isDragging) return;
            isDragging = false;
            this.isCardDragging = false;
            try { cardEl.releasePointerCapture(e.pointerId); } catch(err) {}
            cardEl.classList.remove('dragging-card');
            if (centerTable) centerTable.classList.remove('drag-target-active');

            if (uiLocked || this.animatingTrick || this.animatingReveal || this.dealingAnimationActive || mySeat === 99 || this.engine.currentTurn !== mySeat || this.engine.phase !== 'PLAYING') {
                snapBackCard();
                return;
            }

            let dx = e.clientX - startX;
            let dy = e.clientY - startY;
            let dt = Math.max(1, performance.now() - startTime);
            let vy = (dy / dt) * 1000;

            if (!hasMoved || dy < -55 || (dy < -16 && vy < -220)) {
                this.playCardFromUI(cardIndex, cardEl);
            } else {
                // Snap back into hand
                snapBackCard();
            }
        };

        cardEl.addEventListener('pointerdown', onPointerDown);
        cardEl.addEventListener('pointermove', onPointerMove);
        cardEl.addEventListener('pointerup', onPointerUp);
        cardEl.addEventListener('pointercancel', onPointerCancel);
    }

    attachMagneticScrub(row) {
        if (!row) return;
        let rafPending = false;
        let lastClientX = 0;
        const updateScrub = () => {
            rafPending = false;
            if (this.isCardDragging || !row.isConnected) return;
            const cards = Array.from(row.querySelectorAll('.card:not(.dragging-card)'));
            const rects = cards.map(c => c.getBoundingClientRect());
            cards.forEach((c, idx) => {
                const r = rects[idx];
                const cardCenter = r.left + r.width / 2;
                const dist = lastClientX - cardCenter;
                const maxDist = 65;
                if (Math.abs(dist) < maxDist) {
                    const factor = 1 - Math.abs(dist) / maxDist;
                    const shiftX = dist < 0 ? -factor * 8 : factor * 8;
                    const liftY = factor * 14;
                    c.style.setProperty('--scrub-x', `${shiftX.toFixed(1)}px`);
                    c.style.setProperty('--scrub-y', `-${liftY.toFixed(1)}px`);
                } else {
                    c.style.setProperty('--scrub-x', '0px');
                    c.style.setProperty('--scrub-y', '0px');
                }
            });
        };
        row.addEventListener('pointermove', (e) => {
            if (e.pointerType === 'touch' || this.isCardDragging) return;
            lastClientX = e.clientX;
            if (!rafPending) {
                rafPending = true;
                requestAnimationFrame(updateScrub);
            }
        });
        row.addEventListener('pointerleave', () => {
            const cards = Array.from(row.querySelectorAll('.card'));
            cards.forEach((c) => {
                c.style.setProperty('--scrub-x', '0px');
                c.style.setProperty('--scrub-y', '0px');
            });
        });
    }

    toggleTrackerDrawer() {
        const drawer = document.getElementById('tracker-drawer');
        if (!drawer) return;
        drawer.classList.toggle('open');
        if (drawer.classList.contains('open')) {
            this.updateTrackerUI();
        }
    }

    updateTrackerUI() {
        const grid = document.getElementById('tracker-cards-grid');
        if (!grid) return;
        grid.innerHTML = '';

        const suits = ['♠', '♥', '♣', '♦'];
        const ranks = [
            { r: 'J', pts: 3 },
            { r: '9', pts: 2 },
            { r: 'A', pts: 1 },
            { r: '10', pts: 1 }
        ];

        let pointsRemaining = 28;
        let jacksRemaining = 4;
        let ninesRemaining = 4;

        suits.forEach(s => {
            const isRed = (s === '♥' || s === '♦');
            const col = document.createElement('div');
            col.className = 'tracker-suit-col';
            col.innerHTML = `<div class="tracker-suit-header ${isRed ? 'red' : 'black'}">${s}</div>`;

            ranks.forEach(item => {
                const played = (this.engine.playedCardsHistory || []).some(c => c && c.suit === s && c.rank === item.r);
                if (played) {
                    pointsRemaining -= item.pts;
                    if (item.r === 'J') jacksRemaining--;
                    if (item.r === '9') ninesRemaining--;
                }
                const cardDiv = document.createElement('div');
                cardDiv.className = `tracker-card-item ${isRed ? 'red' : 'black'} ${played ? 'played' : ''}`;
                cardDiv.innerHTML = `
                    <span class="t-rank">${item.r}</span>
                    <span class="t-pts">+${item.pts}</span>
                `;
                col.appendChild(cardDiv);
            });
            grid.appendChild(col);
        });

        const ptsRemEl = document.getElementById('tracker-pts-rem');
        if (ptsRemEl) ptsRemEl.innerText = Math.max(0, pointsRemaining);
        const jRemEl = document.getElementById('tracker-jacks-rem');
        if (jRemEl) jRemEl.innerText = `Jacks: ${jacksRemaining}/4`;
        const nRemEl = document.getElementById('tracker-nines-rem');
        if (nRemEl) nRemEl.innerText = `Nines: ${ninesRemaining}/4`;
    }

    updateSecretTrumpVault() {
        const vault = document.getElementById('secret-trump-vault');
        if (vault) vault.style.display = 'none';

        const headerPill = document.getElementById('trump-status') || document.getElementById('header-trump-status') || document.getElementById('trump-badge');
        if (!headerPill) return;

        const isActive = !(this.engine.phase === 'LOBBY' || this.engine.phase === 'BIDDING' || this.engine.phase === 'DEALING_1' || this.engine.highestBidder === -1);
        const isBidderMe = (this.engine.highestBidder === mySeat && mySeat !== 99);
        const canPeek = isActive && !!this.engine.trumpSuit && !this.engine.trumpRevealed && isBidderMe;
        const canAskReveal = isActive && !this.engine.trumpRevealed && !isBidderMe && this.engine.canRevealTrump(mySeat);

        headerPill.disabled = !(canPeek || canAskReveal);
        headerPill.style.cursor = (canPeek || canAskReveal) ? 'pointer' : 'default';
        headerPill.title = canPeek ? 'Tap to peek secret trump' : (canAskReveal ? 'Tap to reveal trump' : '');
        if (!headerPill.dataset.vaultBound) {
            headerPill.dataset.vaultBound = '1';
            headerPill.addEventListener('click', () => this.onVaultTokenClick());
        }
    }

    onVaultTokenClick() {
        if (this.engine.trumpRevealed || this.animatingReveal || this.dealingAnimationActive) return;
        if (mySeat === 99 || this.engine.highestBidder !== mySeat) {
            if (mySeat !== 99 && this.engine.canRevealTrump(mySeat)) {
                this.onAskRevealClick();
                return;
            }
            this.renderLog(currentLang === 'hi' ? "🔒 हुकुम गुप्त है! जब आपके पास चाल का रंग न हो, तब 'हुकुम खोलें' बटन दबाएं।" : "🔒 Secret Trump is locked! Click 'Reveal Trump' when you have no cards of the led suit.");
            return;
        }
        playSound('trump_select');
        const suit = this.engine.trumpSuit;
        if (!suit) return;
        const isRed = (suit === '♥' || suit === '♦');
        const color = isRed ? '#ef4444' : '#38bdf8';
        const headerPill = document.getElementById('trump-status') || document.getElementById('header-trump-status') || document.getElementById('trump-badge');
        if (headerPill) {
            if (this._peekTimer) clearTimeout(this._peekTimer);
            const prevHtml = headerPill.dataset.lockedHtml || headerPill.innerHTML;
            headerPill.dataset.lockedHtml = prevHtml;
            headerPill.innerHTML = `👁️ <span style="color:${color}; font-weight:bold;">${suit}</span> (Secret)`;
            this._peekTimer = setTimeout(() => {
                if (!this.engine.trumpRevealed && this.engine.trumpSuit === suit && this.engine.highestBidder === mySeat && headerPill.dataset.lockedHtml) {
                    headerPill.innerHTML = headerPill.dataset.lockedHtml;
                }
                delete headerPill.dataset.lockedHtml;
            }, 1800);
        }
    }

    updateTurnUrgencyRing(badgeEl, isCurrent, actualPlayerIndex) {
        if (!badgeEl) return;
        let existingSvg = badgeEl.querySelector('.turn-urgency-svg');
        if (!isCurrent) {
            if (existingSvg) {
                if (window.gsap) {
                    const existingRect = existingSvg.querySelector('.turn-urgency-rect');
                    if (existingRect) gsap.killTweensOf(existingRect);
                }
                existingSvg.remove();
            }
            return;
        }

        if (!existingSvg) {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('class', 'turn-urgency-svg');
            const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            rect.setAttribute('class', 'turn-urgency-rect');
            rect.setAttribute('x', '2');
            rect.setAttribute('y', '2');
            rect.setAttribute('width', 'calc(100% - 4px)');
            rect.setAttribute('height', 'calc(100% - 4px)');
            svg.appendChild(rect);
            badgeEl.appendChild(svg);
            existingSvg = svg;
        }

        const rect = existingSvg.querySelector('.turn-urgency-rect');
        if (!rect) return;

        let isHuman = (actualPlayerIndex === mySeat && mySeat !== 99);
        if (isHuman && (this.engine.phase === 'BIDDING' || this.engine.phase === 'PLAYING')) {
            if (window.gsap) {
                gsap.killTweensOf(rect);
                rect.setAttribute('class', 'turn-urgency-rect');
                gsap.fromTo(rect, 
                    { strokeDashoffset: 0 },
                    { 
                        strokeDashoffset: 260, 
                        duration: 30, 
                        ease: "linear",
                        onUpdate: function() {
                            let prog = this.progress();
                            if (prog > 0.8) rect.setAttribute('class', 'turn-urgency-rect critical');
                            else if (prog > 0.6) rect.setAttribute('class', 'turn-urgency-rect warning');
                        }
                    }
                );
            }
        } else {
            if (window.gsap) {
                gsap.killTweensOf(rect);
                rect.setAttribute('class', 'turn-urgency-rect');
                gsap.fromTo(rect,
                    { strokeDashoffset: 0, opacity: 0.6 },
                    { strokeDashoffset: 120, opacity: 1, duration: 1.2, repeat: -1, yoyo: true, ease: "sine.inOut" }
                );
            }
        }
    }

    clearTrickWinnerHalo() {
        const positions = ['bottom', 'right', 'top', 'left'];
        for (let i = 0; i < 4; i++) {
            const el = document.getElementById(`player-${positions[i]}`);
            if (!el) continue;
            const badge = el.querySelector('.player-badge');
            if (badge) {
                badge.classList.remove('trick-winner-halo-friend', 'trick-winner-halo-enemy');
            }
            const crown = el.querySelector('.seat-winner-crown');
            if (crown) crown.remove();
        }
        const winPill = document.getElementById('trick-winner-pill');
        if (winPill) winPill.style.display = 'none';
    }

    updateTrickWinnerHalo(winner) {
        if (!winner || !this.engine.trickCards || this.engine.trickCards.length === 0 || (this.engine.phase !== 'PLAYING' && this.engine.phase !== 'TRICK_OVER')) {
            this.clearTrickWinnerHalo();
            return;
        }

        const positions = ['bottom', 'right', 'top', 'left'];
        let visualPos = getVisualPosition(winner.player);
        let myTeam = (mySeat === 0 || mySeat === 2 || mySeat === 99) ? 1 : 2;
        let winTeam = (winner.player === 0 || winner.player === 2) ? 1 : 2;
        let isFriend = (winTeam === myTeam);
        let haloClass = isFriend ? 'trick-winner-halo-friend' : 'trick-winner-halo-enemy';

        for (let i = 0; i < 4; i++) {
            const el = document.getElementById(`player-${positions[i]}`);
            if (!el) continue;
            const badge = el.querySelector('.player-badge');
            if (!badge) continue;
            const existingCrown = badge.querySelector('.seat-winner-crown');
            if (existingCrown) existingCrown.remove();

            if (i === visualPos) {
                if (!badge.classList.contains(haloClass)) {
                    badge.classList.remove('trick-winner-halo-friend', 'trick-winner-halo-enemy');
                    badge.classList.add(haloClass);
                    if (window.gsap && !reduceMotion()) {
                        gsap.fromTo(badge, { scale: 1.12 }, { scale: 1.04, duration: 0.28, ease: "back.out(1.8)" });
                    }
                }
            } else {
                badge.classList.remove('trick-winner-halo-friend', 'trick-winner-halo-enemy');
            }
        }
    }

    updateTrickHUD() {
        const pill = document.getElementById('trick-hud-pill');
        const ptsPill = document.getElementById('trick-pts-pill');
        const winPill = document.getElementById('trick-winner-pill');
        let t = I18N[currentLang] || I18N.en;

        if (this.engine.phase !== 'PLAYING') hideYourTurnBanner();
        if (this.engine.phase === 'SET_TRUMP') return;
        if (this.engine.phase === 'DEALING_1' || this.engine.phase === 'DEALING_2') {
            this.clearTrickWinnerHalo();
            if (winPill) winPill.style.display = 'none';
            let isRound2 = (this.engine.phase === 'DEALING_2');
            let dealText = isRound2 
                ? (currentLang === 'hi' ? '🎴 राउंड 2 के पत्ते बांटे जा रहे हैं...' : '🎴 Dealing Round 2 (4 Cards)...')
                : (currentLang === 'hi' ? '🎴 पहले 4 पत्ते बांटे जा रहे हैं...' : '🎴 Dealing 4 Cards...');
            if (pill) { pill.className = ''; pill.innerHTML = `<span>${dealText}</span>`; }
            if (ptsPill) ptsPill.innerHTML = `<span>💰 ${isRound2 ? (currentLang === 'hi' ? 'अंतिम राउंड' : 'Final Round') : (currentLang === 'hi' ? 'न्यूनतम बोली: 16' : 'Min Bid: 16')}</span>`;
            return;
        }

        if (this.engine.phase === 'BIDDING') {
            this.clearTrickWinnerHalo();
            if (winPill) winPill.style.display = 'none';
            return;
        }

        let ptsWord = (t && t.pts) ? t.pts : (currentLang === 'hi' ? 'अंक' : 'pts');

        if (this.engine.phase === 'ROUND_OVER') return;
        if (this.engine.trickCards.length === 0) {
            this.clearTrickWinnerHalo();
            if (winPill) winPill.style.display = 'none';
            const lead = this.playerNames[this.engine.currentTurn];
            if (ptsPill) ptsPill.textContent = this.engine.currentTurn === mySeat ? ''
                : currentLang === 'hi' ? `चाल · ${lead}` : `${lead} leads`;
            // Show your-turn banner if it's human's lead
            if (this.engine.currentTurn === mySeat && mySeat !== 99) {
                if (typeof showYourTurnBanner === 'function') showYourTurnBanner(currentLang === 'hi' ? 'आपकी बारी · चाल चलें' : 'Your turn · Lead a card', 0);
                if (typeof showKbdHintBar === 'function') showKbdHintBar();
            } else {
                if (typeof hideYourTurnBanner === 'function') hideYourTurnBanner();
            }
        } else {
            let winner = this.engine._getCurrentTrickWinner();
            this.updateTrickWinnerHalo(winner);
            let pts = this.engine._countPointsInTrick();
            let myTeam = (mySeat === 0 || mySeat === 2 || mySeat === 99) ? 1 : 2;
            let winTeam = winner ? ((winner.player === 0 || winner.player === 2) ? 1 : 2) : myTeam;
            let isUserTeam = (winTeam === myTeam);

            // Render Center Trick Winner Pill
            if (winPill && winner && winner.card) {
                let seatLabel = '';
                let dirFull = COMPASS_FULL[winner.player] || 'West';
                let dirLetter = COMPASS_SHORT[winner.player] || 'W';
                if (winner.player === mySeat && mySeat !== 99) {
                    seatLabel = currentLang === 'hi' ? `आप (${dirLetter})` : `You (${dirLetter})`;
                } else if (winner.player === (mySeat + 2) % 4 && mySeat !== 99) {
                    seatLabel = currentLang === 'hi' ? `साथी (${dirLetter})` : `Partner (${dirLetter})`;
                } else {
                    seatLabel = `${dirFull} (${dirLetter})`;
                }

                let isCardRed = (winner.card.suit === '♥' || winner.card.suit === '♦');
                let cardBadgeHTML = `<span class="trick-winner-card-badge" style="color:${isCardRed ? '#f87171' : '#fff'};">${winner.card.rank}${winner.card.suit}</span>`;

                winPill.className = `trick-winner-pill ${isUserTeam ? 'winner-user-team' : 'winner-opp-team'}`;
                winPill.innerHTML = `
                    <span>${currentLang === 'hi' ? 'आगे' : 'Winning'} · ${seatLabel.split(' (')[0]}</span>
                    ${cardBadgeHTML}
                `;
                winPill.style.display = 'flex';
            }

            // Render Trick Pot & Led Suit pill
            let ledSuit = this.engine.leadSuit || (this.engine.trickCards[0] && this.engine.trickCards[0].card ? this.engine.trickCards[0].card.suit : '');
            let ledColor = (ledSuit === '♥' || ledSuit === '♦') ? '#f87171' : '#f8fafc';
            if (ptsPill) {
                ptsPill.innerHTML = `
                    <span>${currentLang === 'hi' ? 'चाल' : 'Led'} <b style="color:${ledColor}; font-weight:800;">${ledSuit}</b></span>
                    <span style="opacity:0.4;">•</span>
                    <span><b>${pts}</b> ${ptsWord}</span>
                `;
            }

            // Show/hide banner based on whose turn it is mid-trick with context-aware void guidance
            if (this.engine.phase === 'PLAYING' && this.engine.currentTurn === mySeat && mySeat !== 99) {
                let myHand = this.engine.players[mySeat] || [];
                let leadSuit = this.engine.leadSuit || (this.engine.trickCards[0] && this.engine.trickCards[0].card ? this.engine.trickCards[0].card.suit : null);
                let hasLead = leadSuit ? myHand.some(c => c && c.suit === leadSuit) : true;

                const hi = currentLang === 'hi';
                const mustTrump = this.engine.justRevealedBy === mySeat && myHand.some(c => c.suit === this.engine.trumpSuit);
                const turnMsg = hasLead
                    ? (hi ? `${leadSuit} चलें` : `Follow ${t.suits[leadSuit] || leadSuit}`)
                    : mustTrump ? (hi ? 'तुरुप चलें' : `Play trump · ${this.engine.trumpSuit}`)
                    : (hi ? `${leadSuit} नहीं है` : `Void in ${leadSuit}`);
                if (typeof showYourTurnBanner === 'function') showYourTurnBanner(turnMsg, 0);
            } else {
                if (typeof hideYourTurnBanner === 'function') hideYourTurnBanner();
            }
        }

        // Update Lead Suit Watermark on center felt
        const watermark = document.getElementById('lead-suit-watermark');
        if (watermark) {
            if (this.engine.trickCards.length > 0 && this.engine.leadSuit) {
                let s = this.engine.leadSuit;
                let isRed = (s === '♥' || s === '♦');
                let hasTrumpCut = this.engine.trumpRevealed && this.engine.trickCards.some(tc => tc && tc.card && tc.card.suit === this.engine.trumpSuit && tc.card.suit !== this.engine.leadSuit);
                watermark.className = `visible ${hasTrumpCut ? 'trump-cut-active' : ''}`;
                watermark.innerHTML = `
                    <div class="lead-watermark-symbol ${isRed ? 'red' : 'black'}">${s}</div>
                `;
            } else {
                watermark.className = '';
                watermark.innerHTML = '';
            }
        }
    }

    renderStaticBoard() {
        if(this.animatingTrick) return; 
        if (typeof updateScreenMetrics === 'function') updateScreenMetrics();
        updateTopCompassBar();

        this.renderAuctionResult();

        let showT1First = (mySeat === 0 || mySeat === 2 || mySeat === 99);
        const t1GamePtsEl = document.getElementById('t1-game-pts');
        const t2GamePtsEl = document.getElementById('t2-game-pts');
        if (t1GamePtsEl) t1GamePtsEl.innerHTML = this.generateGamePointsHTML(showT1First ? this.engine.t1GamePts : this.engine.t2GamePts);
        if (t2GamePtsEl) t2GamePtsEl.innerHTML = this.generateGamePointsHTML(showT1First ? this.engine.t2GamePts : this.engine.t1GamePts);

        this.updateNumberAnim('t1-trick-pts', showT1First ? this.engine.t1TrickPts : this.engine.t2TrickPts);
        this.updateNumberAnim('t2-trick-pts', showT1First ? this.engine.t2TrickPts : this.engine.t1TrickPts);
        
        const t1Target = document.getElementById('t1-bid-target');
        const t2Target = document.getElementById('t2-bid-target');
        const pairBadgeEl = document.getElementById('pair-badge');
        if (pairBadgeEl) pairBadgeEl.style.display = this.engine.pairDeclared ? 'inline-block' : 'none';
        
        const bidder = this.engine.highestBidder;
        const firstBids = bidder >= 0 && (bidder % 2 === 0) === showT1First;
        t1Target.style.display = firstBids ? 'inline-block' : 'none';
        t2Target.style.display = bidder >= 0 && !firstBids ? 'inline-block' : 'none';

        for (const [side, points, target] of [
            ['t1', showT1First ? this.engine.t1TrickPts : this.engine.t2TrickPts, t1Target],
            ['t2', showT1First ? this.engine.t2TrickPts : this.engine.t1TrickPts, t2Target]
        ]) {
            const hasBid = target.style.display === 'inline-block';
            const goal = hasBid ? this.engine.currentBid : 28;
            const meter = document.querySelector('.team-hud.' + side);
            meter.style.setProperty('--earned', Math.min(100, points * 100 / goal) + '%');
            if (hasBid) target.textContent = (currentLang === 'hi' ? 'लक्ष्य ' : 'Bid ') + goal;
        }
        this.updateRecentTrickDock();
        let t = I18N[currentLang] || I18N.en;
        const bidStatusEl = document.getElementById('bid-status');
        const trumpStatusEl = document.getElementById('trump-status');
        if (this.engine.phase === 'DEALING_1' || this.engine.phase === 'DEALING_2') {
            let isRound2 = (this.engine.phase === 'DEALING_2');
            if (bidStatusEl) bidStatusEl.innerText = isRound2 
                ? (currentLang === 'hi' ? 'अंतिम राउंड' : 'Final Round') 
                : (currentLang === 'hi' ? 'न्यूनतम बोली: 16' : 'Min Bid: 16');
            if (trumpStatusEl) trumpStatusEl.innerText = isRound2
                ? (currentLang === 'hi' ? 'चरण 2 • 4 पत्ते' : 'Phase 2 • Dealing 4 Cards')
                : (currentLang === 'hi' ? 'चरण 1 • 4 पत्ते' : 'Phase 1 • Dealing 4 Cards');
        } else if (this.engine.phase === 'BIDDING') {
            if (bidStatusEl) bidStatusEl.textContent = t.bidding;
            if (trumpStatusEl) trumpStatusEl.textContent = currentLang === 'hi' ? 'पहले 4 पत्ते' : 'First 4 cards';
        } else if (this.engine.highestBidder !== -1) {
            if (bidStatusEl) bidStatusEl.innerText = this.engine.phase === 'SET_TRUMP'
                ? (currentLang === 'hi' ? 'तुरुप चुनें' : 'Set trump')
                : `${currentLang === 'hi' ? 'चाल' : 'Trick'} ${Math.min(8, this.engine.roundTricks.length + 1)} / 8`;
            if (this.engine.trumpRevealed) {
                if (trumpStatusEl) {
                    const suit = this.engine.trumpSuit || '♠';
                    const suitColor = (suit === '♥' || suit === '♦') ? '#ff969d' : '#acdeff';
                    trumpStatusEl.style.display = 'inline-block';
                    trumpStatusEl.innerHTML = `${t.trump} · <strong style="color:${suitColor}">${t.suits[suit]}</strong>`;
                }
            } else if (mySeat === this.engine.highestBidder && this.engine.trumpSuit) {
                if (trumpStatusEl) {
                    trumpStatusEl.style.display = 'inline-block';
                    trumpStatusEl.textContent = currentLang === 'hi' ? 'तुरुप देखें' : 'Peek trump';
                }
            } else {
                if (trumpStatusEl) {
                    trumpStatusEl.style.display = 'inline-block';
                    trumpStatusEl.innerText = t.secretTrump;
                }
            }
        }

        // Compass fixes seat badges and trick directions. Keep the private
        // hand in reach at the bottom, independent of the user's seat.
        const dock = document.getElementById('private-hand');
        const useDock = mySeat !== 99 && getVisualPosition(mySeat) !== 0;
        if (!useDock || !this.dealingAnimationActive) dock.replaceChildren();
        dock.hidden = !useDock;
        document.getElementById('player-bottom').classList.toggle('remote-seat', useDock || mySeat === 99);
        const positions = ['bottom', 'right', 'top', 'left'];
        let userValidPlays = (this.engine.phase === 'PLAYING' && this.engine.currentTurn === mySeat && mySeat !== 99) ? this.engine.getValidPlayIndices(mySeat) : [];

        for (let i = 0; i < 4; i++) {
            let actualPlayerIndex = getPlayerAtVisualPosition(i);
            const el = document.getElementById(`player-${positions[i]}`);
            if (!el) continue;
            
            let isMe = (actualPlayerIndex === mySeat && mySeat !== 99);
            let isPartner = (actualPlayerIndex === (mySeat + 2) % 4 && mySeat !== 99);
            let badgeClass = isPartner ? 'player-badge partner' : (isMe ? 'player-badge' : 'player-badge enemy');
            let isDealing = (this.engine.phase === 'DEALING_1' || this.engine.phase === 'DEALING_2');
            let isCurrent = (actualPlayerIndex === this.engine.currentTurn && this.engine.phase !== 'ROUND_OVER' && !isDealing);
            if (isCurrent) badgeClass += ' active-turn'; 

            const bidderCrown = this.engine.phase !== 'BIDDING' && actualPlayerIndex === this.engine.highestBidder ? '<span class="bidder-mark" title="Bid winner">♛</span>' : '';
            let cardCount = (this.engine.players[actualPlayerIndex] || []).length;
            let cardStartIndex = (this.engine.phase === 'DEALING_2') ? 4 : 0;
            let displayedCount = this.isDealingState ? cardStartIndex : cardCount;

            // If a deal animation is actively flying cards into existing DOM slots, preserve those card DOM nodes
            // so in-flight onCardLanded callbacks never target detached elements and leave cards hidden.
            const handContainer = isMe && useDock ? dock : el;
            const existingHandCards = handContainer.querySelectorAll('[data-seat][data-card-idx]');
            if (this.dealingAnimationActive && this.isDealingState && this._dealFlyersBuilt && existingHandCards.length === cardCount && cardCount > 0) {
                const badgeElOnly = el.querySelector('.player-badge');
                if (badgeElOnly) {
                    badgeElOnly.className = badgeClass;
                    this.updateTurnUrgencyRing(badgeElOnly, isCurrent, actualPlayerIndex);
                }
                continue;
            }

            const activeBubble = el.querySelector('.speech-bubble');
            if (actualPlayerIndex === mySeat && mySeat !== 99 && this.isCardDragging) {
                this.isCardDragging = false;
            }
            const safePlayerName = this._escapeHtml(this.playerNames[actualPlayerIndex]);
            el.innerHTML = `<div class="${badgeClass}"><span class="player-label">${safePlayerName}</span>${bidderCrown} <span class="card-cnt" id="badge-cnt-${actualPlayerIndex}">${displayedCount}</span></div>`;
            const badgeEl = el.querySelector('.player-badge');
            if (this.engine.phase === 'BIDDING') {
                const bid = this.engine.playerBids?.[actualPlayerIndex];
                const leading = this.engine.highestBidder === actualPlayerIndex;
                const marker = document.createElement('span');
                marker.className = leading ? 'seat-offer high' : 'seat-offer';
                marker.textContent = leading ? this.engine.currentBid
                    : bid === 'Pass' ? (currentLang === 'hi' ? 'पास' : 'Pass') : bid ?? '';
                badgeEl.append(marker);
            }
            if (activeBubble) el.appendChild(activeBubble);
            if (badgeEl) this.updateTurnUrgencyRing(badgeEl, isCurrent, actualPlayerIndex);
            
            if (actualPlayerIndex === mySeat && mySeat !== 99) {
                const row = document.createElement('div');
                row.className = 'my-cards-row';
                let total = (this.engine.players[mySeat] || []).length;
                el.style.setProperty('--hand-count', String(total));
                if (total >= 5) row.classList.add('dense-hand');
                let mid = (total - 1) / 2;
                let isMobile = window.innerWidth <= 680 || (window.innerWidth / window.innerHeight < 1.05 && window.innerWidth <= 820);
                let isShort = window.innerHeight < 600;
                let degMultiplier = isMobile ? (isShort ? 1.6 : 2.2) : 2.8;
                let yLiftMultiplier = isMobile ? (isShort ? 0.8 : 1.3) : 1.8;

                (this.engine.players[mySeat] || []).forEach((card, index) => {
                    const isMyTurnToPlay = (this.engine.phase === 'PLAYING' && this.engine.currentTurn === mySeat && !uiLocked);
                    const isPlayable = isMyTurnToPlay && userValidPlays.includes(index);
                    const div = document.createElement('div');
                    div.className = `card ${card.suit === '♥' || card.suit === '♦' ? 'red' : 'black'}`;
                    div.dataset.seat = actualPlayerIndex;
                    div.dataset.cardIdx = index;

                    let offset = index - mid;
                    let deg = offset * degMultiplier;
                    let yLift = Math.abs(offset) * yLiftMultiplier;
                    div.style.setProperty('--rot', `${deg}deg`);
                    div.style.setProperty('--y-lift', `${yLift}px`);
                    div.style.transform = `rotate(var(--rot)) translateY(var(--y-lift))`;
                    div.style.zIndex = index + 10;

                    if (this.isDealingState && index >= cardStartIndex) {
                        // Keep incoming round 2 cards invisible until their specific flyer arrives
                        div.style.visibility = 'hidden';
                        div.style.opacity = '0';
                    }

                    div.innerHTML = cardFace(card);
                    div.setAttribute('aria-label', `${card.rank} ${t.suits[card.suit]} · ${card.value} ${t.pts}`);
                    if (isMyTurnToPlay && !isPlayable) div.classList.add('unplayable');
                    if (isPlayable) {
                        div.classList.add('playable');
                        div.setAttribute('role', 'button');
                        div.tabIndex = 0;
                        div.onkeydown = event => {
                            if (event.key !== 'Enter' && event.key !== ' ') return;
                            event.preventDefault();
                            this.playCardFromUI(index, div);
                        };
                        div.dataset.cardIndex = String(index);
                        this.attachDragAndFlick(div, index, actualPlayerIndex);
                        // Keyboard index hint overlay
                        const kbdHint = document.createElement('div');
                        kbdHint.className = 'card-kbd-hint';
                        kbdHint.textContent = String(index + 1);
                        div.appendChild(kbdHint);
                    }
                    // Trump glow after reveal
                    if (this.engine.trumpRevealed && card.suit === this.engine.trumpSuit) {
                        div.classList.add('is-trump-card');
                        div.title = I18N[currentLang].trump;
                    }
                    row.appendChild(div);
                });
                this.attachMagneticScrub(row);
                handContainer.appendChild(row);
            } else {
                const row = document.createElement('div');
                row.className = 'opp-cards-row';
                for(let c=0; c<cardCount; c++) {
                    const div = document.createElement('div');
                    div.className = `card card-back`; 
                    div.dataset.seat = actualPlayerIndex;
                    div.dataset.cardIdx = c;
                    if (this.isDealingState && c >= cardStartIndex) {
                        div.style.visibility = 'hidden';
                        div.style.opacity = '0';
                    }
                    row.appendChild(div);
                }
                el.appendChild(row);
            }
        }

        this.updateTrickHUD();
        this.updateSecretTrumpVault();
        if (document.getElementById('tracker-drawer')?.classList.contains('open')) {
            this.updateTrackerUI();
        }
    }

    playHumanDealAnimation(onComplete) {
        const board = document.getElementById('board');
        if (!board || reduceMotion() || !board.animate) return onComplete();

        this.clearActiveDealAnimation();
        this.dealingAnimationActive = this.isDealingState = this._dealFlyersBuilt = true;
        const token = this._dealAnimSeq;
        const second = this.engine.phase === 'DEALING_2';
        const speed = window.GAME_SPEED_MULTIPLIER || 1;
        const later = (delay, fn) => {
            this.dealFlyerTimers.push(setTimeout(() => {
                if (token === this._dealAnimSeq) fn();
            }, delay * speed));
        };
        let layer = document.getElementById('deal-layer');
        if (!layer) {
            layer = document.createElement('div');
            layer.id = 'deal-layer';
            layer.setAttribute('aria-hidden', 'true');
            board.append(layer);
        }
        const deck = document.createElement('div');
        deck.className = 'card card-back shoe';
        layer.append(deck);
        if (!second) {
            playSound('shuffle');
            const cut = deck.cloneNode();
            layer.append(cut);
            cut.animate([{translate:'0'}, {translate:'65% -18%', rotate:'8deg'}, {translate:'0'}],
                {duration:340 * speed, easing:'ease-in-out'}).onfinish = () => cut.remove();
        }
        // Every seat receives the same face-down card. Only the final slot turns face up.
        const start = second ? 100 : 350;
        const interval = 95, flight = 305;
        for (let i = 0; i < 16; i++) {
            const seat = getPlayerAtVisualPosition(i % 4);
            const index = (second ? 4 : 0) + Math.floor(i / 4);
            later(start + i * interval, () => {
                const target = board.querySelector(`.hand [data-seat="${seat}"][data-card-idx="${index}"]`);
                if (!target) return;
                // Compact layouts show only a seat badge for the side players.
                const destination = target.offsetWidth ? target : target.closest('.hand').querySelector('.player-badge');
                const from = deck.getBoundingClientRect(), to = destination.getBoundingClientRect();
                const x = to.x + to.width / 2 - from.x - from.width / 2;
                const y = to.y + to.height / 2 - from.y - from.height / 2;
                const flyer = deck.cloneNode();
                flyer.classList.remove('shoe');
                layer.append(flyer);
                playSound('deal');
                const tilt = target.style.getPropertyValue('--rot') || '0deg';
                const motion = flyer.animate([
                    {translate:'0px 0px', rotate:'0deg'},
                    {translate:`${x * .5}px ${y * .5 - 12}px`, rotate:x < 0 ? '-6deg' : '6deg'},
                    {translate:`${x}px ${y}px`, rotate:tilt}
                ], {duration:flight * speed, easing:'cubic-bezier(.24,.55,.32,1)', fill:'forwards'});
                motion.onfinish = () => {
                    flyer.remove();
                    if (token !== this._dealAnimSeq) return;
                    target.style.visibility = 'visible';
                    target.style.opacity = '1';
                    if (seat === mySeat) target.animate(
                        [{scale:'.1 .9', opacity:.55}, {scale:'1', opacity:1}],
                        {duration:125 * speed, easing:'ease-out'});
                    const count = document.getElementById(`badge-cnt-${seat}`);
                    if (count) count.textContent = index + 1;
                };
            });
        }
        later(start + interval * 15, () => deck.animate([{opacity:1},{opacity:0}],
            {duration:180 * speed, fill:'forwards'}));
        // Timer also completes the deal if a browser cancels a flight on resize.
        later(start + interval * 15 + flight + 150, () => {
            this.clearActiveDealAnimation();
            onComplete();
        });
    }

    renderPlayedCard(card, pIndex, delaySec = 0) {
        const table = document.getElementById('center-table');
        if (!table) return;
        const div = document.createElement('div');
        let visualPos = getVisualPosition(pIndex);
        let partnerClass = (pIndex === (mySeat + 2) % 4 && mySeat !== 99) ? 'partner-card' : '';
        let isRed = (card.suit === '♥' || card.suit === '♦' || card.suit === 'hearts' || card.suit === 'diamonds');
        
        const seatKeys = ['S', 'E', 'N', 'W'];
        div.className = `card trick-card pos-${visualPos} ${partnerClass} ${isRed ? 'red' : 'black'}`;
        div.setAttribute('data-seat', seatKeys[visualPos]);
        let baseZ = visualPos === 2 ? 10 : (visualPos === 1 ? 20 : (visualPos === 0 ? 30 : 15));
        div.style.zIndex = baseZ;
        div.style.opacity = '1';
        div.style.visibility = 'visible';
        div.innerHTML = cardFace(card);
        table.appendChild(div);

        // Percent offsets stay correct if the phone rotates mid-trick.
        const [x, y, tilt] = [[0,43,2],[68,0,5],[0,-43,-2],[-68,0,-5]][visualPos];
        div.style.transform = `translate(${x - 50}%, ${y - 50}%) rotate(${tilt}deg)`;
        if (!reduceMotion() && div.animate) {
            const source = document.getElementById(['player-bottom','player-right','player-top','player-left'][visualPos]);
            const from = source.getBoundingClientRect();
            const to = div.getBoundingClientRect();
            const origin = pIndex === mySeat ? this.playOrigin : null;
            const useCard = origin && performance.now() - origin.time < 2000 &&
                origin.card?.rank === card.rank && origin.card?.suit === card.suit;
            const dx = (useCard ? origin.x : from.left + from.width / 2) - to.left - to.width / 2;
            const dy = (useCard ? origin.y : from.top + from.height / 2) - to.top - to.height / 2;
            const pace = window.GAME_SPEED_MULTIPLIER || 1;
            div.animate([
                {translate:`${dx}px ${dy}px`, rotate:`${dx > 0 ? 9 : -9}deg`, scale:useCard ? '1' : '.6', opacity:.6},
                {translate:`${dx * .35}px ${dy * .35 - 15}px`, rotate:'1deg', scale:'1.08', opacity:1, offset:.55},
                {translate:'0 0', rotate:'0deg', scale:'1', opacity:1}
            ], {duration:340 * pace, delay:delaySec * 1000 * pace, easing:'cubic-bezier(.19,.65,.3,1)', fill:'backwards'});
        }
        playSound('play');
        this.updateTrickHUD();
        if (document.getElementById('tracker-drawer')?.classList.contains('open')) {
            this.updateTrackerUI();
        }
    }

    syncTable() {
        if (this.animatingTrick) return;
        const table = document.getElementById('center-table'); 
        if (!table) return;
        const trickCards = this.engine.trickCards || [];
        if (trickCards.length === 0) {
            table.innerHTML = '';
            return;
        }

        // Compute desired card keys including current visualPos (so orientation toggles update positions!)
        const desiredKeys = trickCards.map(play => {
            if (!play || !play.card) return '';
            const vp = getVisualPosition(play.player);
            return `${play.player}_${play.card.rank}_${play.card.suit}_vp${vp}`;
        });
        const existingEls = Array.from(table.children);
        const existingKeys = existingEls.map(el => el.dataset.trickKey || '');

        // Check if existing prefix matches desired prefix cleanly
        let prefixMatches = existingKeys.length <= desiredKeys.length;
        if (prefixMatches) {
            for (let i = 0; i < existingKeys.length; i++) {
                if (existingKeys[i] !== desiredKeys[i]) {
                    prefixMatches = false;
                    break;
                }
            }
        }

        if (!prefixMatches) {
            // Orientation changed or previous trick remnants remain: rebuild cleanly
            if (window.gsap) gsap.killTweensOf(existingEls);
            table.innerHTML = '';
        }

        let staggerCount = 0;
        while (table.children.length < trickCards.length) {
            let indexToRender = table.children.length;
            let play = trickCards[indexToRender];
            if (play && play.card) {
                const vp = getVisualPosition(play.player);
                this.renderPlayedCard(play.card, play.player, staggerCount * 0.085);
                const lastChild = table.lastElementChild;
                if (lastChild) {
                    lastChild.dataset.trickKey = `${play.player}_${play.card.rank}_${play.card.suit}_vp${vp}`;
                }
                staggerCount++;
            } else {
                break;
            }
        }
    }

    playRoyalPairAnimation(pIndex, onComplete) {
        triggerHaptic('pair');
        this.clearActivePairAnimation();
        const pairToken = this._pairAnimSeq;
        const splash = document.getElementById('royal-pair-splash');
        if (!splash) {
            if (typeof onComplete === 'function') onComplete();
            return;
        }

        let speedMult = window.GAME_SPEED_MULTIPLIER || 1.0;
        let rawName = (pIndex === mySeat && mySeat !== 99) 
            ? (currentLang === 'hi' ? 'आपने' : 'You')
            : (this.playerNames[pIndex] || COMPASS_FULL[pIndex] || `Player ${pIndex}`);
        let pName = this._escapeHtml(rawName);

        let team = (pIndex === 0 || pIndex === 2) ? 1 : 2;
        let biddingTeam = (this.engine.highestBidder === 0 || this.engine.highestBidder === 2) ? 1 : 2;
        let isBiddingTeam = (team === biddingTeam);

        let suit = this.engine.trumpSuit || '♥';
        let isRed = (suit === '♥' || suit === '♦');
        let suitColor = isRed ? '#bd2139' : '#162942';

        let oldBid = this.engine.currentBid;
        // Rule: Contract cannot drop below 16
        let newBid = isBiddingTeam ? Math.max(16, oldBid - 4) : Math.min(28, oldBid + 4);
        let diff = Math.abs(newBid - oldBid);

        const hi = currentLang === 'hi';
        const changed = diff ? `${oldBid} → ${newBid}` : String(oldBid);
        splash.innerHTML = `
            <small>${hi ? 'राजा और रानी' : 'Royal pair'}</small>
            <strong>${pName}</strong>
            <div class="pair-cards">
                <div style="color:${suitColor}">K${suit}</div>
                <div style="color:${suitColor}">Q${suit}</div>
            </div>
            <div>${hi ? 'लक्ष्य' : 'Target'} · ${changed}</div>`;
        splash.style.display = 'flex';
        playSound('pair');
        this._pairTimer = setTimeout(() => {
            if (pairToken !== this._pairAnimSeq) return;
            this._pairTimer = null;
            splash.style.display = 'none';
            onComplete?.();
        }, reduceMotion() ? 900 : Math.max(1000, 1600 * speedMult));
    }

    playTrumpRevealAnimation(suit) {
        this.clearActiveRevealAnimation();
        const blast = document.getElementById('dramatic-reveal');
        if (!blast) return this.gameLoop();
        this.animatingReveal = true;
        hideYourTurnBanner();
        const token = this._revealAnimSeq;
        const hi = currentLang === 'hi';
        const caller = this.engine.justRevealedBy >= 0 ? this.engine.justRevealedBy : this.engine.justRevealedByPlayer;
        const seat = caller === mySeat ? (hi ? 'आप' : 'You') : this.playerNames[caller];
        const label = I18N[currentLang].suits[suit].replace(suit, '').trim();
        const duration = reduceMotion() ? 700 : Math.max(950, 1450 * (window.GAME_SPEED_MULTIPLIER || 1));
        blast.innerHTML = `<small>${hi ? 'तुरुप खुला' : 'Trump revealed'}</small>
            <div class="seal"><div class="card card-back"></div><div class="card ${'♥♦'.includes(suit) ? 'red' : 'black'}">${suit}</div></div>
            <strong>${label}</strong><span></span>`;
        blast.querySelector('span').textContent = seat ? (hi ? `${seat} ने तुरुप खोला` : `Called by ${seat}`) : '';
        blast.style.setProperty('--duration', duration + 'ms');
        blast.style.display = 'flex';
        this._revealFailsafeTimer = setTimeout(() => {
            if (token !== this._revealAnimSeq) return;
            this.clearActiveRevealAnimation();
            this.applyPendingMasterState();
            this.gameLoop();
        }, duration);
        triggerHaptic('reveal');
        playSound('reveal');
    }

    animateTrickWinnerAndResolve(winnerIndex) {
        this.clearActiveTrickAnimation();
        this.animatingTrick = true;
        const token = this._trickAnimSeq;
        const table = document.getElementById('center-table');
        const cards = [...table.querySelectorAll('.trick-card')];
        const pos = getVisualPosition(winnerIndex);
        const winning = table.querySelector('.pos-' + pos);
        const seat = document.getElementById(['player-bottom','player-right','player-top','player-left'][pos]);
        const speed = window.GAME_SPEED_MULTIPLIER || 1;
        const motion = !reduceMotion() && table.animate && !document.hidden;
        const finish = () => {
            if (token !== this._trickAnimSeq) return;
            this.clearActiveTrickAnimation();
            table.replaceChildren();
            this.clearTrickWinnerHalo();
            this.animatingTrick = false;
            if (isHost) {
                if (this.engine.trickCards.length === 4) this.engine.resolveTrick();
                this.gameLoop();
            } else {
                // A slower host may still be sweeping. Never score a trick twice
                // by replaying its last heartbeat while waiting for the next turn.
                this.applyPendingMasterState();
                if (this.engine.phase !== 'TRICK_OVER') this.gameLoop();
                else sendNetMessage({type:'REQUEST_STATE'});
            }
        };
        if (winning) {
            winning.style.zIndex = '80';
            winning.classList.add('trick-won');
        }
        const pill = document.getElementById('trick-winner-pill');
        if (pill) pill.textContent = this.playerNames[winnerIndex] + '  +' + this.engine._countPointsInTrick();
        this.trickBeat2Timer = setTimeout(() => {
            if (token !== this._trickAnimSeq) return;
            if (!motion || !cards.length) return finish();
            playSound('rustle');
            const center = table.getBoundingClientRect();
            const dest = seat.getBoundingClientRect();
            const dx = dest.left + dest.width / 2 - center.left - center.width / 2;
            const dy = dest.top + dest.height / 2 - center.top - center.height / 2;
            // A timer also resolves if the document stops advancing animation frames.
            this._trickAnimationWatchdog = setTimeout(finish, 950 * speed);
            this.sweepAnimations = cards.map((card, i) => card.animate([
                {transform:card.style.transform, opacity:1},
                {transform:`translate(-50%,-50%) rotate(${(i-1.5)*4}deg)`, offset:.38, opacity:1, easing:'ease-in'},
                {transform:`translate(-50%,-50%) translate(${dx}px,${dy}px) scale(.25) rotate(18deg)`, opacity:0}
            ], {duration:540 * speed, delay:26 * i * speed, easing:'ease-in-out', fill:'forwards'}));
            Promise.allSettled(this.sweepAnimations.map(a => a.finished)).then(finish);
        }, (motion ? 540 : 380) * speed);
    }

    executeTrickWinnerSequence(winnerIndex) {
        this.animateTrickWinnerAndResolve(winnerIndex);
    }

    broadcastGameState() {
        if(gameMode === 'multi' && isHost) {
            for (let connId in clientConns) {
                let conn = clientConns[connId];
                if (!conn) continue;
                let s = conn.seat;
                if (s !== undefined && s !== null) {
                    try {
                        conn.send(JSON.stringify({
                            type: 'STATE_UPDATE',
                            target: s,
                            state: game.exportStateForClient(s)
                        }));
                    } catch(e) {}
                }
            }
        }
    }

    manageTurnCountdown(turnPlayer, isHumanTurn) {
        if (!isHumanTurn || this.engine.phase === 'ROUND_OVER' || this.engine.phase === 'TRICK_OVER' || this.engine.phase === 'LOBBY' || this.animatingTrick) {
            this.stopTurnTimer();
            return;
        }

        if (!autoPlaySeats[turnPlayer] && this.turnTimerSeat === turnPlayer && this.turnCountdownTimer &&
            this.timerPhase === this.engine.phase && (isHost || this.timerDeadline === this.engine.turnDeadline)) {
            return; // Timer already active for this turn
        }

        // If seat has been taken over by AI Auto-Sub (due to 2 consecutive timeouts), play after short realistic delay
        if (autoPlaySeats[turnPlayer]) {
            if (this._afkAutoTimer && this._afkAutoSeat === turnPlayer) return;
            this.stopTurnTimer();
            if (isHost || gameMode === 'ai') {
                this._afkAutoSeat = turnPlayer;
                this._afkAutoTimer = setTimeout(() => {
                    this._afkAutoTimer = null;
                    this._afkAutoSeat = -1;
                    if (this.engine.currentTurn === turnPlayer && autoPlaySeats[turnPlayer] && !this.animatingTrick) {
                        this.executeAFKTimeoutMove(turnPlayer);
                    }
                }, 800);
            }
            return;
        }

        // If it's my turn, trigger crisp turn haptics
        if (turnPlayer === mySeat && mySeat !== 99) {
            triggerHaptic('turn');
        }

        let durationMs = (this.engine.turnDurationMs && !isHost)
            ? this.engine.turnDurationMs
            : getTurnDurationMs(this.engine, turnPlayer);

        this.startTurnTimer(turnPlayer, durationMs);
    }

    startTurnTimer(seat, durationMs) {
        this.stopTurnTimer();
        this.turnTimerSeat = seat;
        this.timerPhase = this.engine.phase;
        const deadline = (this.engine.turnDeadline && !isHost)
            ? this.engine.turnDeadline
            : Date.now() + durationMs;
        if (isHost || gameMode === 'ai') {
            this.engine.turnDeadline = deadline;
            this.engine.turnDurationMs = durationMs;
        }

        this.timerDeadline = deadline;
        let lastWholeSec = Math.ceil(durationMs / 1000);
        const circumference = 100; // 2 * Math.PI * 15.9155

        this.turnCountdownTimer = setInterval(() => {
            const remainingMs = Math.max(0, deadline - Date.now());
            const secLeft = Math.ceil(remainingMs / 1000);
            const safeDuration = Math.max(1, Number(durationMs) || 1000);
            const ratio = Math.max(0, Math.min(1, remainingMs / safeDuration));

            // Update SVG ring & state classes (normal -> warning <= 10s -> critical <= 5s)
            this.updateTurnRingUI(seat, secLeft, ratio, circumference);

            if (secLeft !== lastWholeSec) {
                lastWholeSec = secLeft;
                if (seat === mySeat && secLeft > 0 && secLeft <= 5) {
                    this.playTimerTickSound(secLeft === 1);
                    try {
                        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                            navigator.vibrate(25);
                        }
                    } catch (e) {}
                }
            }

            if (remainingMs <= 0) {
                this.stopTurnTimer();
                if (isHost || gameMode === 'ai') {
                    this.handleTurnTimeout(seat);
                }
            }
        }, 200);
    }

    updateTurnRingUI(seat, secLeft, ratio, circumference) {
        const isMe = (seat === mySeat && mySeat !== 99);
        const dialog = this.engine.phase === 'BIDDING' ? 'bid-modal' : this.engine.phase === 'SET_TRUMP' ? 'trump-modal' : null;
        const actionRow = isMe ? document.getElementById(dialog || 'bottom-action-row') : null;

        let container = actionRow;
        if (!container) {
            let visualPos = getVisualPosition(seat);
            const posNames = ['bottom', 'right', 'top', 'left'];
            const pBox = document.getElementById(`player-${posNames[visualPos]}`);
            if (!pBox) return;
            container = pBox.querySelector('.player-badge') || pBox;
        }

        const personalTimer = document.querySelector('.turn-ring-container.docked-inline');
        if (personalTimer && !isMe) personalTimer.style.display = 'none';
        if (personalTimer && isMe && personalTimer.parentElement !== container) container.prepend(personalTimer);

        let ring = container.querySelector('.turn-ring-container');
        if (!ring) {
            ring = document.createElement('div');
            ring.className = isMe ? 'turn-ring-container docked-inline' : 'turn-ring-container';
            ring.innerHTML = `
                <svg class="turn-ring-svg" viewBox="0 0 36 36">
                    <path class="turn-ring-circle-bg"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                    />
                    <path class="turn-ring-circle-progress"
                        stroke-dasharray="100, 100"
                        stroke-dashoffset="0"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                    />
                </svg>
                <div class="turn-ring-label">${secLeft}</div>
            `;
            if (isMe) {
                container.prepend(ring);
            } else {
                container.appendChild(ring);
            }
        } else if (isMe) {
            ring.classList.add('docked-inline');
        }
        const progressPath = ring.querySelector('.turn-ring-circle-progress');
        const label = ring.querySelector('.turn-ring-label');
        const dashOffsetStr = String(Math.round((1 - ratio) * 1000) / 10);
        if (progressPath && progressPath.dataset.lastOffset !== dashOffsetStr) {
            progressPath.setAttribute('stroke-dashoffset', dashOffsetStr);
            progressPath.dataset.lastOffset = dashOffsetStr;
        }
        const secStr = String(secLeft);
        if (label && label.dataset.lastSec !== secStr) {
            label.innerText = secStr;
            label.dataset.lastSec = secStr;
        }

        if (ring.style.display !== 'flex') ring.style.display = 'flex';
        const wantState = (secLeft <= 5) ? 'critical' : ((secLeft <= 10) ? 'warning' : 'normal');
        if (ring.dataset.urgencyState !== wantState) {
            ring.dataset.urgencyState = wantState;
            ring.classList.toggle('critical', wantState === 'critical');
            ring.classList.toggle('warning', wantState === 'warning');
        }
    }

    playTimerTickSound(isFinal) {
        if (typeof playSound === 'function') {
            playSound(isFinal ? 'tick_urgent' : 'tick');
        }
    }

    stopTurnTimer() {
        if (this.turnCountdownTimer) {
            clearInterval(this.turnCountdownTimer);
            this.turnCountdownTimer = null;
        }
        if (this._afkAutoTimer) {
            clearTimeout(this._afkAutoTimer);
            this._afkAutoTimer = null;
            this._afkAutoSeat = -1;
        }
        this.turnTimerSeat = -1;
        document.querySelectorAll('.turn-ring-container').forEach(r => r.style.display = 'none');
    }

    stopTurnCountdown() {
        this.stopTurnTimer();
    }

    handleTurnTimeout(player) {
        if (!isHost && gameMode !== 'ai') return;
        consecutiveTimeouts[player] = (consecutiveTimeouts[player] || 0) + 1;
        let pName = playerCustomNames[player] || COMPASS_FULL[player];

        if (consecutiveTimeouts[player] >= 2) {
            // 2nd Consecutive Timeout: Enable full AI Auto-Sub & show persistent resume banner
            autoPlaySeats[player] = true;
            this.renderLog(`🤖 ${pName} missed 2 consecutive turns. AI Auto-Sub taking over.`);
            if (typeof showGameToast === 'function') {
                showGameToast(`🤖 ${pName} is AFK — AI Auto-Sub active`, 3500);
            }
            if (gameMode === 'multi') {
                broadcastNetMessage({ type: 'SEAT_TAKEOVER', seat: player, autoPlay: true });
            }
        } else {
            // 1st Timeout: Execute single fallback move, keeping manual control for next turn
            this.renderLog(`⏱️ Auto-played turn for ${pName} (Turn timed out: 1/2)`);
            if (typeof showGameToast === 'function') {
                showGameToast("⏱️ Time expired — auto-played 1 card", 3000);
            }
        }

        this.executeAFKTimeoutMove(player);
    }

    executeAFKTimeoutMove(player) {
        if (this.engine.phase === 'BIDDING') {
            this.engine.submitBid(player, 'Pass');
            this.gameLoop();
        } else if (this.engine.phase === 'SET_TRUMP') {
            let suit = this.engine.getAITrump();
            this.engine.setTrump(suit);
            this.gameLoop();
        } else if (this.engine.phase === 'PLAYING') {
            const aiMove = this.engine.getAIPlay();
            this.engine.playBotDecision(player, aiMove);
            this.gameLoop();
        }
    }

    resumeManualControl() {
        if (mySeat !== 99 && mySeat >= 0 && mySeat < 4) {
            autoPlaySeats[mySeat] = false;
            consecutiveTimeouts[mySeat] = 0;
            const banner = document.getElementById('afk-resume-banner');
            if (banner) banner.style.display = 'none';
            if (isHost) {
                this.renderLog(`👋 You resumed manual control!`);
                sendNetMessage({ type: 'SEAT_TAKEOVER', seat: mySeat, autoPlay: false });
            } else {
                sendNetMessage({ type: 'CLAIM_SEAT', player: mySeat });
                sendNetMessage({ type: 'SEAT_TAKEOVER', seat: mySeat, autoPlay: false });
            }
            triggerHaptic('turn');
            this.gameLoop();
        }
    }

    gameLoop() {
        uiLocked = false;
        if (this.engine.phase !== 'SET_TRUMP') document.getElementById('trump-modal').style.display = 'none';
        if (this.engine.phase !== 'BIDDING') document.getElementById('bid-modal').style.display = 'none';

        // Check if current human user is in auto-play
        if (mySeat !== 99 && autoPlaySeats[mySeat]) {
            const banner = document.getElementById('afk-resume-banner');
            if (banner) banner.style.display = 'flex';
        } else {
            const banner = document.getElementById('afk-resume-banner');
            if (banner) banner.style.display = 'none';
        }
        
        // Animations in progress: lock gameLoop completely
        if (this.animatingTrick || this.animatingReveal || this.dealingAnimationActive) return;

        if (!this.engine.trumpRevealed) {
            this.uiTrumpRevealed = false;
        }

        if (this.engine.trumpRevealed && !this.uiTrumpRevealed && this.engine.trumpSuit) {
            this.uiTrumpRevealed = true; 
            this.renderStaticBoard(); 
            this.syncTable(); 
            this.playTrumpRevealAnimation(this.engine.trumpSuit);
            return; 
        }

        // Ensure isDealingState is active BEFORE renderStaticBoard() if we are about to animate a new deal phase,
        // so incoming cards are never flashed visibly in hand before the deal animation begins.
        if (this.engine.phase === 'DEALING_1' || this.engine.phase === 'DEALING_2') {
            let preDealKey = `${this.engine.roundId || 1}_${this.engine.phase}`;
            if (this.lastAnimatedDealKey !== preDealKey && !this.dealingAnimationActive) {
                this.isDealingState = true;
            }
        }

        this.renderStaticBoard();
        this.syncTable();
        
        const interactive = ['BIDDING', 'SET_TRUMP', 'PLAYING'].includes(this.engine.phase);
        if (interactive) this.manageTurnCountdown(this.engine.currentTurn, humanSeats.includes(this.engine.currentTurn));
        else this.stopTurnTimer();
        if (isHost) this.broadcastGameState();

        // 1. TRICK OVER: High-priority immediate handling before any moves
        if (this.engine.phase === 'TRICK_OVER') {
            if (this.animatingTrick) return; // Mutex guard: prevent duplicate concurrent trick sweeps
            let winningPlay = this.engine._getCurrentTrickWinner();
            if (winningPlay && this.engine.trickCards && this.engine.trickCards.length === 4) {
                this.animatingTrick = true;
                let speedMult = window.GAME_SPEED_MULTIPLIER || 1.0;
                const freezeDuration = Math.round((reduceMotion() ? 480 : 820) * speedMult);
                if (this.trickTimer) clearTimeout(this.trickTimer);
                this.trickTimer = setTimeout(() => {
                    this.trickTimer = null;
                    this.animateTrickWinnerAndResolve(winningPlay.player);
                }, freezeDuration);
            } else {
                let totalRemaining = this.engine.players.reduce((sum, p) => sum + (p ? p.length : 0), 0);
                this.engine.phase = (totalRemaining === 0 && ((this.engine.roundTricks || []).length >= 8 || !isHost)) ? 'ROUND_OVER' : 'PLAYING';
                this.gameLoop();
            }
            return;
        }

        // 2. ROUND OVER: Immediate modal display
        if (this.engine.phase === 'ROUND_OVER') {
            let totalRemaining = this.engine.players.reduce((sum, p) => sum + (p ? p.length : 0), 0);
            if (totalRemaining > 0) {
                console.warn(`[gameLoop] Premature ROUND_OVER blocked: ${totalRemaining} cards still in players' hands!`);
                this.engine.phase = 'PLAYING';
                this.renderStaticBoard();
                this.syncTable();
            } else {
                this.showEndModal();
                return;
            }
        }

        // 3. DEALING PHASES
        if (this.engine.phase === 'DEALING_1' || this.engine.phase === 'DEALING_2') {
            let dealKey = `${this.engine.roundId || 1}_${this.engine.phase}`;
            if (this.lastAnimatedDealKey === dealKey) {
                // Already animated this deal phase for this round: skip animation and transition immediately
                if (isHost) {
                    this.engine.finishDealAnimation();
                    if (gameMode === 'multi') this.broadcastGameState();
                } else {
                    if (this.engine.phase === 'DEALING_1') this.engine.phase = 'BIDDING';
                    if (this.engine.phase === 'DEALING_2') this.engine.phase = 'PLAYING';
                    this.applyPendingMasterState();
                }
                this.renderStaticBoard();
                this.gameLoop();
                return;
            }

            if (this.dealingAnimationActive) return;
            this.dealingAnimationActive = true;
            this.isDealingState = true;
            this.lastAnimatedDealKey = dealKey;
            this.renderStaticBoard();

            this.playHumanDealAnimation(() => {
                this.isDealingState = false;
                this.dealingAnimationActive = false;
                for (let i = 0; i < 4; i++) this.engine.sortHand(i);
                if (isHost) {
                    this.engine.finishDealAnimation();
                    if (gameMode === 'multi') this.broadcastGameState();
                } else {
                    if (this.engine.phase === 'DEALING_1') this.engine.phase = 'BIDDING';
                    if (this.engine.phase === 'DEALING_2') this.engine.phase = 'PLAYING';
                    this.applyPendingMasterState();
                }
                this.renderStaticBoard();
                if (window.gsap && !reduceMotion()) {
                    gsap.fromTo('.my-cards-row .card',
                        { opacity: 0.7 },
                        { opacity: 1, stagger: 0.02, duration: 0.22, ease: "power2.out", clearProps: "opacity" }
                    );
                }
                this.gameLoop();
            });
            return; 
        }

        let isAITurn = !humanSeats.includes(this.engine.currentTurn);

        
        // Safety timeout for remote human players during bidding: auto-pass after 32s to prevent match freezes
        if (isHost && gameMode === 'multi' && !isAITurn && this.engine.phase === 'BIDDING') {
            if (this.humanBidTimeout) { clearTimeout(this.humanBidTimeout); this.humanBidTimeout = null; }
            const timedSeat = this.engine.currentTurn;
            const timedRoundId = this.engine.roundId || 1;
            this.humanBidTimeout = setTimeout(() => {
                this.humanBidTimeout = null;
                if ((this.engine.roundId || 1) !== timedRoundId || this.engine.phase !== 'BIDDING' || this.engine.currentTurn !== timedSeat) return;
                if (!humanSeats.includes(timedSeat) || timedSeat === mySeat) return;
                this.renderLog(`⚠️ Turn timeout: Auto-passed for seat ${COMPASS_FULL[timedSeat]}`);
                this.engine.submitBid(timedSeat, 'Pass');
                this.gameLoop();
            }, 32000);
        } else if (this.humanBidTimeout) {
            clearTimeout(this.humanBidTimeout); this.humanBidTimeout = null;
        }

        // 4. AI BOT TURNS (Single-player or Host in multi)
        if (isAITurn && (gameMode === 'ai' || (gameMode === 'multi' && isHost))) {
            let turnPlayer = this.engine.currentTurn;
            const aiRoundId = this.engine.roundId || 1;

            // Prevent re-entrant double worker calls
            if (this.isAIThinking) return;

            if (this.engine.phase === 'BIDDING') {
                this.isAIThinking = true;
                (async () => {
                    try {
                        let val = await this.engine.getAIBidAsync();
                        if ((this.engine.roundId || 1) !== aiRoundId || this.engine.phase !== 'BIDDING' || this.engine.currentTurn !== turnPlayer) {
                            this.isAIThinking = false;
                            return;
                        }
                        let speedMult = window.GAME_SPEED_MULTIPLIER || 1.0;
                        let delay;
                        if (val === 'Pass') {
                            delay = Math.round((850 + (Math.floor(Math.random() * 200) - 100)) * speedMult);
                        } else {
                            let bidNum = parseInt(val) || 16;
                            let baseDelay = 1050 + Math.max(0, (bidNum - 14)) * 200;
                            let jitter = Math.floor(Math.random() * 240) - 120;
                            delay = Math.round(Math.max(950, baseDelay + jitter) * speedMult);
                        }

                        this.aiTimer = setTimeout(() => {
                            this.isAIThinking = false;
                            this.aiTimer = null;
                            if ((this.engine.roundId || 1) !== aiRoundId || this.engine.phase !== 'BIDDING' || this.engine.currentTurn !== turnPlayer) {
                                this.gameLoop();
                                return;
                            }
                            if (gameMode === 'multi') broadcastNetMessage({ type: 'UI_EVENT', bidEvent: { pIndex: turnPlayer, val: val, won: false } });
                            this.engine.submitBid(turnPlayer, val);
                            this.gameLoop();
                        }, delay);
                    } catch (err) {
                        console.warn("AI Bid error, using pass:", err);
                        this.isAIThinking = false;
                        this.aiTimer = null;
                        if ((this.engine.roundId || 1) === aiRoundId && this.engine.phase === 'BIDDING' && this.engine.currentTurn === turnPlayer) {
                            this.engine.submitBid(turnPlayer, 'Pass');
                        }
                        this.gameLoop();
                    }
                })();
            } 
            else if (this.engine.phase === 'SET_TRUMP') {
                this.isAIThinking = true;
                (async () => {
                    try {
                        let suit = await this.engine.getAITrumpAsync();
                        if ((this.engine.roundId || 1) !== aiRoundId || this.engine.phase !== 'SET_TRUMP' || this.engine.currentTurn !== turnPlayer) {
                            this.isAIThinking = false;
                            return;
                        }
                        let beh = this.engine.lastBotBehavior;
                        let delay = (beh && beh.preThinkDelayMs) ? beh.preThinkDelayMs : (1400 + Math.floor(Math.random() * 400));
                        delay = Math.round(delay * (window.GAME_SPEED_MULTIPLIER || 1.0));

                        this.aiTimer = setTimeout(() => {
                            this.isAIThinking = false;
                            this.aiTimer = null;
                            if ((this.engine.roundId || 1) !== aiRoundId || this.engine.phase !== 'SET_TRUMP' || this.engine.currentTurn !== turnPlayer) {
                                this.gameLoop();
                                return;
                            }
                            this.engine.setTrump(suit);
                            this.gameLoop();
                        }, delay);
                    } catch (err) {
                        console.warn("AI Trump error, picking fallback:", err);
                        this.isAIThinking = false;
                        this.aiTimer = null;
                        if ((this.engine.roundId || 1) === aiRoundId && this.engine.phase === 'SET_TRUMP' && this.engine.currentTurn === turnPlayer) {
                            let suit = this.engine.getAITrump();
                            this.engine.setTrump(suit);
                        }
                        this.gameLoop();
                    }
                })();
            }
            else if (this.engine.phase === 'PLAYING') {
                this.isAIThinking = true;

                if (this.engine.canDeclarePair(turnPlayer)) {
                    this.isAIThinking = false;
                    if (gameMode === 'multi' && isHost) {
                        broadcastNetMessage({ type: 'UI_EVENT', pairEvent: { player: turnPlayer } });
                    }
                    this.playRoyalPairAnimation(turnPlayer, () => {
                        if ((this.engine.roundId || 1) !== aiRoundId || this.engine.phase !== 'PLAYING' || this.engine.currentTurn !== turnPlayer) return;
                        this.engine.declarePair(turnPlayer);
                        if (gameMode === 'multi' && isHost) this.broadcastGameState();
                        this.syncTable();
                        this.renderStaticBoard();
                        this.gameLoop();
                    });
                    return;
                }

                // AI Watchdog Timer: Guarantees the bot will NEVER freeze the table
                clearTimeout(this._aiWatchdogTimer);
                this._aiWatchdogTimer = setTimeout(() => {
                    if (this.isAIThinking && (this.engine.roundId || 1) === aiRoundId && this.engine.phase === 'PLAYING' && this.engine.currentTurn === turnPlayer && !humanSeats.includes(turnPlayer) && turnPlayer !== mySeat) {
                        console.warn(`Watchdog: Bot ${turnPlayer} took too long, forcing move!`);
                        if (this._botTellTimer) { clearTimeout(this._botTellTimer); this._botTellTimer = null; }
                        this.resetBotPrePlayTell();
                        this.isAIThinking = false;
                        clearTimeout(this.aiTimer);
                        this.aiTimer = null;
                        let valids = this.engine.getValidPlayIndices(turnPlayer);
                        let moveIdx = (valids && valids.length > 0) ? valids[0] : 0;
                        this.engine.playCard(turnPlayer, moveIdx);
                        this.gameLoop();
                    }
                }, Math.round(7000 * (window.GAME_SPEED_MULTIPLIER || 1.0)));

                (async () => {
                    try {
                        let legalIndices = this.engine.getValidPlayIndices(turnPlayer);
                        let thinkTimeMs = getBotThinkTimeMs(this.engine, turnPlayer, legalIndices);
                        let speedMult = window.GAME_SPEED_MULTIPLIER || 1.0;

                        // Stage 1: Tell animation
                        let stage1Delay = Math.max(120, Math.round(thinkTimeMs * 0.48));
                        let saboteurSeat = (mySeat === 99) ? 3 : (mySeat + 3) % 4;
                        let isSaboteurBluff = (turnPlayer === saboteurSeat && thinkTimeMs >= 1300 * speedMult);

                        if (this._botTellTimer) clearTimeout(this._botTellTimer);
                        this._botTellTimer = setTimeout(() => {
                            this._botTellTimer = null;
                            if (this.isAIThinking && (this.engine.roundId || 1) === aiRoundId && this.engine.phase === 'PLAYING' && this.engine.currentTurn === turnPlayer) {
                                this.animateBotPrePlayTell(turnPlayer, isSaboteurBluff);
                            }
                        }, stage1Delay);

                        // Concurrent calculation
                        let startTime = Date.now();
                        let aiDecision = null;
                        try {
                            aiDecision = await this.engine.getAIPlayAsync();
                        } catch (aiErr) {
                            console.warn("AI calculation error, using local fallback:", aiErr);
                            aiDecision = this.engine.getAIPlay();
                        }

                        if ((this.engine.roundId || 1) !== aiRoundId || this.engine.phase !== 'PLAYING' || this.engine.currentTurn !== turnPlayer) {
                            if (this._botTellTimer) { clearTimeout(this._botTellTimer); this._botTellTimer = null; }
                            clearTimeout(this._aiWatchdogTimer);
                            this._aiWatchdogTimer = null;
                            this.resetBotPrePlayTell();
                            this.isAIThinking = false;
                            return;
                        }

                        if (!aiDecision) aiDecision = this.engine.getAIPlay();

                        // Match organic human delay with elapsed calculation
                        let elapsed = Date.now() - startTime;
                        let remainingWait = Math.max(60, thinkTimeMs - elapsed);

                        // Stage 2: Execute card play
                        this.aiTimer = setTimeout(() => {
                            if (this._botTellTimer) { clearTimeout(this._botTellTimer); this._botTellTimer = null; }
                            clearTimeout(this._aiWatchdogTimer);
                            this._aiWatchdogTimer = null;
                            this.resetBotPrePlayTell();
                            this.isAIThinking = false;
                            this.aiTimer = null;

                            if ((this.engine.roundId || 1) !== aiRoundId || this.engine.currentTurn !== turnPlayer || this.engine.phase !== 'PLAYING') {
                                this.gameLoop();
                                return;
                            }

                            this.engine.playBotDecision(turnPlayer, aiDecision);
                            this.gameLoop();
                        }, remainingWait);
                    } catch (fatalAiErr) {
                        console.error("Fatal bot turn error:", fatalAiErr);
                        if (this._botTellTimer) { clearTimeout(this._botTellTimer); this._botTellTimer = null; }
                        clearTimeout(this._aiWatchdogTimer);
                        this._aiWatchdogTimer = null;
                        this.resetBotPrePlayTell();
                        this.isAIThinking = false;
                        this.aiTimer = null;
                        if ((this.engine.roundId || 1) === aiRoundId && this.engine.phase === 'PLAYING' && this.engine.currentTurn === turnPlayer) {
                            let valids = this.engine.getValidPlayIndices(turnPlayer);
                            let moveIdx = (valids && valids.length > 0) ? valids[0] : 0;
                            this.engine.playCard(turnPlayer, moveIdx);
                        }
                        this.gameLoop();
                    }
                })();
            }
        }

        // 5. HUMAN PLAYER CONTROLS (Modals & Buttons)
        const bidModalEl = document.getElementById('bid-modal');
        const trumpModalEl = document.getElementById('trump-modal');
        const revealBtnEl = document.getElementById('reveal-btn');
        const pairBtnEl = document.getElementById('pair-btn');
        if (this.engine.currentTurn === mySeat && mySeat !== 99) {
            if (this.engine.phase === 'BIDDING') this.showBidModal();
            else if (this.engine.phase === 'SET_TRUMP') this.showTrumpModal();
            else {
                if (bidModalEl) bidModalEl.style.display = 'none';
                if (trumpModalEl) trumpModalEl.style.display = 'none';
            }

            if (this.engine.phase === 'PLAYING') {
                if (revealBtnEl) {
                    revealBtnEl.style.display = this.engine.canRevealTrump(mySeat) ? 'block' : 'none';
                }
                if (pairBtnEl) {
                    pairBtnEl.style.display = this.engine.canDeclarePair(mySeat) ? 'block' : 'none';
                }
            } else {
                if (revealBtnEl) revealBtnEl.style.display = 'none';
                if (pairBtnEl) pairBtnEl.style.display = 'none';
            }
        } else {
            if (bidModalEl) bidModalEl.style.display = 'none';
            if (trumpModalEl) trumpModalEl.style.display = 'none';
            if (revealBtnEl) revealBtnEl.style.display = 'none';
            if (pairBtnEl) pairBtnEl.style.display = 'none';
        }

        // Check 0-point hand reshuffle availability for human player
        let myHand = this.engine.players[mySeat] || [];
        let myHandPts = myHand.reduce((s, c) => s + ((c && typeof c.value === 'number') ? c.value : 0), 0);
        let canReshuffle = (mySeat !== 99 && myHand.length === 4 && myHandPts === 0 && this.engine.phase === 'BIDDING');
        const reshuffleBtn = document.getElementById('reshuffle-btn');
        if (reshuffleBtn) {
            let t = I18N[currentLang] || I18N.en;
            reshuffleBtn.innerText = t.reshuffleZeroPts || '🔄 0 Pts Reshuffle';
            reshuffleBtn.style.display = canReshuffle && this.engine.currentTurn !== mySeat ? 'block' : 'none';
        }
    }

    onReshuffleClick() {
        if (uiLocked || mySeat === 99) return;
        let hand = this.engine.players[mySeat] || [];
        let handPts = hand.reduce((s, c) => s + ((c && typeof c.value === 'number') ? c.value : 0), 0);
        if (hand.length !== 4 || handPts > 0 || this.engine.phase !== 'BIDDING') return;

        uiLocked = true;
        if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
        if (this._aiWatchdogTimer) { clearTimeout(this._aiWatchdogTimer); this._aiWatchdogTimer = null; }
        this.isAIThinking = false;
        const bidModal = document.getElementById('bid-modal');
        if (bidModal) bidModal.style.display = 'none';
        const reshuffleBtn = document.getElementById('reshuffle-btn');
        if (reshuffleBtn) reshuffleBtn.style.display = 'none';

        let t = I18N[currentLang] || I18N.en;
        let name = this.playerNames[mySeat] || (COMPASS_FULL[mySeat] || 'You');
        let msg = (t.reshufflePrompt || '⚠️ 0 Points in hand! Reshuffle requested by {name}.').replace('{name}', name);
        this.renderLog(msg);
        this.showSpeechBubble(mySeat, currentLang === 'hi' ? '🔄 0 अंक! री-शफल' : '🔄 0 Points! Redeal');

        if (gameMode === 'multi') {
            sendNetMessage({ type: 'RESHUFFLE_REQUEST', player: mySeat });
        } else {
            const reshuffleRoundId = this.engine.roundId || 1;
            setTimeout(() => {
                if ((this.engine.roundId || 1) !== reshuffleRoundId || this.engine.phase !== 'BIDDING') {
                    uiLocked = false;
                    return;
                }
                this.engine.reshuffleRound(mySeat);
                this.gameLoop();
            }, 800);
        }
    }

    onBidSubmit(val) {
        if (mySeat === 99 || this.engine.phase !== 'BIDDING' || this.engine.currentTurn !== mySeat) return;
        if (typeof mySeat !== 'undefined' && mySeat >= 0 && mySeat < 4) consecutiveTimeouts[mySeat] = 0;
        uiLocked = true;
        clearTimeout(window._uiLockSafetyTimer);
        window._uiLockSafetyTimer = setTimeout(() => { uiLocked = false; }, 2000);
        const bidModal = document.getElementById('bid-modal');
        if (bidModal) bidModal.style.display = 'none';
        if(gameMode === 'multi') sendNetMessage({type:'SUBMIT_BID', player: mySeat, val: val});
        else { this.engine.submitBid(mySeat, val); this.gameLoop(); }
    }

    showBidModal() {
        triggerHaptic('turn');
        const bidModal = document.getElementById('bid-modal');
        if (this.engine.hasPassed && this.engine.hasPassed[mySeat]) {
            if (bidModal) bidModal.style.display = 'none';
            return;
        }
        let hand = this.engine.players[mySeat] || [];
        let handPts = hand.reduce((s, c) => s + ((c && typeof c.value === 'number') ? c.value : 0), 0);
        let t = I18N[currentLang] || I18N.en;
        const hi = currentLang === 'hi';
        const opening = this.engine.highestBidder < 0;
        document.getElementById('bid-modal-title').textContent = hi ? t.placeBid : 'Place your bid';
        document.getElementById('bid-high-label').textContent = opening
            ? (hi ? 'न्यूनतम बोली' : 'Minimum bid') : (hi ? 'ऊँची बोली' : 'High bid');
        document.getElementById('current-high-bid').textContent = opening ? '16' : this.engine.currentBid;
        document.getElementById('bid-hand-eval').textContent = hi
            ? `हाथ में ${handPts} अंक` : `Your hand · ${handPts} ${handPts === 1 ? 'pt' : 'pts'}`;

        const modalReshuffleBtn = document.getElementById('modal-reshuffle-btn');
        if (modalReshuffleBtn) {
            modalReshuffleBtn.innerText = t.reshuffleZeroPts || '🔄 Reshuffle Deck (0 Pts Hand)';
            modalReshuffleBtn.style.display = (hand.length === 4 && handPts === 0) ? 'block' : 'none';
        }
        document.getElementById('modal-pass-btn').textContent = hi ? t.passTurn : 'Pass';
        this.renderBidGrid(document.getElementById('modal-bid-history-row'));

        const opts = document.getElementById('bid-options');
        if (opts) {
            const min = Math.max(16, this.engine.currentBid + 1);
            const toggle = document.getElementById('bid-range');
            const renderRange = high => {
                toggle.dataset.high = String(high);
                const from = high ? min + 8 : min;
                const through = high ? 28 : Math.min(min + 7, 28);
                opts.replaceChildren();
                for (let bid = from; bid <= through; bid++) {
                    const chip = document.createElement('button');
                    chip.type = 'button';
                    chip.className = 'bid-chip';
                    chip.textContent = bid;
                    chip.onclick = () => this.onBidSubmit(bid);
                    opts.appendChild(chip);
                }
                toggle.hidden = min + 8 > 28;
                toggle.setAttribute('aria-controls', 'bid-options');
                toggle.textContent = high ? `‹ ${min}–${min + 7}` : min + 8 === 28 ? '28 ›' : `${min + 8}–28 ›`;
                toggle.onclick = () => renderRange(!high);
            };
            const turn = [this.engine.roundId, this.engine.currentBid, mySeat].join('-');
            const keepHigh = bidModal.style.display === 'block' && toggle.dataset.turn === turn && toggle.dataset.high === 'true';
            toggle.dataset.turn = turn;
            renderRange(keepHigh);
            bidModal.scrollTop = 0;
        }
        uiLocked = false;
        if (bidModal) bidModal.style.display = 'block';
    }

    showTrumpModal() {
        document.getElementById('bid-modal').style.display = 'none';
        triggerHaptic('turn');
        const container = document.getElementById('trump-suit-options');
        const trumpModal = document.getElementById('trump-modal');
        if (!container || !trumpModal) return;
        container.innerHTML = '';
        let t = I18N[currentLang] || I18N.en;
        const hi = currentLang === 'hi';
        document.getElementById('trump-bid').textContent = hi
            ? `आपने ${this.engine.currentBid} की बोली जीती` : `You won the bid · ${this.engine.currentBid} pts`;
        document.getElementById('trump-modal-title').textContent = hi ? t.selectTrump : 'Choose secret trump';
        document.getElementById('trump-modal-sub').textContent = hi ? t.selectTrumpSub : 'Only you can see the suit until it’s revealed.';
        this.engine.getAvailableSuits(mySeat).forEach(suit => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'suit-picker-btn ' + ('♥♦'.includes(suit) ? 'red' : 'black');
            const name = t.suits[suit].replace(suit, '').trim();
            const ranks = this.engine.players[mySeat].filter(c => c.suit === suit).map(c => c.rank);
            btn.innerHTML = `<b aria-hidden="true">${suit}</b><strong>${name}</strong><small>${ranks.join(' · ')}</small>`;
            btn.onclick = () => { 
                if (typeof mySeat !== 'undefined' && mySeat >= 0 && mySeat < 4) consecutiveTimeouts[mySeat] = 0;
                if(uiLocked) return; uiLocked = true;
                trumpModal.style.display = 'none';
                if(gameMode === 'multi') sendNetMessage({type:'SET_TRUMP', suit: suit});
                else { this.engine.setTrump(suit); this.gameLoop(); }
            }; container.appendChild(btn);
        });
        uiLocked = false;
        trumpModal.style.display = 'block';
        container.querySelector('button')?.focus({preventScroll:true});
    }

    onAskRevealClick() {
        if (mySeat === 99 || this.engine.phase !== 'PLAYING' || !this.engine.canRevealTrump(mySeat)) return;
        const rBtn = document.getElementById('reveal-btn');
        if (rBtn) rBtn.style.display = 'none';
        if(gameMode === 'multi') sendNetMessage({type:'REVEAL_TRUMP', player: mySeat});
        else { this.engine.revealTrump(mySeat); this.gameLoop(); }
    }

    onDeclarePairClick() {
        if (uiLocked || mySeat === 99 || this.engine.phase !== 'PLAYING' || !this.engine.canDeclarePair(mySeat)) return;
        const pBtn = document.getElementById('pair-btn');
        if (pBtn) pBtn.style.display = 'none';
        if (gameMode === 'multi') {
            sendNetMessage({ type: 'DECLARE_PAIR', player: mySeat });
            return;
        }
        const pairRoundId = this.engine.roundId || 1;
        this.playRoyalPairAnimation(mySeat, () => {
            if ((this.engine.roundId || 1) !== pairRoundId || this.engine.phase !== 'PLAYING') return;
            this.engine.declarePair(mySeat);
            this.syncTable();
            this.renderStaticBoard();
            this.gameLoop();
        });
    }

    startNewRound() {
        this.clearActiveDealAnimation();
        this.clearActiveTrickAnimation();
        this.clearActiveRevealAnimation();
        this.clearActivePairAnimation();
        this.stopTurnTimer();
        this.resetBotPrePlayTell();
        if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
        if (this._aiWatchdogTimer) { clearTimeout(this._aiWatchdogTimer); this._aiWatchdogTimer = null; }
        if (this._botTellTimer) { clearTimeout(this._botTellTimer); this._botTellTimer = null; }
        if (this.humanBidTimeout) { clearTimeout(this.humanBidTimeout); this.humanBidTimeout = null; }
        if (this._peekTimer) { clearTimeout(this._peekTimer); this._peekTimer = null; }
        this.isAIThinking = false;
        this.animatingTrick = false;
        this.animatingReveal = false;
        this.isCardDragging = false;
        this.lastAnimatedDealKey = null;
        this._lastEndedRoundId = null;
        uiLocked = false;
        if (typeof hideYourTurnBanner === 'function') hideYourTurnBanner();
        const table = document.getElementById('center-table'); if (table) table.innerHTML = '';
        ['end-modal', 'bid-modal', 'trump-modal'].forEach(id => {
            const m = document.getElementById(id);
            if (m) m.style.display = 'none';
        });
        const logDrawer = document.getElementById('log-drawer'); if (logDrawer) logDrawer.innerHTML = '';
        const dock = document.getElementById('recent-trick-dock'); if (dock) dock.style.display = 'none';
        this.uiTrumpRevealed = false;
        this.clearTrickWinnerHalo();
        const vault = document.getElementById('secret-trump-vault'); if (vault) vault.style.display = 'none';
        const watermark = document.getElementById('lead-suit-watermark'); if (watermark) { watermark.className = ''; watermark.innerHTML = ''; }
        if(isHost) {
            if(gameMode === 'multi') broadcastNetMessage({type:'NEW_ROUND_RESET'});
            this.engine.startRound();
            this.gameLoop();
        }
    }

    showEndModal() { 
        let totalRemaining = this.engine.players.reduce((sum, p) => sum + (p ? p.length : 0), 0);
        if (totalRemaining > 0) {
            console.warn(`[showEndModal] Aborted: ${totalRemaining} cards still held by players!`);
            this.engine.phase = 'PLAYING';
            this.gameLoop();
            return;
        }
        if (this._lastEndedRoundId === (this.engine.roundId || 1) && document.getElementById('end-modal')?.style.display === 'block') {
            return; // Already showed end modal for this round; prevent infinite animation loops
        }
        const endModalEl = document.getElementById('end-modal');
        if (!endModalEl) return;
        this._lastEndedRoundId = this.engine.roundId || 1;
        document.getElementById('waiting-next').hidden = isHost;
        endModalEl.style.display = 'block'; 
        if (typeof hideYourTurnBanner === 'function') hideYourTurnBanner(); 
        let bidTeam = (this.engine.highestBidder === 0 || this.engine.highestBidder === 2) ? 1 : 2;
        let pts = bidTeam === 1 ? this.engine.t1TrickPts : this.engine.t2TrickPts;
        let t = I18N[currentLang] || I18N.en;
        let isHi = (currentLang === 'hi');
        
        let winningTeamNum = this.engine.roundSuccess ? bidTeam : (bidTeam === 1 ? 2 : 1);
        const userTeam = mySeat === 1 || mySeat === 3 ? 2 : 1;
        const isSpectator = mySeat === 99;
        const isUserWinner = !isSpectator && winningTeamNum === userTeam;
        const ns = isSpectator ? 'N / S' : userTeam === 1 ? t.yourTeam : t.opponents;
        const ew = isSpectator ? 'E / W' : userTeam === 2 ? t.yourTeam : t.opponents;
        const contract = this.engine.currentBid;
        const made = this.engine.roundSuccess;
        const change = (made ? '+' : '−') + this.engine.gamePointsWon;
        const title = document.getElementById('end-title');
        title.textContent = isSpectator ? (isHi ? 'दौर समाप्त' : 'Round complete')
            : isUserWinner ? (isHi ? 'आपकी टीम जीती' : 'Your team won')
            : (isHi ? 'दूसरी टीम जीती' : 'Opponents won');
        document.getElementById('end-icon').textContent = made
            ? (isHi ? 'लक्ष्य पूरा' : 'Contract made') : (isHi ? 'लक्ष्य अधूरा' : 'Contract broken');
        const result = (name, score, team) =>
            `<div class="${winningTeamNum === team ? 'won' : ''}">${name}<strong>${score}</strong></div>`;
        const msg = `<div class="round-scores">
            ${result(ns, this.engine.t1TrickPts, 1)}
            ${result(ew, this.engine.t2TrickPts, 2)}
        </div>
        <div>${bidTeam === 1 ? ns : ew} · ${isHi ? 'लक्ष्य' : 'Target'} ${contract} · ${change} ${isHi ? 'गेम अंक' : 'game pts'}</div>
        <div class="contract-meter" style="--earned:${pts * 100 / 28}%;--goal:${contract * 100 / 28}%"></div>`;

        if (!isHost && !isSpectator && this._recordedRound !== this.engine.roundId) {
            this._recordedRound = this.engine.roundId;
            recordMatchInCareer(isUserWinner, bidTeam === userTeam, made, contract,
                userTeam === 1 ? this.engine.t1TrickPts : this.engine.t2TrickPts, window.currentDifficulty);
        }
        if (isUserWinner) {
            if (typeof triggerVictoryConfetti === 'function') triggerVictoryConfetti();
            else if (typeof window !== 'undefined' && typeof window.triggerVictoryConfetti === 'function') window.triggerVictoryConfetti();
            playSound('win');
        } else {
            playSound('lose');
        }
        
        const endTextEl = document.getElementById('end-text');
        if (endTextEl) endTextEl.innerHTML = msg;
        const nextRoundBtn = document.getElementById('next-round-btn');
        if (nextRoundBtn) {
            nextRoundBtn.innerText = t.dealNextRound;
            nextRoundBtn.style.display = isHost ? 'inline-flex' : 'none';
        }

        // AI Tactical Card: Hidden by default, toggled via dedicated button!
        const coachBox = document.getElementById('end-coach-box');
        if (coachBox) coachBox.style.display = 'none';

        const toggleBtn = document.getElementById('toggle-tactical-card-btn');
        if (toggleBtn) {
            toggleBtn.style.display = 'inline-flex';
            const label = document.getElementById('trc-toggle-label');
            const arrow = document.getElementById('trc-toggle-arrow');
            if (label) label.innerText = t.viewTacticalAnalysis || (isHi ? '🧠 AI सामरिक विश्लेषण देखें' : '🧠 View AI Tactical Analysis');
            if (arrow) arrow.innerText = '▾';
        }

        let telemetry = null;
        try {
            telemetry = this.engine.getRoundTelemetry();
        } catch (err) {
            console.warn('[showEndModal] getRoundTelemetry fallback:', err);
        }
        // Pre-render immediately with client-computed telemetry
        try {
            this.renderTacticalReportCard(null, telemetry);
        } catch (err) {
            console.warn('[showEndModal] renderTacticalReportCard error:', err);
        }

        const recapRoundId = this.engine.roundId || 1;
        BackendAPI.getRecap(
            this.engine.highestBidder,
            this.engine.currentBid,
            bidTeam,
            this.engine.t1TrickPts,
            this.engine.t2TrickPts,
            this.engine.roundSuccess,
            this.engine.trumpSuit,
            this.engine.pairDeclared,
            currentLang,
            this.engine.roundTricks || [],
            this.engine.trumpRevealEvent || null,
            playerCustomNames || [],
            telemetry
        ).then(res => {
            if (res && (this.engine.roundId || 1) === recapRoundId && this.engine.phase === 'ROUND_OVER') {
                try {
                    this.renderTacticalReportCard(res, telemetry);
                } catch (err) {
                    console.warn('[showEndModal] recap renderTacticalReportCard error:', err);
                }
            }
        }).catch(() => {
            // Pre-render already visible
        });
    }

    toggleTacticalReportCard() {
        return toggleTacticalReportCard(this.engine, currentLang, I18N);
    }

    renderTacticalReportCard(res, telemetry) {
        return renderTacticalReportCard(this.engine, currentLang, I18N, res, telemetry);
    }
}


// ===========================
// QoL UI IMPROVEMENTS JS
// ===========================

// --- Toast notifications (imported from TacticalModal.js) ---

// --- Your Turn Banner ---
var _yourTurnBannerVisible = false;
var _yourTurnTimeout = null;
function showYourTurnBanner(msg, autoHideMs) {
    // Gate turn prompts behind modals, round over, and deal animations
    if (typeof ui !== 'undefined' && ui && ui.engine) {
        if (ui.engine.phase === 'DEALING_1' || ui.engine.phase === 'DEALING_2' || ui.engine.phase === 'ROUND_OVER' || ui.dealingAnimationActive || ui.animatingTrick) {
            hideYourTurnBanner();
            return;
        }
    }
    const endModal = document.getElementById('end-modal');
    const revealOverlay = document.getElementById('dramatic-reveal');
    const pairOverlay = document.getElementById('royal-pair-splash');
    const isModalOpen = (
        (document.getElementById('trump-modal')?.style.display === 'block') ||
        (document.getElementById('bid-modal')?.style.display === 'block') ||
        (endModal && endModal.style.display !== 'none' && endModal.style.display !== '') ||
        (revealOverlay && revealOverlay.style.display === 'flex') ||
        (pairOverlay && pairOverlay.style.display === 'flex')
    );
    if (isModalOpen) {
        hideYourTurnBanner();
        return;
    }

    var banner = document.getElementById('your-turn-banner');
    if (!banner) return;
    var bannerSpan = banner.querySelector('span');
    if (bannerSpan) bannerSpan.textContent = msg || '✨ YOUR TURN — Play a Card';
    if (!_yourTurnBannerVisible) {
        banner.classList.add('visible');
        _yourTurnBannerVisible = true;
    }
    clearTimeout(_yourTurnTimeout);
    if (autoHideMs > 0) {
        _yourTurnTimeout = setTimeout(hideYourTurnBanner, autoHideMs);
    }
}
function hideYourTurnBanner() {
    var banner = document.getElementById('your-turn-banner');
    if (banner) banner.classList.remove('visible');
    _yourTurnBannerVisible = false;
    clearTimeout(_yourTurnTimeout);
}

// --- HUD Score Flash ---
function flashTrickHUD() {
    var pill = document.getElementById('trick-hud-pill');
    if (!pill) return;
    pill.classList.remove('score-flash');
    void pill.offsetWidth;
    pill.classList.add('score-flash');
    setTimeout(function() { pill.classList.remove('score-flash'); }, 600);
}

// --- Keyboard Hint Bar ---
var _kbdHintShown = false;
var _kbdHintTimer = null;
function showKbdHintBar() {
    var bar = document.getElementById('kbd-hint-bar');
    if (!bar) return;
    bar.classList.add('show');
    clearTimeout(_kbdHintTimer);
    _kbdHintTimer = setTimeout(function() {
        bar.classList.remove('show');
    }, 3500);
}

// --- Keyboard Shortcuts ---
if (typeof document !== 'undefined') {
    document.addEventListener('keydown', function(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT' || e.target.isContentEditable)) return;
    var key = e.key;

    if (e.repeat || document.querySelector('dialog[open]')) return;
    if (key !== 'Escape' && ['start-screen','settings-modal','stats-modal','log-modal','handover-modal','share-modal']
        .some(id => document.getElementById(id)?.getClientRects().length)) return;

    const picker = document.getElementById('trump-modal');
    if (picker?.getClientRects().length) {
        const suits = [...picker.querySelectorAll('button')];
        const index = suits.indexOf(document.activeElement);
        if (suits.length && ['ArrowLeft', 'ArrowRight'].includes(key)) {
            e.preventDefault();
            suits[(index + (key === 'ArrowLeft' ? -1 : 1) + suits.length) % suits.length].focus();
        }
        return;
    }

    // Keys address the displayed hand positions, including gaps for illegal cards.
    if (/^[1-8]$/.test(key)) {
        const idx = Number(key) - 1;
        const card = document.querySelector('.my-cards-row .playable[data-card-index="' + idx + '"]');
        if (card) window.ui?.playCardFromUI(idx, card);
        // Show kbd hints on first press
        document.body.classList.add('kbd-mode');
        setTimeout(function() { document.body.classList.remove('kbd-mode'); }, 4000);
        showKbdHintBar();
        return;
    }

    // R: Reveal trump
    if (key === 'r' || key === 'R') {
        var revealBtn = document.getElementById('reveal-btn');
        if (revealBtn && revealBtn.style.display !== 'none' && !revealBtn.disabled) {
            revealBtn.click();
        }
        return;
    }

    // B: Pass bid
    if (key === 'b' || key === 'B') {
        var passBtn = document.getElementById('modal-pass-btn');
        if (passBtn && passBtn.offsetParent !== null) passBtn.click();
        return;
    }

    // Escape: close open modals / drawers
    if (key === 'Escape') {
        var dismissableModals = ['settings-modal', 'stats-modal', 'share-modal', 'handover-modal', 'partner-change-modal', 'partner-rejected-modal'];
        for (var mi = 0; mi < dismissableModals.length; mi++) {
            var mEl = document.getElementById(dismissableModals[mi]);
            if (mEl && mEl.style.display && mEl.style.display !== 'none') {
                mEl.style.display = 'none';
                return;
            }
        }
        var logModal = document.getElementById('log-modal');
        if (logModal && (logModal.style.display === 'flex' || logModal.style.display === 'block')) {
            if (typeof window !== 'undefined' && typeof window.toggleLogModal === 'function') {
                window.toggleLogModal();
            } else {
                logModal.style.display = 'none';
            }
            return;
        }
        var logDrawer = document.getElementById('log-drawer');
        if (logDrawer && logDrawer.classList.contains('open') && window.ui && window.ui.toggleLogDrawer) window.ui.toggleLogDrawer();
        var trackerDrawer = document.getElementById('tracker-drawer');
        if (trackerDrawer && trackerDrawer.classList.contains('open') && window.ui && window.ui.toggleTrackerDrawer) window.ui.toggleTrackerDrawer();
    }
});
}


// ==================== TEST HARNESS FOR UI FEATURES ====================
if (typeof window !== 'undefined') {
    window.testUIFeatures = function() {
        if (typeof ui !== 'undefined' && ui && ui.playRoyalPairAnimation) {
            ui.playRoyalPairAnimation(0);
        }
        console.log("Testing UI features...");
        if (typeof showYourTurnBanner === 'function') {
            showYourTurnBanner("✨ YOUR TURN — Lead a Card (Test Demo)", 4000);
        }
        if (typeof showGameToast === 'function') {
            showGameToast("🏆 Test Toast: You won Trick 3! (+5 pts)", 3000);
            setTimeout(() => showGameToast("🚨 Test Toast: Trump Revealed: ♥ Hearts!", 3000), 1200);
        }
        if (typeof flashTrickHUD === 'function') {
            flashTrickHUD();
        }
        const pill = document.getElementById('trick-hud-pill');
        if (pill) {
            pill.classList.add('your-turn-active');
            setTimeout(() => pill.classList.remove('your-turn-active'), 4000);
        }
        // Also test card hints
        document.body.classList.add('kbd-mode');
        if (typeof showKbdHintBar === 'function') showKbdHintBar();
        setTimeout(() => document.body.classList.remove('kbd-mode'), 5000);
    };
}

// Document Visibility Listener: Prevents desync when tab is minimized or switched
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        if (typeof ui !== 'undefined' && ui && ui.dealingAnimationActive) {
            console.log("[visibilitychange] Tab hidden during deal animation: fast-forwarding dealing");
            ui.clearActiveDealAnimation();
            document.querySelectorAll('.hand [data-seat]').forEach(c => {
                c.style.visibility = 'visible';
                c.style.opacity = '1';
            });
            for (let i = 0; i < 4; i++) {
                const b = document.getElementById(`badge-cnt-${i}`);
                if (b && ui.engine && ui.engine.players[i]) b.textContent = ui.engine.players[i].length;
                if (ui.engine) ui.engine.sortHand(i);
            }
            if (typeof isHost !== 'undefined' && isHost) {
                ui.engine.finishDealAnimation();
                if (typeof gameMode !== 'undefined' && gameMode === 'multi') ui.broadcastGameState();
            } else if (ui.engine) {
                if (ui.engine.phase === 'DEALING_1') ui.engine.phase = 'BIDDING';
                if (ui.engine.phase === 'DEALING_2') ui.engine.phase = 'PLAYING';
                ui.applyPendingMasterState();
            }
            ui.renderStaticBoard();
            if (isHost && gameMode === 'multi') ui.gameLoop();
        }
        // Tab hidden / window minimized: cleanly finish running trick & reveal animations so GSAP ticker pause does not desync timers
        if (typeof ui !== 'undefined' && ui && ui.animatingReveal) {
            ui.clearActiveRevealAnimation();
            ui.applyPendingMasterState();
        }
        if (typeof ui !== 'undefined' && ui && ui.animatingTrick) {
            console.log("[visibilitychange] Tab hidden during trick animation: fast-resolving active trick");
            ui.clearActiveTrickAnimation();
            const table = document.getElementById('center-table');
            if (table) table.innerHTML = '';
            ui.clearTrickWinnerHalo();
            if (isHost && ui.engine && ui.engine.trickCards && ui.engine.trickCards.length === 4) {
                ui.engine.resolveTrick();
                ui.updateRecentTrickDock();
                if (typeof flashTrickHUD === 'function') flashTrickHUD();
            }
            ui.animatingTrick = false;
            if (isHost) ui.gameLoop();
            else ui.applyPendingMasterState();
        }
    } else {
        // Tab returned to visible: wake GSAP ticker and sync UI board and hand
        console.log("[visibilitychange] Tab restored to foreground");
        if (window.gsap && gsap.ticker && gsap.ticker.wake) {
            gsap.ticker.wake();
        }
        if (typeof ui !== 'undefined' && ui && ui.engine) {
            ui.syncTable();
            ui.renderStaticBoard();
            if (ui.engine.phase === 'PLAYING' && ui.engine.currentTurn === mySeat && mySeat !== 99) {
                if (typeof showYourTurnBanner === 'function') {
                    showYourTurnBanner('✨ YOUR TURN', 0);
                }
            }
            if (!ui.animatingTrick && !ui.animatingReveal && !ui.dealingAnimationActive && ui.engine.phase !== 'ROUND_OVER') {
                ui.gameLoop();
            }
        }
    }
});
}
