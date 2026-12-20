/**
 * session.js - Player Identity, Session Persistence & Seat Handover
 * Manages unique player IDs, reconnect tokens, URL takeover parameters, and QR codes.
 */
import { sendNetMessage, broadcastNetMessage, joinNetworkGame } from './network.js';
import { showGameToast } from '../ui/TacticalModal.js';

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, ch => (
        ch === '&' ? '&amp;' :
        ch === '<' ? '&lt;' :
        ch === '>' ? '&gt;' :
        ch === '"' ? '&quot;' : '&#39;'
    ));
}

function generateSecureId(prefix) {
    try {
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            const bytes = new Uint8Array(12);
            crypto.getRandomValues(bytes);
            const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
            return `${prefix}_${hex}`;
        }
    } catch (e) {}
    return `${prefix}_${Math.random().toString(36).substring(2, 11)}${Date.now().toString(36)}`;
}

function safeStorageGet(storage, key) {
    try {
        return storage ? storage.getItem(key) : null;
    } catch (e) {
        return null;
    }
}

function safeStorageSet(storage, key, val) {
    try {
        if (storage) storage.setItem(key, val);
        return true;
    } catch (e) {
        return false;
    }
}

function safeStorageRemove(storage, key) {
    try {
        if (storage) storage.removeItem(key);
    } catch (e) {}
}

function copyTextWithFallback(input, successMsg) {
    if (!input) return;
    const text = input.value || '';
    const notify = (msg) => {
        if (input.id === 'share-link-input') {
            const feedback = document.getElementById('share-sub');
            clearTimeout(feedback.timer);
            const previous = feedback.dataset.original || feedback.textContent;
            feedback.dataset.original = previous;
            feedback.textContent = msg;
            feedback.timer = setTimeout(() => {
                feedback.textContent = previous;
                delete feedback.dataset.original;
            }, 2400);
            return;
        }
        if (typeof showGameToast === 'function') {
            showGameToast(msg, 2500);
        }
    };
    const fallbackCopy = () => {
        try {
            input.focus();
            input.select();
            input.setSelectionRange(0, 99999);
            const ok = document.execCommand && document.execCommand('copy');
            notify(ok ? successMsg : 'Select and copy the link manually.');
        } catch (e) {
            notify('Select and copy the link manually.');
        }
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).then(() => {
            notify(successMsg);
        }).catch(() => {
            fallbackCopy();
        });
    } else {
        fallbackCopy();
    }
}

function stripTakeoverParamsFromUrl() {
    try {
        if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return;
        const url = new URL(window.location.href);
        url.searchParams.delete('takeoverSeat');
        url.searchParams.delete('takeoverToken');
        window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
    } catch (e) {}
}

// ==================== SEAT HANDOVER & QR CODE TAKEOVER ====================
function openHandoverModal() {
    if (mySeat === 99 || mySeat < 0 || mySeat > 3 || gameMode !== 'multi') {
        if (typeof showGameToast === 'function') showGameToast("Handover is only available while seated in a multiplayer match.", 2500);
        return;
    }

    const modal = document.getElementById('handover-modal');
    const badge = document.getElementById('handover-seat-badge');
    const qrDiv = document.getElementById('handover-qrcode-container');
    const input = document.getElementById('handover-link-input');
    const statusMsg = document.getElementById('handover-status-msg');
    if (!modal || !badge || !qrDiv || !input) return;

    const cleanRoom = getCleanRoomId(currentRoom);
    const dir = (typeof COMPASS_FULL !== 'undefined' && COMPASS_FULL[mySeat]) ? COMPASS_FULL[mySeat] : ('Seat ' + mySeat);
    badge.innerText = `${dir} (${cleanRoom})`;

    const sess = getOrCreateSessionToken(cleanRoom);
    const myToken = sess.token;
    const handoverUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(cleanRoom)}&takeoverSeat=${mySeat}&takeoverToken=${encodeURIComponent(myToken)}`;
    input.value = handoverUrl;

    if (statusMsg) {
        statusMsg.style.display = 'none';
        statusMsg.innerText = '';
    }

    qrDiv.innerHTML = "";
    if (typeof window !== 'undefined' && window.QRCode) {
        try {
            new window.QRCode(qrDiv, {
                text: handoverUrl,
                width: 150,
                height: 150,
                colorDark: "#09150d",
                colorLight: "#ffffff",
                correctLevel: window.QRCode.CorrectLevel ? window.QRCode.CorrectLevel.M : undefined
            });
        } catch (e) {
            qrDiv.innerText = 'QR unavailable — use link below.';
        }
    }

    modal.style.display = 'flex';
}

function closeHandoverModal() {
    const modal = document.getElementById('handover-modal');
    if (modal) modal.style.display = 'none';
}

function copyHandoverLink() {
    const input = document.getElementById('handover-link-input');
    copyTextWithFallback(input, "📋 Handover link copied!");
}

function leaveSeatToAI() {
    if (confirm("Are you sure you want to leave? The AI Bot will play in your place, and you (or a friend via QR code) can take over anytime.")) {
        if (gameMode === 'multi' && Number.isInteger(mySeat) && mySeat >= 0 && mySeat < 4) {
            if (!isHost) {
                sendNetMessage({ type: 'LEAVE_TO_AI', seat: mySeat });
            } else {
                autoPlaySeats[mySeat] = true;
                broadcastNetMessage({ type: 'SEAT_TAKEOVER', seat: mySeat, autoPlay: true });
                if (typeof ui !== 'undefined' && ui) {
                    if (typeof ui.renderLog === 'function') ui.renderLog(`🤖 Host left seat. AI Auto-Sub active.`);
                    if (typeof ui.gameLoop === 'function') ui.gameLoop();
                }
            }
        }
        closeHandoverModal();
        // Keep the connection (especially the host) alive while the AI plays.
        autoPlaySeats[mySeat] = true;
        ui.gameLoop();
    }
}

function checkUrlTakeover() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const rawRoom = params.get('room');
    const takeoverSeat = params.get('takeoverSeat');
    const takeoverToken = params.get('takeoverToken');

    if (rawRoom && takeoverSeat !== null && takeoverToken) {
        const cleanRoom = getCleanRoomId(rawRoom);
        const seatIdx = parseInt(takeoverSeat, 10);
        const trimmedToken = String(takeoverToken).trim();
        if (!Number.isInteger(seatIdx) || seatIdx < 0 || seatIdx > 3 || !trimmedToken || trimmedToken.length > 128) {
            stripTakeoverParamsFromUrl();
            return;
        }

        const modal = document.getElementById('takeover-confirm-modal');
        const textEl = document.getElementById('takeover-confirm-text');
        const confirmBtn = document.getElementById('takeover-confirm-btn');
        if (!modal || !textEl || !confirmBtn) return;

        const dir = (typeof COMPASS_FULL !== 'undefined' && COMPASS_FULL[seatIdx]) ? COMPASS_FULL[seatIdx] : ('Seat ' + seatIdx);
        textEl.innerHTML = `You scanned a Handover invite for <b>${escapeHtml(dir)}</b> in Room <b>${escapeHtml(cleanRoom)}</b>.<br>Would you like to step into this seat and take over their cards?`;

        confirmBtn.onclick = () => {
            modal.style.display = 'none';
            const roomInput = document.getElementById('room-code-input');
            if (roomInput) roomInput.value = cleanRoom;
            window._pendingTakeover = { room: cleanRoom, seat: seatIdx, token: trimmedToken };
            stripTakeoverParamsFromUrl();
            joinNetworkGame('FULL', 'CLIENT');
        };

        modal.style.display = 'flex';
    }
}

function cancelTakeoverPrompt() {
    const modal = document.getElementById('takeover-confirm-modal');
    if (modal) modal.style.display = 'none';
    if (typeof window !== 'undefined') window._pendingTakeover = null;
    stripTakeoverParamsFromUrl();
}


function getOrCreatePlayerId() {
    const ls = (typeof localStorage !== 'undefined') ? localStorage : null;
    let pid = safeStorageGet(ls, 'twentyeight_player_id');
    if (!pid || typeof pid !== 'string') {
        pid = generateSecureId('pid');
        safeStorageSet(ls, 'twentyeight_player_id', pid);
    }
    return pid;
}

function getOrCreateSessionToken(roomCode) {
    const cleanRoom = (String(roomCode || 'default')).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'DEFAULT';
    const key = 'twentyeight_session_' + cleanRoom;
    const ls = (typeof localStorage !== 'undefined') ? localStorage : null;
    const ss = (typeof sessionStorage !== 'undefined') ? sessionStorage : null;
    const pid = getOrCreatePlayerId();

    const stored = safeStorageGet(ls, key) || safeStorageGet(ss, key);
    if (stored) {
        try {
            const data = JSON.parse(stored);
            if (data && typeof data === 'object' && typeof data.token === 'string' && data.token.length > 0) {
                if (!data.playerId) data.playerId = pid;
                data.room = cleanRoom;
                data.lastActive = Date.now();
                const serialized = JSON.stringify(data);
                safeStorageSet(ls, key, serialized);
                safeStorageSet(ss, key, serialized);
                return data;
            }
        } catch (e) {
            // Corrupted stored JSON — fall through and mint a fresh session token
        }
    }

    const data = {
        token: generateSecureId('tok'),
        playerId: pid,
        nickname: (typeof myNickname !== 'undefined' ? String(myNickname || '').slice(0, 24) : ''),
        room: cleanRoom,
        lastActive: Date.now()
    };
    const serialized = JSON.stringify(data);
    safeStorageSet(ls, key, serialized);
    safeStorageSet(ss, key, serialized);
    return data;
}

function saveActiveSeatSession(roomCode, seat) {
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) return;
    const cleanRoom = (String(roomCode || 'default')).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'DEFAULT';
    const key = 'twentyeight_session_' + cleanRoom;
    const ls = (typeof localStorage !== 'undefined') ? localStorage : null;
    const ss = (typeof sessionStorage !== 'undefined') ? sessionStorage : null;
    const sess = getOrCreateSessionToken(cleanRoom);
    sess.seat = seat;
    sess.nickname = myNickname;
    sess.host = isHost;
    sess.lastActive = Date.now();
    const serialized = JSON.stringify(sess);
    safeStorageSet(ls, key, serialized);
    safeStorageSet(ss, key, serialized);
    safeStorageSet(ls, 'twentyeight_last_room', cleanRoom);
}

function clearActiveSeatSession(roomCode) {
    const cleanRoom = (String(roomCode || 'default')).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'DEFAULT';
    const key = 'twentyeight_session_' + cleanRoom;
    const ls = (typeof localStorage !== 'undefined') ? localStorage : null;
    const ss = (typeof sessionStorage !== 'undefined') ? sessionStorage : null;
    safeStorageRemove(ls, key);
    safeStorageRemove(ss, key);
    if (safeStorageGet(ls, 'twentyeight_last_room') === cleanRoom) {
        safeStorageRemove(ls, 'twentyeight_last_room');
    }
}

function checkSavedSessionOnLoad() {
    const ls = (typeof localStorage !== 'undefined') ? localStorage : null;
    const lastRoom = safeStorageGet(ls, 'twentyeight_last_room');
    if (!lastRoom) return;
    const cleanRoom = getCleanRoomId(lastRoom);
    const key = 'twentyeight_session_' + lastRoom;
    const stored = safeStorageGet(ls, key);
    if (!stored) return;
    let data = null;
    try {
        data = JSON.parse(stored);
    } catch (e) {
        clearActiveSeatSession(lastRoom);
        return;
    }
    if (!data || typeof data !== 'object' || typeof data.token !== 'string' || !data.token) return;

    if (data.host || !Number.isInteger(data.seat)) return;
    // Check if session is recent (< 4 hours)
    const lastActive = (typeof data.lastActive === 'number' && Number.isFinite(data.lastActive)) ? data.lastActive : 0;
    const age = Date.now() - lastActive;
    if (lastActive <= 0 || age > 4 * 60 * 60 * 1000 || age < 0) return;

    const banner = document.getElementById('reconnect-banner');
    const roomCodeEl = document.getElementById('reconnect-room-code');
    const nickInput = document.getElementById('player-name-input');
    const roomInput = document.getElementById('room-code-input');

    if (banner && roomCodeEl) {
        roomCodeEl.innerText = cleanRoom;
        if (data.nickname && nickInput) nickInput.value = String(data.nickname).slice(0, 24);
        if (roomInput) roomInput.value = cleanRoom;
        banner.style.display = 'block';
    }
}

function reconnectSavedSession() {
    const ls = (typeof localStorage !== 'undefined') ? localStorage : null;
    const lastRoom = safeStorageGet(ls, 'twentyeight_last_room');
    if (!lastRoom) return;
    const cleanRoom = getCleanRoomId(lastRoom);
    const banner = document.getElementById('reconnect-banner');
    if (banner) banner.style.display = 'none';
    const roomInput = document.getElementById('room-code-input');
    if (roomInput) roomInput.value = cleanRoom;
    document.getElementById('watch-room').checked = false;
    joinNetworkGame('FULL', 'CLIENT');
}

function dismissSavedSession() {
    const banner = document.getElementById('reconnect-banner');
    if (banner) banner.style.display = 'none';
    const ls = (typeof localStorage !== 'undefined') ? localStorage : null;
    const lastRoom = safeStorageGet(ls, 'twentyeight_last_room');
    if (lastRoom) clearActiveSeatSession(lastRoom);
}


function getCleanRoomId(room) {
    return String(room || 'ROYAL28').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'ROYAL28';
}

function generateRandomRoom() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 5; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
    return code;
}

// Parse URL params
function parseUrlParams() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    try {
        const urlParams = new URLSearchParams(window.location.search);
        const roomParam = urlParams.get('room');
        if (roomParam) {
            const rIn = document.getElementById('room-code-input');
            if (rIn) rIn.value = getCleanRoomId(roomParam);
        }
        const nameParam = urlParams.get('name');
        if (nameParam) {
            const pIn = document.getElementById('player-name-input');
            if (pIn) pIn.value = String(nameParam).trim().slice(0, 24);
        }
        const modeParam = urlParams.get('mode');
        if (modeParam) {
            const normMode = String(modeParam).trim().toUpperCase();
            if (normMode === 'FULL' || normMode === 'BOARD') {
                window.viewMode = normMode;
            }
        }
    } catch (e) {}
}

function openShareModal() {
    const modal = document.getElementById('share-modal');
    const badge = document.getElementById('share-room-code-badge');
    const input = document.getElementById('share-link-input');
    const qrDiv = document.getElementById('qrcode-container');
    if (!modal || !badge || !input || !qrDiv) return;

    const cleanRoom = getCleanRoomId(currentRoom || 'ROYAL28');
    badge.innerText = cleanRoom;
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(cleanRoom)}`;
    input.value = shareUrl;
    const share = document.getElementById('share-native');
    share.hidden = !navigator.share;
    share.onclick = async () => {
        try { await navigator.share({ title: 'Twenty-Eight', text: 'Room ' + cleanRoom, url: shareUrl }); }
        catch (err) { if (err.name !== 'AbortError') copyInviteLink(); }
    };

    qrDiv.innerHTML = "";
    if (typeof window !== 'undefined' && window.QRCode) {
        try {
            new window.QRCode(qrDiv, {
                text: shareUrl,
                width: 150,
                height: 150,
                colorDark: "#09150d",
                colorLight: "#ffffff"
            });
        } catch (e) {
            qrDiv.innerText = 'QR unavailable — use link below.';
        }
    }
    modal.style.display = 'flex';
}

function closeShareModal() {
    const modal = document.getElementById('share-modal');
    if (modal) modal.style.display = 'none';
}

function copyInviteLink() {
    const input = document.getElementById('share-link-input');
    copyTextWithFallback(input, "Invite link copied");
}



export {
    openHandoverModal,
    closeHandoverModal,
    copyHandoverLink,
    leaveSeatToAI,
    checkUrlTakeover,
    cancelTakeoverPrompt,
    getOrCreatePlayerId,
    getOrCreateSessionToken,
    saveActiveSeatSession,
    clearActiveSeatSession,
    checkSavedSessionOnLoad,
    reconnectSavedSession,
    dismissSavedSession,
    getCleanRoomId,
    generateRandomRoom,
    openShareModal,
    closeShareModal,
    copyInviteLink,
    parseUrlParams
};
