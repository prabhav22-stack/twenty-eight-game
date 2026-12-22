/**
 * Twenty-Eight (28) - Royal Casino Edition
 * Main ES Module Entry Point (Zero-Build Browser Architecture)
 */

// 1. Engine & DDS Modules
import { TwentyEightEngine } from './engine/TwentyEightEngine.js';
import { TwentyEightDDS, DDS_SUITS, DDS_RANKS } from './dds/TwentyEightDDS.js';
import { calculateRoundTelemetry } from './dds/telemetry.js';

// 2. Networking & Backend Modules
import { PeerManager } from './net/PeerManager.js';
import { BackendAPI } from './net/BackendAPI.js';
import { 
    getOrCreatePlayerId,
    getOrCreateSessionToken,
    saveActiveSeatSession,
    clearActiveSeatSession,
    checkSavedSessionOnLoad,
    reconnectSavedSession,
    dismissSavedSession,
    getCleanRoomId,
    generateRandomRoom,
    openHandoverModal,
    closeHandoverModal,
    copyHandoverLink,
    leaveSeatToAI,
    parseUrlParams,
    checkUrlTakeover,
    cancelTakeoverPrompt,
    openShareModal,
    closeShareModal,
    copyInviteLink
} from './net/session.js';

import {
    getTeamDisplayName,
    renderLobbyRoster,
    openPartnerChangeModal,
    closePartnerChangeModal,
    sendPartnerRequest,
    cancelPartnerRequest,
    showIncomingPartnerRequestModal,
    closeIncomingPartnerModalIfAny,
    respondToPartnerRequest,
    showPartnerRejectedModal,
    closePartnerRejectedModal,
    handlePartnerResolvedLocal,
    handleHostPartnerRequest,
    handleHostCancelPartnerRequest,
    handleHostPartnerResponse,
    executeSeatSwap,
    sendNetMessage,
    broadcastNetMessage,
    joinNetworkGame,
    tryClaimHostThenClient,
    connectAsClient,
    becomeRoomHost,
    setupHostRole,
    handleHostProcessMessage,
    handleIncomingNetworkMessage,
    handleDeviceWakeup,
    hostStartGame,
    resetServerLobby,
    updateTopCompassBar
} from './net/network.js';

// 3. UI, Audio & Settings Modules
import { toggleTacticalReportCard, renderTacticalReportCard, showGameToast } from './ui/TacticalModal.js';
import { RenderQueue } from './ui/RenderQueue.js';
import { UIController, getTurnDurationMs } from './ui/UIController.js';
import { 
    audioCtx,
    soundEnabled,
    getAudioContext,
    unlockAudio,
    getNoiseBuffer,
    playSound,
    toggleAudio,
    triggerHaptic 
} from './ui/AudioHaptics.js';

import {
    I18N,
    currentLang,
    setLanguage,
    toggleLanguage,
    applyLanguage
} from './ui/i18n.js';

import {
    getVisualPosition,
    getPlayerAtVisualPosition,
    openSettingsModal,
    closeSettingsModal,
    syncSettingsModalUI,
    setTimerVisibilityUI,
    setDifficultyUI,
    setOrientationUI,
    setSpeedUI,
    toggleTableOrientation,
    updateOrientationUI,
    updateScreenMetrics,
    initTableSpeed,
    updateTableSpeedUI,
    cycleTableSpeed,
    getBotThinkTimeMs,
    setDifficulty,
    cycleDifficulty,
    updateDifficultyUI,
    toggleFullscreen,
    toggleJoinRoomInput,
    startSinglePlayer,
    backToMainMenu,
    exitToMainMenu
} from './ui/settings.js';

// Modern UI Utilities
function initVanillaTilt() {
    if (typeof VanillaTilt !== 'undefined' && typeof VanillaTilt.init === 'function') {
        try {
            const tiltEls = document.querySelectorAll('.tilt-box');
            if (tiltEls.length > 0) {
                VanillaTilt.init(tiltEls, {
                    max: 10,
                    speed: 400,
                    glare: true,
                    "max-glare": 0.2
                });
            }
        } catch(e) {}
    }
}

function triggerVictoryConfetti() {
    if (typeof confetti !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    try {
        const casinoColors = ['#d19c50', '#ffe4a7', '#76dfc7', '#fff9e8'];
        confetti({
            particleCount: 50,
            spread: 70,
            origin: { y: 0.6 },
            colors: casinoColors
        });
        setTimeout(() => {
            if (typeof confetti !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            try {
                confetti({
                    particleCount: 32,
                    angle: 60,
                    spread: 55,
                    origin: { x: 0.05, y: 0.7 },
                    colors: casinoColors
                });
                confetti({
                    particleCount: 32,
                    angle: 120,
                    spread: 55,
                    origin: { x: 0.95, y: 0.7 },
                    colors: casinoColors
                });
            } catch(e) {}
        }, 260);
    } catch(e) {}
}

function refreshLucideIcons() {
    if (typeof lucide !== 'undefined' && typeof lucide.createIcons === 'function') {
        try { lucide.createIcons(); } catch(e) {}
    }
}

function toggleLogModal() {
    const m = document.getElementById('log-modal');
    if (!m) return;
    m.style.display = m.style.display === 'flex' ? 'none' : 'flex';
    if (m.style.display !== 'flex') return;
    const review = document.getElementById('trick-review');
    const trick = game.roundTricks.at(-1);
    review.hidden = !trick;
    if (!trick) return;
    const heading = document.createElement('strong');
    heading.textContent = (currentLang === 'hi' ? 'पिछली चाल' : 'Last trick') + ' · ' +
        ui.playerNames[trick.winningPlayer] + ' +' + trick.points;
    review.replaceChildren(heading);
    for (const {card, player} of trick.plays) {
        const play = document.createElement('div');
        play.classList.toggle('winner', player === trick.winningPlayer);
        const face = document.createElement('b');
        if ('♥♦'.includes(card.suit)) face.className = 'red';
        face.textContent = card.rank + card.suit;
        play.append(face, COMPASS_SHORT[player]);
        review.append(play);
    }
}

let deferredPWAInstallPrompt = null;
if (typeof window !== 'undefined') {
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPWAInstallPrompt = e;
        const btn = document.getElementById('pwa-install-btn');
        if (btn) btn.style.display = 'block';
    });
}

function installPWA() {
    if (!deferredPWAInstallPrompt) return;
    try {
        deferredPWAInstallPrompt.prompt();
        if (deferredPWAInstallPrompt.userChoice && typeof deferredPWAInstallPrompt.userChoice.then === 'function') {
            deferredPWAInstallPrompt.userChoice
                .then(() => {
                    deferredPWAInstallPrompt = null;
                    const btn = document.getElementById('pwa-install-btn');
                    if (btn) btn.style.display = 'none';
                })
                .catch(() => {
                    deferredPWAInstallPrompt = null;
                });
        }
    } catch (e) {
        deferredPWAInstallPrompt = null;
    }
}

// Instantiate Singletons
const game = new TwentyEightEngine();
const ui = new UIController(game);

// Global Exposing for inline HTML attribute compatibility
window.game = game;
window.ui = ui;
window.TwentyEightEngine = TwentyEightEngine;
window.TwentyEightDDS = TwentyEightDDS;
window.PeerManager = PeerManager;
window.BackendAPI = BackendAPI;

// Audio & Haptics
window.playSound = playSound;
window.toggleAudio = toggleAudio;
window.unlockAudio = unlockAudio;
window.triggerHaptic = triggerHaptic;

// Navigation & Modals
window.openSettingsModal = openSettingsModal;
window.closeSettingsModal = closeSettingsModal;
window.syncSettingsModalUI = syncSettingsModalUI;
window.openShareModal = openShareModal;
window.closeShareModal = closeShareModal;
window.copyInviteLink = copyInviteLink;
window.openHandoverModal = openHandoverModal;
window.closeHandoverModal = closeHandoverModal;
window.openPartnerChangeModal = openPartnerChangeModal;
window.sendPartnerRequest = sendPartnerRequest;
window.cancelPartnerRequest = cancelPartnerRequest;
window.closePartnerChangeModal = closePartnerChangeModal;
window.closePartnerRejectedModal = closePartnerRejectedModal;
window.showGameToast = showGameToast;
window.copyHandoverLink = copyHandoverLink;
window.leaveSeatToAI = leaveSeatToAI;
window.cancelTakeoverPrompt = cancelTakeoverPrompt;
window.toggleLogModal = toggleLogModal;
window.toggleFullscreen = toggleFullscreen;
window.toggleJoinRoomInput = toggleJoinRoomInput;
window.installPWA = installPWA;

// Game Controls
window.startSinglePlayer = startSinglePlayer;
window.joinNetworkGame = joinNetworkGame;
window.backToMainMenu = backToMainMenu;
window.exitToMainMenu = exitToMainMenu;
window.reconnectSavedSession = reconnectSavedSession;
window.dismissSavedSession = dismissSavedSession;
window.setDifficulty = setDifficulty;
window.setDifficultyUI = setDifficultyUI;
window.cycleDifficulty = cycleDifficulty;
window.setOrientationUI = setOrientationUI;
window.toggleTableOrientation = toggleTableOrientation;
window.updateTopCompassBar = updateTopCompassBar;
window.setSpeedUI = setSpeedUI;
window.updateTableSpeedUI = updateTableSpeedUI;
window.cycleTableSpeed = cycleTableSpeed;
window.setTimerVisibilityUI = setTimerVisibilityUI;
window.setLanguage = setLanguage;
window.toggleLanguage = toggleLanguage;
window.applyLanguage = applyLanguage;
window.triggerVictoryConfetti = triggerVictoryConfetti;
window.refreshLucideIcons = refreshLucideIcons;
window.initVanillaTilt = initVanillaTilt;

// UI delegated triggers
window.toggleTacticalReportCard = () => ui.toggleTacticalReportCard();
window.onAskRevealClick = () => ui.onAskRevealClick();
window.onDeclarePairClick = () => ui.onDeclarePairClick();
window.startNewRound = () => ui.startNewRound();
window.hostStartGame = hostStartGame;
window.resetServerLobby = resetServerLobby;

// Service Worker Registration
if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js')
            .then(reg => console.log('SW registered with scope:', reg.scope))
            .catch(err => console.warn('SW registration skipped:', err));
    });
}

// Keep keyboard navigation inside blocking overlays, then return to the
// control that opened them. The bid picker leaves the table tools accessible.
function setupDialogFocus() {
    for (const dialog of document.querySelectorAll('[aria-modal="true"]')) {
        const controls = () => [...dialog.querySelectorAll('button:enabled, input:enabled, a[href]')]
            .filter(el => el.getClientRects().length);
        let opener;
        let visible = false;
        new MutationObserver(() => {
            const open = !!dialog.getClientRects().length;
            if (visible === open) return;
            visible = open;
            if (open) {
                opener = document.activeElement;
                controls()[0]?.focus({preventScroll:true});
            } else if (opener?.isConnected && opener.getClientRects().length) {
                opener.focus({preventScroll:true});
            }
        }).observe(dialog, {attributes:true, attributeFilter:['style', 'hidden']});
        dialog.addEventListener('keydown', event => {
            if (event.key !== 'Tab') return;
            const items = controls();
            const first = items[0], last = items.at(-1);
            if (!first || document.activeElement !== (event.shiftKey ? first : last)) return;
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        });
    }
}

// App Initialization
function initApp() {
    // Old profiles are local to each browser. Remove only the retired feature's data.
    try { localStorage.removeItem('twenty_eight_career_stats'); } catch {}
    setupDialogFocus();
    const cloud = document.getElementById('cloud-bots');
    try { cloud.checked = localStorage.getItem('28_cloud_bots') === 'true'; } catch {}
    window.cloudBots = cloud.checked;
    cloud.onchange = () => {
        window.cloudBots = cloud.checked;
        try { localStorage.setItem('28_cloud_bots', String(cloud.checked)); } catch {}
    };
    const name = document.getElementById('player-name-input');
    try { name.value = localStorage.getItem('28_display_name') || ''; } catch {}
    name.onchange = () => {
        try { localStorage.setItem('28_display_name', name.value.trim()); } catch {}
    };
    const room = document.getElementById('room-code-input');
    name.onkeydown = e => {
        if (e.key !== 'Enter' || e.isComposing) return;
        if (document.getElementById('btn-join-toggle').getAttribute('aria-expanded') !== 'true') startSinglePlayer();
        else if (room.value) joinNetworkGame('FULL', 'CLIENT');
        else room.focus();
    };
    room.addEventListener('paste', e => {
        // Accept the link friends receive as well as the short code.
        const text = e.clipboardData?.getData('text')?.trim();
        if (!text) return;
        let code = text;
        try { code = new URL(text).searchParams.get('room') || ''; } catch {}
        if (!/^[a-z0-9]{1,8}$/i.test(code)) return;
        e.preventDefault();
        room.value = code.toUpperCase();
        room.setCustomValidity('');
    });
    updateOrientationUI();
    initTableSpeed();
    parseUrlParams();
    const params = new URLSearchParams(location.search);
    if (params.get('room') && !params.has('takeoverToken')) {
        document.getElementById('watch-room').checked = viewMode === 'BOARD';
        toggleJoinRoomInput();
    } else if (!params.has('takeoverToken')) checkSavedSessionOnLoad();
    checkUrlTakeover();
    applyLanguage();
    const soundBtn = document.getElementById('sound-btn');
    if (soundBtn) soundBtn.setAttribute('aria-pressed', String(soundEnabled));
    refreshLucideIcons();
    initVanillaTilt();
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initApp);
    } else {
        initApp();
    }
}
