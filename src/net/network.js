/**
 * network.js - WebRTC PeerJS Mesh & Host-Authoritative Messaging
 * Handles room creation, peer discovery, seat assignments, heartbeat, and reconnection.
 */
import { PeerManager } from './PeerManager.js';
import { 
    getOrCreatePlayerId, 
    getOrCreateSessionToken, 
    saveActiveSeatSession, 
    clearActiveSeatSession,
    getCleanRoomId, 
    generateRandomRoom 
} from './session.js';
import { playSound, triggerHaptic } from '../ui/AudioHaptics.js';
import { I18N, currentLang } from '../ui/i18n.js';
import { updateTableSpeedUI } from '../ui/settings.js';
import { showGameToast } from '../ui/TacticalModal.js';

let pendingPartnerRequestTarget = -1;
let incomingPartnerRequestFromSeat = -1;
let pendingPartnerRequests = {}; // host-side map: toSeat -> fromSeat
let reconnectTimer = null;
let handshakeTimer = null;
let retries = 0;
let lastSnapshot = '';
let assigned = false;

function resetConnection() {
    clearReconnectTimer();
    clearTimeout(handshakeTimer);
    lastSnapshot = '';
    assigned = false;
    const previous = peer;
    peer = hostConn = null;
    try { previous?.destroy(); } catch {}
}

export function disconnectRoom() {
    const wasHosting = isHost;
    clearInterval(stateHeartbeatTimer);
    stateHeartbeatTimer = null;
    if (currentRoom && wasHosting) broadcastNetMessage({type:'RESET_LOBBY'});
    // A failed join or a spectator tab does not own the saved seat.
    if (currentRoom && assigned && isValidPlayerSeat(mySeat)) clearActiveSeatSession(currentRoom);
    resetConnection();
    currentRoom = '';
    window._pendingTakeover = null;
    gameMode = 'ai';
    viewMode = 'FULL';
    mySeat = hostSeat = 0;
    isHost = true;
    clientConns = {};
    humanSeats = [0];
    playerCustomNames = [...COMPASS_FULL];
    seatSessionTokens.fill(null);
    seatPlayerIds.fill(null);
    autoPlaySeats.fill(false);
    consecutiveTimeouts.fill(0);
    pendingPartnerRequests = {};
    pendingPartnerRequestTarget = incomingPartnerRequestFromSeat = -1;
    document.getElementById('connection-notice').hidden = true;
    document.getElementById('reconnect-banner').style.display = 'none';
}

function connectionPanel(message, action, label) {
    const inMatch = document.getElementById('start-screen').style.display === 'none';
    const box = document.getElementById(inMatch ? 'connection-notice' : 'lobby-status');
    box.hidden = false;
    box.replaceChildren(document.createTextNode(message));
    function addButton(text, callback) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'room-action';
        button.textContent = text;
        button.onclick = callback;
        box.append(button);
    }
    if (action) addButton(label, action);
    if (!inMatch) addButton(currentLang === 'hi' ? 'वापस' : 'Back to menu', window.backToMainMenu);
    else if (action) addButton(currentLang === 'hi' ? 'बाहर' : 'Leave', window.exitToMainMenu);
}

function connectionReady() {
    clearTimeout(handshakeTimer);
    clearReconnectTimer();
    assigned = true;
    if (window.ui) ui.lastStateUpdateTime = Date.now();
    retries = 0;
    document.getElementById('connection-notice').hidden = true;
}

function waitForSeat(currentPeer, hosting) {
    clearTimeout(handshakeTimer);
    handshakeTimer = setTimeout(() => {
        if (peer === currentPeer && !assigned) connectionFailed(currentPeer, hosting);
    }, 14000);
}

function connectionFailed(currentPeer, hosting, missing = false) {
    if (currentPeer !== peer) return;
    const recovering = assigned || retries > 0;
    resetConnection();
    const hi = currentLang === 'hi';
    const retry = hosting ? becomeRoomHost : connectAsClient;
    if (recovering && retries < 3 && !hosting) {
        retries++;
        connectionPanel((hi ? 'फिर जुड़ रहे हैं' : 'Reconnecting') + ' · ' + currentRoom + ' (' + retries + '/3)');
        reconnectTimer = setTimeout(retry, 900 * 2 ** (retries - 1));
        return;
    }
    const message = missing
        ? (hi ? 'होस्ट नहीं मिला। कोड जाँचें।' : 'Host unavailable. Check the room code or ask the host to reconnect.')
        : (hi ? 'कनेक्शन नहीं बना। इंटरनेट जाँचें।' : 'Could not connect. Check your internet connection.');
    connectionPanel(message, () => { retries = 0; retry(); }, hi ? 'फिर प्रयास करें' : 'Try again');
}
const VALID_SUITS = ['♥', '♦', '♣', '♠'];

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, ch => (
        ch === '&' ? '&amp;' :
        ch === '<' ? '&lt;' :
        ch === '>' ? '&gt;' :
        ch === '"' ? '&quot;' : '&#39;'
    ));
}

function sanitizeDisplayName(name, fallback) {
    const cleaned = String(name ?? '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 24);
    return cleaned || fallback;
}

function isValidPlayerSeat(seat) {
    return Number.isInteger(seat) && seat >= 0 && seat < 4;
}

function isValidSpeedMultiplier(val) {
    return typeof val === 'number' && Number.isFinite(val) && val >= 0.25 && val <= 4;
}

function safeSend(conn, msgObj) {
    if (!conn || typeof conn.send !== 'function') return false;
    if (conn.open === false) return false;
    try {
        conn.send(JSON.stringify(msgObj));
        return true;
    } catch (e) {
        return false;
    }
}

function clearReconnectTimer() {
    if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
}

function clearPartnerRequestsForSeat(seat) {
    delete pendingPartnerRequests[seat];
    for (const toKey in pendingPartnerRequests) {
        if (pendingPartnerRequests[toKey] === seat) {
            delete pendingPartnerRequests[toKey];
        }
    }
}

function getRoomParamFromUrl() {
    if (typeof window === 'undefined' || !window.location) return null;
    try {
        return new URLSearchParams(window.location.search).get('room');
    } catch (e) {
        return null;
    }
}

function getTeamDisplayName(teamNum) {
    let s1 = (teamNum === 1) ? 0 : 1;
    let s2 = (teamNum === 1) ? 2 : 3;
    let isDef1 = !playerCustomNames[s1] || COMPASS_FULL.includes(playerCustomNames[s1]);
    let isDef2 = !playerCustomNames[s2] || COMPASS_FULL.includes(playerCustomNames[s2]);
    let isHuman1 = (typeof humanSeats !== 'undefined') && humanSeats.includes(s1);
    let isHuman2 = (typeof humanSeats !== 'undefined') && humanSeats.includes(s2);
    
    let botLabel = (typeof currentLang !== 'undefined' && currentLang === 'hi') ? 'बॉट' : 'Bot';
    let name1 = isHuman1 ? (isDef1 ? COMPASS_FULL[s1] : playerCustomNames[s1]) : `${COMPASS_SHORT[s1]} ${botLabel}`;
    let name2 = isHuman2 ? (isDef2 ? COMPASS_FULL[s2] : playerCustomNames[s2]) : `${COMPASS_SHORT[s2]} ${botLabel}`;

    let hasCustom = (!isDef1 && isHuman1) || (!isDef2 && isHuman2);
    if (hasCustom) {
        return (typeof currentLang !== 'undefined' && currentLang === 'hi') 
            ? `टीम "${name1} व ${name2}"` 
            : `Team "${name1} & ${name2}"`;
    }
    return (teamNum === 1) 
        ? ((typeof currentLang !== 'undefined' && currentLang === 'hi') ? "टीम 1 (द व उ)" : "Team 1 (S & N)")
        : ((typeof currentLang !== 'undefined' && currentLang === 'hi') ? "टीम 2 (पू व प)" : "Team 2 (E & W)");
}

function renderLobbyRoster() {
    const lobbyStatus = document.getElementById('lobby-status');
    if (!lobbyStatus) return;
    if (typeof gameMode === 'undefined' || gameMode !== 'multi') return;

    const hi = currentLang === 'hi';
    const watching = mySeat === 99;
    const partner = (mySeat + 2) % 4;
    const canSwap = !watching && humanSeats.some(i => i !== mySeat && i !== partner);
    const directions = hi ? ['दक्षिण','पूर्व','उत्तर','पश्चिम'] : ['South','East','North','West'];

    function slot(i) {
        const human = humanSeats.includes(i);
        const name = human ? playerCustomNames[i] || directions[i] : (hi ? 'कंप्यूटर' : 'AI player');
        const tags = [];
        if (human && i === hostSeat) tags.push(hi ? 'होस्ट' : 'Host');
        if (i === mySeat) tags.push(hi ? 'आप' : 'You');
        if (!watching && i === partner) tags.push(hi ? 'साथी' : 'Partner');
        return `<li class="room-seat ${human ? 'human' : ''}">
            <span>${directions[i]}</span><strong>${escapeHtml(name)}</strong>
            ${tags.length ? `<small>${tags.join(' · ')}</small>` : ''}
        </li>`;
    }

    function team(i) {
        const mine = !watching && mySeat % 2 === i;
        const title = watching ? (hi ? 'टीम' : 'Team') + ' ' + (i + 1)
            : mine ? (hi ? 'आपकी टीम' : 'Your team') : (hi ? 'विरोधी टीम' : 'Opponents');
        return `<section class="room-team"><h3>${title}</h3><ul>${slot(i)}${slot(i+2)}</ul></section>`;
    }

    const pending = document.getElementById('partner-pending-notice');
    if (!humanSeats.includes(pendingPartnerRequestTarget)) pendingPartnerRequestTarget = -1;
    if (!humanSeats.includes(incomingPartnerRequestFromSeat)) closeIncomingPartnerModalIfAny(incomingPartnerRequestFromSeat);
    lobbyStatus.innerHTML = `
        <div class="lobby-roster-card">
            <header class="room-head">
                <div><small>${hi ? 'रूम कोड' : 'Room code'}</small><strong>${escapeHtml(currentRoom)}</strong></div>
                <span>${humanSeats.length} / 4 ${hi ? 'खिलाड़ी' : 'joined'}</span>
            </header>
            ${team(0)}${team(1)}
            ${watching ? `<p>${hi ? 'दर्शक मोड' : 'Spectator mode'}</p>` : ''}
            ${humanSeats.length < 4 ? `<p>${hi ? 'खाली सीटों पर AI खेलेगा।' : 'AI fills open seats when the match starts.'}</p>` : ''}
            ${!isHost ? `<p>${hi ? 'होस्ट खेल शुरू करेगा।' : 'Waiting for the host to start…'}</p>
                <div class="guest-actions"><button class="room-action" onclick="openShareModal()">${hi ? 'आमंत्रित करें' : 'Invite friends'}</button>
                <button class="room-action" onclick="backToMainMenu()">${hi ? 'बाहर' : 'Leave room'}</button></div>` : ''}
            ${canSwap ? `<button type="button" class="partner-change-btn" onclick="openPartnerChangeModal()">${hi ? 'साथी बदलें' : 'Change partner'}</button>` : ''}
            <div id="partner-pending-notice" style="display:none;" class="partner-pending-banner"></div>
        </div>
    `;
    if (pending && pendingPartnerRequestTarget !== -1) {
        document.getElementById('partner-pending-notice').replaceWith(pending);
    }
}

function openPartnerChangeModal() {
    closePartnerRejectedModal();
    const modal = document.getElementById('partner-change-modal');
    const list = document.getElementById('partner-candidates-list');
    if (!modal || !list) return;

    let hSeat = (typeof hostSeat !== 'undefined') ? hostSeat : 0;
    let myPartnerSeat = (mySeat === 0) ? 2 : (mySeat === 2 ? 0 : (mySeat === 1 ? 3 : 1));
    let swapOptions = [];
    if (mySeat !== 99) {
        for (let s of [0, 1, 2, 3]) {
            if (s !== mySeat && s !== myPartnerSeat && humanSeats.includes(s)) {
                swapOptions.push({
                    seat: s,
                    name: playerCustomNames[s] || COMPASS_FULL[s],
                    dir: COMPASS_FULL[s],
                    isHost: (s === hSeat)
                });
            }
        }
    }

    if (swapOptions.length === 0) {
        if (typeof showGameToast === 'function') showGameToast("No other human players available to pair with.", 2500);
        return;
    }

    list.innerHTML = swapOptions.map(opt => `
        <button type="button" class="partner-candidate-btn" onclick="sendPartnerRequest(${opt.seat})">
            <div style="text-align:left;">
                <div style="font-weight:800; color:#fff; font-size:0.85rem;">👤 ${escapeHtml(opt.name)}</div>
                <div style="font-size:0.7rem; color:#94a3b8;">🧭 ${escapeHtml(opt.dir)} ${opt.isHost ? '• 👑 Host' : ''}</div>
            </div>
            <div style="font-size:0.72rem; color:var(--gold-bright); font-weight:800;">Request 🤝</div>
        </button>
    `).join('');

    modal.style.display = 'flex';
}

function closePartnerChangeModal() {
    const modal = document.getElementById('partner-change-modal');
    if (modal) modal.style.display = 'none';
}

function sendPartnerRequest(targetSeat) {
    if (!isValidPlayerSeat(targetSeat) || !isValidPlayerSeat(mySeat) || targetSeat === mySeat) return;
    closePartnerChangeModal();
    closePartnerRejectedModal();
    pendingPartnerRequestTarget = targetSeat;

    let targetName = escapeHtml(playerCustomNames[targetSeat] || COMPASS_FULL[targetSeat]);
    let notice = document.getElementById('partner-pending-notice');
    if (notice) {
        notice.innerHTML = `
            <span>⏳ Sent request to <b>${targetName}</b>. Waiting for response...</span>
            <button class="modal-pass-btn" style="padding:2px 8px; font-size:0.68rem;" onclick="cancelPartnerRequest()">Cancel</button>
        `;
        notice.style.display = 'flex';
    }

    triggerHaptic('turn');

    let msg = {
        type: 'PARTNER_REQUEST',
        fromSeat: mySeat,
        toSeat: targetSeat,
        fromName: playerCustomNames[mySeat] || (myNickname || ('Player ' + (mySeat + 1))),
        fromDir: COMPASS_FULL[mySeat]
    };

    if (isHost) {
        handleHostPartnerRequest(msg);
    } else {
        sendNetMessage(msg);
    }
}

function cancelPartnerRequest() {
    let target = pendingPartnerRequestTarget;
    pendingPartnerRequestTarget = -1;
    let notice = document.getElementById('partner-pending-notice');
    if (notice) notice.style.display = 'none';

    if (target !== -1) {
        let msg = { type: 'CANCEL_PARTNER_REQUEST', fromSeat: mySeat, toSeat: target };
        if (isHost) {
            handleHostCancelPartnerRequest(msg);
        } else {
            sendNetMessage(msg);
        }
    }
}

function showIncomingPartnerRequestModal(data) {
    const modal = document.getElementById('partner-request-incoming-modal');
    const textEl = document.getElementById('partner-request-incoming-text');
    const acceptBtn = document.getElementById('partner-accept-btn');
    const declineBtn = document.getElementById('partner-decline-btn');
    if (!modal || !textEl || !acceptBtn || !declineBtn) return;

    playSound('deal');
    triggerHaptic('turn');

    incomingPartnerRequestFromSeat = data.fromSeat;
    textEl.innerHTML = `<b>${escapeHtml(data.fromName)}</b> (${escapeHtml(data.fromDir)}) wants to pair up with you on the same team!`;

    acceptBtn.onclick = () => {
        modal.style.display = 'none';
        incomingPartnerRequestFromSeat = -1;
        respondToPartnerRequest(data.fromSeat, true);
    };

    declineBtn.onclick = () => {
        modal.style.display = 'none';
        incomingPartnerRequestFromSeat = -1;
        respondToPartnerRequest(data.fromSeat, false);
    };

    modal.style.display = 'flex';
}

function closeIncomingPartnerModalIfAny(fromSeat) {
    if (fromSeat !== undefined && incomingPartnerRequestFromSeat !== -1 && incomingPartnerRequestFromSeat !== fromSeat) {
        return;
    }
    const modal = document.getElementById('partner-request-incoming-modal');
    if (modal) modal.style.display = 'none';
    incomingPartnerRequestFromSeat = -1;
}

function respondToPartnerRequest(fromSeat, accepted) {
    let msg = {
        type: 'PARTNER_RESPONSE',
        fromSeat: fromSeat,
        responderSeat: mySeat,
        responderName: playerCustomNames[mySeat] || (myNickname || ('Player ' + (mySeat + 1))),
        accepted: accepted
    };
    if (isHost) {
        handleHostPartnerResponse(msg);
    } else {
        sendNetMessage(msg);
    }
}

function showPartnerRejectedModal(responderName, responderSeat) {
    pendingPartnerRequestTarget = -1;
    let notice = document.getElementById('partner-pending-notice');
    if (notice) notice.style.display = 'none';

    const modal = document.getElementById('partner-rejected-modal');
    const textEl = document.getElementById('partner-rejected-text');
    const retryBtn = document.getElementById('partner-retry-btn');
    const askOtherBtn = document.getElementById('partner-ask-other-btn');
    if (!modal || !textEl) return;

    textEl.innerHTML = `<b>${escapeHtml(responderName)}</b> declined the partner change request.<br>Would you like to ask again, choose someone else, or continue?`;

    if (retryBtn) {
        retryBtn.onclick = () => {
            modal.style.display = 'none';
            sendPartnerRequest(responderSeat);
        };
    }
    if (askOtherBtn) {
        askOtherBtn.onclick = () => {
            modal.style.display = 'none';
            openPartnerChangeModal();
        };
    }

    modal.style.display = 'flex';
}

function closePartnerRejectedModal() {
    const modal = document.getElementById('partner-rejected-modal');
    if (modal) modal.style.display = 'none';
}

function handlePartnerResolvedLocal(data) {
    pendingPartnerRequestTarget = -1;
    let notice = document.getElementById('partner-pending-notice');
    if (notice) notice.style.display = 'none';

    incomingPartnerRequestFromSeat = -1;
    const incModal = document.getElementById('partner-request-incoming-modal');
    if (incModal) incModal.style.display = 'none';
    closePartnerChangeModal();
    closePartnerRejectedModal();

    if (mySeat === data.fromSeat || mySeat === data.responderSeat) {
        triggerHaptic('pair');
        if (typeof showGameToast === 'function') {
            showGameToast(`🎉 ${data.fromName} and ${data.responderName} are now teammates!`, 4000);
        }
    }
    renderLobbyRoster();
}

function handleHostPartnerRequest(data) {
    if (typeof game !== 'undefined' && game && game.phase && game.phase !== 'LOBBY') return;
    if (!isValidPlayerSeat(data.fromSeat) || !isValidPlayerSeat(data.toSeat) || data.fromSeat === data.toSeat) return;
    if (!humanSeats.includes(data.fromSeat) || !humanSeats.includes(data.toSeat)) return;

    const cleanData = {
        type: 'PARTNER_REQUEST',
        fromSeat: data.fromSeat,
        toSeat: data.toSeat,
        fromName: sanitizeDisplayName(playerCustomNames[data.fromSeat] || data.fromName, COMPASS_FULL[data.fromSeat]),
        fromDir: COMPASS_FULL[data.fromSeat]
    };
    pendingPartnerRequests[cleanData.toSeat] = cleanData.fromSeat;

    if (cleanData.toSeat === mySeat) {
        showIncomingPartnerRequestModal(cleanData);
    } else {
        for (let connId in clientConns) {
            let conn = clientConns[connId];
            if (conn && conn.seat === cleanData.toSeat) {
                safeSend(conn, cleanData);
                break;
            }
        }
    }
}

function handleHostCancelPartnerRequest(data) {
    if (!isValidPlayerSeat(data.fromSeat) || !isValidPlayerSeat(data.toSeat)) return;
    if (pendingPartnerRequests[data.toSeat] !== data.fromSeat) return;
    delete pendingPartnerRequests[data.toSeat];

    if (data.toSeat === mySeat) {
        closeIncomingPartnerModalIfAny(data.fromSeat);
    } else {
        for (let connId in clientConns) {
            let conn = clientConns[connId];
            if (conn && conn.seat === data.toSeat) {
                safeSend(conn, { type: 'CANCEL_PARTNER_REQUEST', fromSeat: data.fromSeat, toSeat: data.toSeat });
                break;
            }
        }
    }
}

function handleHostPartnerResponse(data) {
    if (typeof game !== 'undefined' && game && game.phase && game.phase !== 'LOBBY') return;
    let fromSeat = data.fromSeat;
    let responderSeat = data.responderSeat;
    if (!isValidPlayerSeat(fromSeat) || !isValidPlayerSeat(responderSeat) || fromSeat === responderSeat) return;
    if (pendingPartnerRequests[responderSeat] !== fromSeat) return;
    delete pendingPartnerRequests[responderSeat];

    let accepted = !!data.accepted;
    let responderName = sanitizeDisplayName(playerCustomNames[responderSeat] || data.responderName, COMPASS_FULL[responderSeat]);
    let fromName = sanitizeDisplayName(playerCustomNames[fromSeat], COMPASS_FULL[fromSeat]);

    if (accepted) {
        if (!humanSeats.includes(fromSeat) || !humanSeats.includes(responderSeat)) return;
        // Swap requester's current partner seat with the responder's seat
        let reqPartnerSeat = (fromSeat === 0) ? 2 : (fromSeat === 2 ? 0 : (fromSeat === 1 ? 3 : 1));
        if (reqPartnerSeat === responderSeat) return;
        pendingPartnerRequests = {};
        executeSeatSwap(reqPartnerSeat, responderSeat);

        let resolvedMsg = {
            type: 'PARTNER_RESOLVED',
            fromSeat: fromSeat,
            responderSeat: responderSeat,
            accepted: true,
            fromName: fromName,
            responderName: responderName
        };
        broadcastNetMessage(resolvedMsg);
        handlePartnerResolvedLocal(resolvedMsg);
    } else {
        let rejMsg = {
            type: 'PARTNER_REJECTED',
            fromSeat: fromSeat,
            responderSeat: responderSeat,
            responderName: responderName
        };
        if (fromSeat === mySeat) {
            showPartnerRejectedModal(responderName, responderSeat);
        } else {
            for (let connId in clientConns) {
                let conn = clientConns[connId];
                if (conn && conn.seat === fromSeat) {
                    safeSend(conn, rejMsg);
                    break;
                }
            }
        }
    }
}

function executeSeatSwap(seatA, seatB) {
    if (!isValidPlayerSeat(seatA) || !isValidPlayerSeat(seatB) || seatA === seatB) return;
    // 1. Swap in playerCustomNames
    let tmpName = playerCustomNames[seatA];
    playerCustomNames[seatA] = playerCustomNames[seatB];
    playerCustomNames[seatB] = tmpName;

    // 2. Swap in seatSessionTokens & seatPlayerIds
    let tmpTok = seatSessionTokens[seatA];
    seatSessionTokens[seatA] = seatSessionTokens[seatB];
    seatSessionTokens[seatB] = tmpTok;

    let tmpPid = seatPlayerIds[seatA];
    seatPlayerIds[seatA] = seatPlayerIds[seatB];
    seatPlayerIds[seatB] = tmpPid;

    // 3. Swap in autoPlaySeats & consecutiveTimeouts
    let tmpAuto = autoPlaySeats[seatA];
    autoPlaySeats[seatA] = autoPlaySeats[seatB];
    autoPlaySeats[seatB] = tmpAuto;

    let tmpTo = consecutiveTimeouts[seatA];
    consecutiveTimeouts[seatA] = consecutiveTimeouts[seatB];
    consecutiveTimeouts[seatB] = tmpTo;

    // 4. Swap in humanSeats
    let hasA = humanSeats.includes(seatA);
    let hasB = humanSeats.includes(seatB);
    humanSeats = humanSeats.filter(s => s !== seatA && s !== seatB);
    if (hasA) humanSeats.push(seatB);
    if (hasB) humanSeats.push(seatA);
    humanSeats.sort((a, b) => a - b);

    // 5. Update hostSeat if either seat is hostSeat
    if (hostSeat === seatA) hostSeat = seatB;
    else if (hostSeat === seatB) hostSeat = seatA;

    // 6. Update client connections
    for (let connId in clientConns) {
        let conn = clientConns[connId];
        if (!conn) continue;
        if (conn.seat === seatA) {
            conn.seat = seatB;
            safeSend(conn, { type: 'ASSIGN_SEAT', seat: seatB, playerNames: playerCustomNames, humanSeats: humanSeats, hostSeat: hostSeat, autoPlaySeats: autoPlaySeats });
        } else if (conn.seat === seatB) {
            conn.seat = seatA;
            safeSend(conn, { type: 'ASSIGN_SEAT', seat: seatA, playerNames: playerCustomNames, humanSeats: humanSeats, hostSeat: hostSeat, autoPlaySeats: autoPlaySeats });
        }
    }

    if (mySeat === seatA) mySeat = seatB;
    else if (mySeat === seatB) mySeat = seatA;

    broadcastNetMessage({ type: 'SYNC_LOBBY', humanSeats: humanSeats, playerNames: playerCustomNames, hostSeat: hostSeat });
    updateTopCompassBar();
    renderLobbyRoster();
}


function updateTopCompassBar() {
    if (typeof document === 'undefined') return;
    const bar = document.getElementById('compass-bar');
    if (!bar) return;
    bar.style.display = 'flex';
    const roleEl = document.getElementById('my-compass-role');
    const shareBtn = document.getElementById('share-icon-btn');
    const handoverBtn = document.getElementById('handover-icon-btn');
    const rosterEl = document.querySelector('.compass-roster');
    let t = (typeof I18N !== 'undefined' && typeof currentLang !== 'undefined' && I18N[currentLang]) ? I18N[currentLang] : {};

    let seatIdx = (typeof mySeat !== 'undefined') ? mySeat : 0;
    let compassList = (typeof COMPASS_FULL !== 'undefined') ? COMPASS_FULL : ["SOUTH", "EAST", "NORTH", "WEST"];
    let compassShortList = (typeof COMPASS_SHORT !== 'undefined') ? COMPASS_SHORT : ["S", "E", "N", "W"];
    let dir = compassList[seatIdx] || 'SOUTH';
    let dirName = (typeof currentLang !== 'undefined' && currentLang === 'hi') ? (t.dirs && t.dirs[dir] ? t.dirs[dir] : dir) : dir;
    let dirShort = compassShortList[seatIdx] || 'S';
    let teamNum = (seatIdx === 0 || seatIdx === 2) ? 1 : 2;
    let selfName = (typeof myNickname !== 'undefined' && myNickname) ? myNickname : ((typeof currentLang !== 'undefined' && currentLang === 'hi') ? 'आप' : 'Player 1');

    if (handoverBtn) {
        if (typeof gameMode !== 'undefined' && gameMode === 'multi' && seatIdx !== 99 && seatIdx >= 0 && seatIdx < 4) {
            handoverBtn.style.display = 'inline-flex';
        } else {
            handoverBtn.style.display = 'none';
        }
    }

    if (gameMode === 'multi' && assigned && isValidPlayerSeat(seatIdx) && currentRoom) {
        saveActiveSeatSession(currentRoom, seatIdx);
    }

    const multi = gameMode === 'multi';
    if (shareBtn) shareBtn.style.display = multi ? 'inline-flex' : 'none';
    if (roleEl) {
        const watching = seatIdx === 99;
        const label = watching ? (currentLang === 'hi' ? 'दर्शक' : 'Watching') : selfName;
        roleEl.innerHTML = `<b>${watching ? '♠' : dirShort}</b><span>${escapeHtml(label)}</span>`;
        roleEl.title = watching ? label : `${label} · ${dirName} · Team ${teamNum}`;
    }
    if (rosterEl) {
        rosterEl.textContent = multi ? `${currentRoom}  ·  ${humanSeats.length} / 4` : 'Twenty-Eight';
        rosterEl.classList.toggle('online', multi);
    }
}

function resetServerLobby() {
    if (isHost) {
        broadcastNetMessage({type: 'RESET_LOBBY'});
    }
    location.reload();
}

function sendNetMessage(msgObj) {
    if (!isHost && hostConn) {
        if (!safeSend(hostConn, msgObj) && peer) connectionFailed(peer, false);
    } else if (isHost) {
        handleIncomingNetworkMessage(null, msgObj);
    }
}

function broadcastNetMessage(msgObj) {
    const payload = JSON.stringify(msgObj);
    if (isHost) {
        for (let connId in clientConns) {
            let conn = clientConns[connId];
            if (conn) {
                try { conn.send(payload); } catch(e) {}
            }
        }
    }
}

function joinNetworkGame(selectedMode, forceRole = null) {
    const roomInput = document.getElementById('room-code-input');
    const hi = currentLang === 'hi';
    const error = document.getElementById('join-error');
    error.hidden = true;
    if (forceRole === 'CLIENT' && !/^[a-z0-9]{1,8}$/i.test(roomInput.value.trim())) {
        roomInput.setCustomValidity(hi ? 'रूम कोड डालें' : 'Enter a room code using letters and numbers.');
        roomInput.reportValidity();
        roomInput.oninput = () => roomInput.setCustomValidity('');
        return;
    }
    if (typeof Peer === 'undefined' || navigator.onLine === false) {
        error.textContent = hi ? 'ऑनलाइन खेलने के लिए इंटरनेट से जुड़ें और पेज फिर खोलें।' : 'Multiplayer needs a connection. Check your internet and reload, or play against AI.';
        error.hidden = false;
        error.scrollIntoView({block:'nearest'});
        return;
    }
    retries = 0;
    gameMode = 'multi';
    const watch = selectedMode === 'BOARD' || document.getElementById('watch-room').checked;
    viewMode = forceRole !== 'HOST' && watch && !window._pendingTakeover ? 'BOARD' : 'FULL';

    const nameEl = document.getElementById('player-name-input');
    const roomEl = document.getElementById('room-code-input');
    const menuSections = document.getElementById('menu-sections');
    const lobbyStatus = document.getElementById('lobby-status');
    const compassBar = document.getElementById('compass-bar');

    myNickname = sanitizeDisplayName(nameEl ? nameEl.value : '', "Player" + Math.floor(Math.random()*90+10));
    let roomIn = roomEl ? roomEl.value.trim().toUpperCase() : '';
    if (!roomIn || forceRole === 'HOST') {
        roomIn = generateRandomRoom();
        if (roomEl) roomEl.value = roomIn;
    }
    currentRoom = getCleanRoomId(roomIn);

    if (menuSections) menuSections.style.display = 'none';
    if (lobbyStatus) {
        lobbyStatus.style.display = 'block';
        lobbyStatus.innerHTML = `Connecting to Royal Room <b style="color:var(--gold-bright)">${escapeHtml(currentRoom)}</b>...`;
    }
    if (compassBar) compassBar.style.display = 'none';

    if (forceRole === 'HOST') {
        becomeRoomHost();
    } else if (forceRole === 'CLIENT') {
        connectAsClient();
    } else {
        // Auto-detect role: If URL had a room query parameter, join as client; else try claiming host
        if (getRoomParamFromUrl()) {
            connectAsClient();
        } else {
            tryClaimHostThenClient();
        }
    }
}

function tryClaimHostThenClient() {
    clearReconnectTimer();
    const hostPeerId = `royal28-room-${currentRoom}-host`;
    const lobbyStatus = document.getElementById('lobby-status');
    if (lobbyStatus) {
        lobbyStatus.innerHTML = `Setting up Royal Room <b style="color:var(--gold-bright)">${escapeHtml(currentRoom)}</b>...`;
    }

    if (peer) {
        try { peer.destroy(); } catch(e) {}
    }

    const currentPeer = new Peer(hostPeerId, {
        debug: 1,
        config: {
            iceServers: [
                { urls: 'stun:stun.cloudflare.com:3478' },
                { urls: 'stun:global.stun.twilio.com:3478'}, { urls: 'stun:stun.services.mozilla.com:3478' }
            ]
        }
    });
    peer = currentPeer;

    let claimedAsHost = false;

    currentPeer.on('open', (id) => {
        if (peer !== currentPeer) return;
        claimedAsHost = true;
        setupHostRole();
    });

    currentPeer.on('error', (err) => {
        if (peer !== currentPeer) return;
        if (!claimedAsHost) {
            try { currentPeer.destroy(); } catch(e) {}
            if (peer === currentPeer) peer = null;
            connectAsClient();
        }
    });
}

function connectAsClient() {
    clearReconnectTimer();
    if (!currentRoom) return;
    const hostPeerId = `royal28-room-${currentRoom}-host`;
    const myClientPeerId = `royal28-room-${currentRoom}-c-${myClientId}`;
    resetConnection();
    isHost = false;
    connectionPanel((currentLang === 'hi' ? 'जुड़ रहे हैं' : retries ? 'Reconnecting' : 'Joining room') + ' · ' + currentRoom + '…');

    const currentPeer = new Peer(myClientPeerId, {
        debug: 1,
        config: {
            iceServers: [
                { urls: 'stun:stun.cloudflare.com:3478' },
                { urls: 'stun:global.stun.twilio.com:3478'}, { urls: 'stun:stun.services.mozilla.com:3478' }
            ]
        }
    });
    peer = currentPeer;
    waitForSeat(currentPeer, false);

    currentPeer.on('open', (id) => {
        if (peer !== currentPeer || hostConn) return;
        const currentConn = currentPeer.connect(hostPeerId, { reliable: true });
        hostConn = currentConn;

        currentConn.on('open', () => {
            if (peer !== currentPeer || hostConn !== currentConn) return;
            isHost = false;
            connectionPanel(currentLang === 'hi' ? 'सीट ले रहे हैं…' : 'Requesting a seat…');
            if (viewMode === 'BOARD') {
                safeSend(currentConn, { type: 'JOIN_BOARD', name: myNickname, clientId: myClientId });
            } else {
                let takeover = (typeof window !== 'undefined') ? window._pendingTakeover : null;
                if (takeover && takeover.token) {
                    safeSend(currentConn, {
                        type: 'JOIN_PLAYER',
                        name: myNickname,
                        clientId: myClientId,
                        token: takeover.token,
                        replacementToken: getOrCreateSessionToken(currentRoom).token,
                        playerId: getOrCreatePlayerId(),
                        takeoverSeat: takeover.seat,
                        isHandover: true
                    });

                } else {
                    let sess = getOrCreateSessionToken(currentRoom);
                    safeSend(currentConn, {
                        type: 'JOIN_PLAYER',
                        name: myNickname,
                        clientId: myClientId,
                        token: sess.token,
                        playerId: sess.playerId
                    });
                }
            }
        });

        currentConn.on('data', (raw) => {
            if (peer !== currentPeer || hostConn !== currentConn) return;
            try {
                let data = (typeof raw === 'string') ? JSON.parse(raw) : raw;
                handleIncomingNetworkMessage(currentConn, data);
            } catch(e) {}
        });

        const lost = () => connectionFailed(currentPeer, false);
        currentConn.on('close', lost);
        currentConn.on('error', lost);
    });

    currentPeer.on('error', err => {
        if (peer !== currentPeer || (assigned && hostConn?.open && !currentPeer.destroyed)) return;
        connectionFailed(currentPeer, false, err.type === 'peer-unavailable');
    });
}

function becomeRoomHost() {
    resetConnection();
    connectionPanel((currentLang === 'hi' ? 'रूम बन रहा है' : 'Creating room') + ' · ' + currentRoom + '…');
    if (!currentRoom) return;
    const hostPeerId = `royal28-room-${currentRoom}-host`;
    const currentPeer = new Peer(hostPeerId, {
        debug: 1,
        config: {
            iceServers: [
                { urls: 'stun:stun.cloudflare.com:3478' },
                { urls: 'stun:global.stun.twilio.com:3478'}, { urls: 'stun:stun.services.mozilla.com:3478' }
            ]
        }
    });
    peer = currentPeer;
    waitForSeat(currentPeer, true);
    currentPeer.on('open', () => {
        if (peer !== currentPeer) return;
        if (!assigned) setupHostRole();
        else connectionReady();
    });
    currentPeer.on('disconnected', () => {
        if (peer !== currentPeer || !assigned || currentPeer.destroyed) return;
        const status = document.getElementById('connection-notice');
        status.textContent = 'Restoring room invites…';
        status.hidden = false;
        try { currentPeer.reconnect(); } catch {}
    });
    currentPeer.on('error', () => {
        // Losing signaling must never demote a live host or discard its table.
        if (peer === currentPeer && !assigned) connectionFailed(currentPeer, true);
    });
}

function setupHostRole() {
    connectionReady();
    isHost = true;
    mySeat = (viewMode === 'BOARD') ? 99 : 0;
    hostSeat = mySeat;
    clientConns = {};
    pendingPartnerRequests = {};

    let sess = getOrCreateSessionToken(currentRoom);
    if (mySeat === 0) {
        humanSeats = [0];
        playerCustomNames[0] = myNickname;
        seatSessionTokens[0] = sess.token;
        seatPlayerIds[0] = sess.playerId;
    } else {
        humanSeats = [];
    }

    updateTopCompassBar();
    const hostControls = document.getElementById('host-controls');
    if (hostControls) hostControls.style.display = 'flex';
    renderLobbyRoster();

    // Heartbeat: continuously synchronizes active match state to all connected peers (including ROUND_OVER)
    if (stateHeartbeatTimer) clearInterval(stateHeartbeatTimer);
    stateHeartbeatTimer = setInterval(() => {
        if (isHost && typeof game !== 'undefined' && game && game.phase && game.phase !== 'LOBBY' && typeof ui !== 'undefined' && ui) {
            ui.broadcastGameState();
        }
    }, 1000);

    const activePeer = peer;
    if (!activePeer) return;
    activePeer.on('connection', (conn) => {
        if (peer !== activePeer) return;
        clientConns[conn.peer] = conn;

        conn.on('data', (raw) => {
            if (peer !== activePeer || clientConns[conn.peer] !== conn) return;
            try {
                let data = (typeof raw === 'string') ? JSON.parse(raw) : raw;
                handleHostProcessMessage(conn, data);
            } catch(e) {}
        });

        conn.on('close', () => {
            if (peer !== activePeer) return;
            if (clientConns[conn.peer] !== conn) return;
            delete clientConns[conn.peer];
            const seat = conn.seat;
            if (isValidPlayerSeat(seat)) {
                // Ignore stale close events if another live connection already owns this seat
                let seatStillConnected = false;
                for (let cId in clientConns) {
                    if (clientConns[cId] && clientConns[cId].seat === seat) {
                        seatStillConnected = true;
                        break;
                    }
                }
                if (seatStillConnected || (isHost && mySeat === seat)) {
                    return;
                }

                if (!game || !game.phase || game.phase === 'LOBBY') {
                    // Pre-game lobby: remove seat assignment and cancel pending swaps for this seat
                    clearPartnerRequestsForSeat(seat);
                    let idx = humanSeats.indexOf(seat);
                    if (idx !== -1) humanSeats.splice(idx, 1);
                    playerCustomNames[seat] = COMPASS_FULL[seat];
                    broadcastNetMessage({ type: 'SYNC_LOBBY', humanSeats: humanSeats, playerNames: playerCustomNames, hostSeat: hostSeat });
                    updateTopCompassBar();
                    renderLobbyRoster();
                } else {
                    // In-game: player temporarily disconnected or locked screen!
                    // Put them into AI Auto-Sub immediately so the match continues smoothly
                    autoPlaySeats[seat] = true;
                    if (typeof ui !== 'undefined' && ui) {
                        ui.renderLog(`⚠️ ${playerCustomNames[seat]} disconnected. AI Auto-Sub active.`);
                    }
                    broadcastNetMessage({ type: 'SEAT_TAKEOVER', seat: seat, autoPlay: true });

                    // If it is currently their turn, trigger an immediate auto-move with local bot
                    if (game.currentTurn === seat && typeof ui !== 'undefined' && ui && !ui.animatingTrick) {
                        setTimeout(() => {
                            if (isHost && game && game.currentTurn === seat && autoPlaySeats[seat] && typeof ui !== 'undefined' && ui && !ui.animatingTrick) {
                                ui.executeAFKTimeoutMove(seat);
                            }
                        }, 3500);
                    }
                }
            }
        });
    });
}

function handleHostProcessMessage(conn, data) {
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
    if (data.type === 'JOIN_PLAYER') {
        if (!conn || conn.seat !== undefined) return;
        let seat = -1;
        let isReconnect = false;
        let isTakeover = !!data.isHandover;
        const cleanName = sanitizeDisplayName(data.name, '');

        // 1. Handover Takeover via QR code
        if (isTakeover && data.takeoverSeat !== undefined && typeof data.token === 'string' && data.token.length > 0) {
            let tSeat = parseInt(data.takeoverSeat, 10);
            if (isValidPlayerSeat(tSeat) && seatSessionTokens[tSeat] && seatSessionTokens[tSeat] === data.token) {
                seat = tSeat;
                isReconnect = true;
                let oldName = playerCustomNames[seat];
                playerCustomNames[seat] = cleanName || ("P" + (seat + 1));
                autoPlaySeats[seat] = false;
                consecutiveTimeouts[seat] = 0;

                if (isHost && seat === mySeat) {
                    mySeat = hostSeat = 99;
                    viewMode = 'BOARD';
                    document.getElementById('handover-modal').style.display = 'none';
                    ui.updatePlayerNames();
                    ui.gameLoop();
                    connectionPanel('Seat transferred. Keep this tab open to host the match.');
                    setTimeout(() => { document.getElementById('connection-notice').hidden = true; }, 5000);
                }
                seatPlayerIds[seat] = null;
                if (typeof data.replacementToken === 'string' && data.replacementToken.length > 0 && data.replacementToken.length <= 128) {
                    data.token = data.replacementToken;
                }
                // Notify previous connection if still open
                for (let cId in clientConns) {
                    let c = clientConns[cId];
                    if (c && c.seat === seat && c !== conn) {
                        safeSend(c, { type: 'HANDOVER_COMPLETE', newPlayerName: playerCustomNames[seat] });
                        c.seat = 99; // Demote old connection to spectator
                    }
                }
                if (typeof ui !== 'undefined' && ui) {
                    ui.renderLog(`📲 ${playerCustomNames[seat]} took over seat ${COMPASS_FULL[seat]} from ${oldName}!`);
                }
                if (typeof showGameToast === 'function') {
                    showGameToast(`📲 ${playerCustomNames[seat]} took over seat ${COMPASS_FULL[seat]}!`, 4000);
                }
            }
        }

        if (isTakeover && seat === -1) {
            safeSend(conn, {type:'HANDOVER_EXPIRED'});
            return;
        }

        // 2. Check for reconnecting player with matching token or playerId
        if (seat === -1 && ((typeof data.token === 'string' && data.token.length > 0) || (typeof data.playerId === 'string' && data.playerId.length > 0))) {
            for (let s = 0; s < 4; s++) {
                const tokMatch = (typeof data.token === 'string' && data.token.length > 0 && seatSessionTokens[s] && seatSessionTokens[s] === data.token);
                const pidMatch = (typeof data.playerId === 'string' && data.playerId.length > 0 && seatPlayerIds[s] && seatPlayerIds[s] === data.playerId);
                if (tokMatch || pidMatch) {
                    // Don't hijack host's active seat
                    if (isHost && mySeat === s) continue;
                    seat = s;
                    isReconnect = true;
                    autoPlaySeats[seat] = false;
                    consecutiveTimeouts[seat] = 0;
                    if (cleanName) playerCustomNames[seat] = cleanName;
                    // Detach any stale prior connection for this seat so its late close event can't clobber this reconnect
                    for (let cId in clientConns) {
                        let c = clientConns[cId];
                        if (c && c.seat === seat && c !== conn) {
                            c.seat = undefined;
                        }
                    }
                    break;
                }
            }
        }

        // 3. Fresh joiner: find preferred seat
        if (seat === -1) {
            const preferred = [0, 2, 1, 3];
            for (let s of preferred) {
                if (!humanSeats.includes(s) && (s !== 0 || !isHost || mySeat === 99)) {
                    seat = s; break;
                }
            }
        }

        if (seat !== -1) {
            conn.seat = seat;
            conn.clientId = data.clientId;
            if (typeof data.token === 'string' && data.token.length > 0 && data.token.length <= 128) seatSessionTokens[seat] = data.token;
            if (typeof data.playerId === 'string' && data.playerId.length > 0 && data.playerId.length <= 128) seatPlayerIds[seat] = data.playerId;
            if (!humanSeats.includes(seat)) humanSeats.push(seat);
            if (!isTakeover) playerCustomNames[seat] = cleanName || ("P" + (seat+1));

            safeSend(conn, {
                type: 'ASSIGN_SEAT',
                seat: seat,
                playerNames: playerCustomNames,
                humanSeats: humanSeats,
                isReconnect: isReconnect,
                hostSeat: hostSeat,
                autoPlaySeats: autoPlaySeats
            });
            broadcastNetMessage({ type: 'SYNC_LOBBY', humanSeats: humanSeats, playerNames: playerCustomNames, hostSeat: hostSeat });
            updateTopCompassBar();
            renderLobbyRoster();

            if (typeof game !== 'undefined' && game && game.phase && game.phase !== 'LOBBY') {
                safeSend(conn, {
                    type: 'START_GAME',
                    humanSeats: humanSeats,
                    playerNames: playerCustomNames,
                    speedMultiplier: (typeof window !== 'undefined' && window.GAME_SPEED_MULTIPLIER) || 1.0,
                    hostSeat: hostSeat
                });
                safeSend(conn, {
                    type: 'STATE_UPDATE',
                    target: seat,
                    state: game.exportStateForClient(seat)
                });
                safeSend(conn, {
                    type: 'SEAT_TAKEOVER',
                    seat: seat,
                    autoPlay: !!autoPlaySeats[seat]
                });
                if (typeof ui !== 'undefined' && ui) {
                    ui.updatePlayerNames();
                    ui.renderLog(`🔄 ${playerCustomNames[seat]} ${isReconnect ? 'reconnected to' : 'joined'} seat ${COMPASS_FULL[seat]}!`);
                }
            }
        } else {
            safeSend(conn, { type: 'FULL_LOBBY' });
        }
    }
    else if (data.type === 'LEAVE_TO_AI') {
        const authSeat = conn ? conn.seat : mySeat;
        if (isValidPlayerSeat(authSeat) && data.seat === authSeat) {
            autoPlaySeats[authSeat] = true;
            if (typeof ui !== 'undefined' && ui) {
                ui.renderLog(`🤖 ${playerCustomNames[authSeat]} left. AI Auto-Sub active.`);
            }
            broadcastNetMessage({ type: 'SEAT_TAKEOVER', seat: authSeat, autoPlay: true });
            if (typeof game !== 'undefined' && game && game.currentTurn === authSeat && typeof ui !== 'undefined' && ui && !ui.animatingTrick) {
                setTimeout(() => {
                    if (isHost && game && game.currentTurn === authSeat && autoPlaySeats[authSeat] && typeof ui !== 'undefined' && ui && !ui.animatingTrick) {
                        ui.executeAFKTimeoutMove(authSeat);
                    }
                }, 800);
            }
        }
    }
    else if (data.type === 'SEAT_TAKEOVER') {
        const authSeat = conn ? conn.seat : mySeat;
        if (isValidPlayerSeat(authSeat) && data.seat === authSeat) {
            const autoFlag = !!data.autoPlay;
            autoPlaySeats[authSeat] = autoFlag;
            if (!autoFlag) consecutiveTimeouts[authSeat] = 0;
            broadcastNetMessage({ type: 'SEAT_TAKEOVER', seat: authSeat, autoPlay: autoFlag });
        }
    }
    else if (data.type === 'PARTNER_REQUEST') {
        if (!conn || (isValidPlayerSeat(conn.seat) && data.fromSeat === conn.seat)) {
            handleHostPartnerRequest(data);
        }
    }
    else if (data.type === 'CANCEL_PARTNER_REQUEST') {
        if (!conn || (isValidPlayerSeat(conn.seat) && data.fromSeat === conn.seat)) {
            handleHostCancelPartnerRequest(data);
        }
    }
    else if (data.type === 'PARTNER_RESPONSE') {
        if (!conn || (isValidPlayerSeat(conn.seat) && data.responderSeat === conn.seat)) {
            handleHostPartnerResponse(data);
        }
    }
    else if (data.type === 'CHOOSE_PARTNER') {
        if (isHost && (!game || !game.phase || game.phase === 'LOBBY')) {
            const authSeat = conn ? conn.seat : mySeat;
            const fromSeat = data.fromSeat;
            const targetSeat = data.targetSeat;
            if (isValidPlayerSeat(authSeat) && fromSeat === authSeat && isValidPlayerSeat(targetSeat) && targetSeat !== fromSeat && humanSeats.includes(targetSeat)) {
                let fromPartnerSeat = (fromSeat === 0) ? 2 : (fromSeat === 2 ? 0 : (fromSeat === 1 ? 3 : 1));
                if (fromPartnerSeat !== targetSeat) {
                    executeSeatSwap(fromPartnerSeat, targetSeat);
                }
            }
        }
    }
    else if (data.type === 'CLAIM_SEAT') {
        const authSeat = conn ? conn.seat : mySeat;
        if (isHost && isValidPlayerSeat(authSeat) && data.player === authSeat) {
            autoPlaySeats[authSeat] = false;
            consecutiveTimeouts[authSeat] = 0;
            if (typeof ui !== 'undefined' && ui) {
                ui.renderLog(`👋 ${playerCustomNames[authSeat]} resumed manual control!`);
            }
            broadcastNetMessage({ type: 'SEAT_TAKEOVER', seat: authSeat, autoPlay: false });
        }
    }
    else if (data.type === 'JOIN_BOARD') {
        if (!conn || conn.seat !== undefined) return;
        conn.seat = 99;
        conn.clientId = data.clientId;
        safeSend(conn, { type: 'ASSIGN_BOARD', playerNames: playerCustomNames, humanSeats: humanSeats, hostSeat: hostSeat });
        safeSend(conn, { type: 'SYNC_LOBBY', humanSeats: humanSeats, playerNames: playerCustomNames, hostSeat: hostSeat });
        if (typeof game !== 'undefined' && game && game.phase && game.phase !== 'LOBBY') {
            safeSend(conn, { type: 'START_GAME', humanSeats: humanSeats, playerNames: playerCustomNames, speedMultiplier: (typeof window !== 'undefined' && window.GAME_SPEED_MULTIPLIER) || 1.0, hostSeat: hostSeat });
            safeSend(conn, { type: 'STATE_UPDATE', target: 99, state: game.exportStateForClient(99) });
        }
    }
    else if (data.type === 'REQUEST_STATE') {
        // Strictly trust only the host-assigned conn.seat; never fall back to untrusted data.seat
        if (conn && conn.seat !== undefined && conn.seat !== null && typeof game !== 'undefined' && game) {
            safeSend(conn, { type: 'STATE_UPDATE', target: conn.seat, state: game.exportStateForClient(conn.seat) });
        }
    }
    else if (
        data.type === 'SUBMIT_BID' ||
        data.type === 'SET_TRUMP' ||
        data.type === 'DECLARE_PAIR' ||
        data.type === 'PLAY_CARD' ||
        data.type === 'REVEAL_TRUMP' ||
        data.type === 'RESHUFFLE_REQUEST'
    ) {
        handleIncomingNetworkMessage(conn, data);
    }
}

function handleIncomingNetworkMessage(sourceConn, data) {
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
    if (data.type === 'ASSIGN_SEAT' && (!isHost || !sourceConn)) {
        if (!isValidPlayerSeat(data.seat)) return;
        connectionReady();
        window._pendingTakeover = null;
        mySeat = data.seat;
        if (sourceConn) isHost = false;
        if (data.hostSeat !== undefined) hostSeat = data.hostSeat;
        if (Array.isArray(data.humanSeats)) humanSeats = data.humanSeats.slice();
        else if (!humanSeats.includes(mySeat)) humanSeats.push(mySeat);
        if (Array.isArray(data.playerNames)) playerCustomNames = data.playerNames.slice(0, 4);
        if (Array.isArray(data.autoPlaySeats)) autoPlaySeats = data.autoPlaySeats.slice(0, 4);
        updateTopCompassBar();
        renderLobbyRoster();
        const hostCtrl = document.getElementById('host-controls');
        if (hostCtrl && isHost) {
            hostCtrl.style.display = 'flex';
        }
    }
    else if (data.type === 'ASSIGN_BOARD' && (!isHost || !sourceConn)) {
        connectionReady();
        mySeat = 99; isHost = false;
        if (data.hostSeat !== undefined) hostSeat = data.hostSeat;
        if (Array.isArray(data.humanSeats)) humanSeats = data.humanSeats.slice();
        if (Array.isArray(data.playerNames)) playerCustomNames = data.playerNames.slice(0, 4);
        updateTopCompassBar();
        renderLobbyRoster();
    }
    else if (data.type === 'FULL_LOBBY' && !isHost) {
        clearTimeout(handshakeTimer);
        const hi = currentLang === 'hi';
        connectionPanel(hi ? 'सभी सीटें भर गई हैं।' : 'All four seats are taken.', () => {
            viewMode = 'BOARD';
            connectAsClient();
        }, hi ? 'खेल देखें' : 'Watch match');
    }
    else if (data.type === 'SYNC_LOBBY' && (!isHost || !sourceConn)) {
        if (!assigned && sourceConn) return;
        if (Array.isArray(data.humanSeats)) humanSeats = data.humanSeats.slice();
        if (data.hostSeat !== undefined) hostSeat = data.hostSeat;
        if (Array.isArray(data.playerNames)) playerCustomNames = data.playerNames.slice(0, 4);
        updateTopCompassBar();
        renderLobbyRoster();
        if (game?.phase && game.phase !== 'LOBBY') ui?.updatePlayerNames();
    }
    else if (data.type === 'SPEED_SYNC' && (!isHost || !sourceConn)) {
        if (isValidSpeedMultiplier(data.speedMultiplier)) {
            window.GAME_SPEED_MULTIPLIER = data.speedMultiplier;
            updateTableSpeedUI();
        }
    }
    else if (data.type === 'PARTNER_REQUEST' && (!isHost || !sourceConn)) {
        if (data.toSeat === mySeat && isValidPlayerSeat(data.fromSeat)) {
            showIncomingPartnerRequestModal(data);
        }
    }
    else if (data.type === 'CANCEL_PARTNER_REQUEST' && (!isHost || !sourceConn)) {
        if (data.toSeat === mySeat) {
            closeIncomingPartnerModalIfAny(data.fromSeat);
        }
    }
    else if (data.type === 'PARTNER_RESOLVED' && (!isHost || !sourceConn)) {
        handlePartnerResolvedLocal(data);
    }
    else if (data.type === 'PARTNER_REJECTED' && (!isHost || !sourceConn)) {
        if (data.fromSeat === mySeat) {
            showPartnerRejectedModal(data.responderName, data.responderSeat);
        }
    }
    else if (data.type === 'HANDOVER_EXPIRED' && !isHost) {
        clearTimeout(handshakeTimer);
        window._pendingTakeover = null;
        connectionPanel('That handover link has expired. Ask for a new link.');
    }
    else if (data.type === 'HANDOVER_COMPLETE' && (!isHost || !sourceConn)) {
        const statusMsg = document.getElementById('handover-status-msg');
        if (statusMsg) {
            statusMsg.style.display = 'block';
            statusMsg.innerHTML = `✅ <b>${escapeHtml(data.newPlayerName)}</b> has taken over your seat! You can now safely close this window.`;
        }
        if (typeof showGameToast === 'function') {
            showGameToast(`✅ Handed over seat to ${data.newPlayerName}!`, 5000);
        }
        clearActiveSeatSession(currentRoom);
        mySeat = 99;
        viewMode = 'BOARD';
        lastSnapshot = '';
        ui.updatePlayerNames();
        ui.renderStaticBoard();
        sendNetMessage({type:'REQUEST_STATE'});
        updateTopCompassBar();
    }
    else if (data.type === 'SEAT_TAKEOVER' && (!isHost || !sourceConn)) {
        if (!isValidPlayerSeat(data.seat)) return;
        autoPlaySeats[data.seat] = !!data.autoPlay;
        if (data.seat === mySeat) {
            const banner = document.getElementById('afk-resume-banner');
            if (banner) banner.style.display = data.autoPlay ? 'flex' : 'none';
            if (data.autoPlay) triggerHaptic('turn');
        }
    }
    else if (data.type === 'START_GAME' && (!isHost || !sourceConn)) {
        if (!assigned && sourceConn) return;
        ui.lastStateUpdateTime = Date.now();
        closePartnerChangeModal();
        closeIncomingPartnerModalIfAny();
        closePartnerRejectedModal();
        if (Array.isArray(data.humanSeats)) humanSeats = data.humanSeats.slice();
        if (data.hostSeat !== undefined) hostSeat = data.hostSeat;
        if (Array.isArray(data.playerNames)) playerCustomNames = data.playerNames.slice(0, 4);
        if (isValidSpeedMultiplier(data.speedMultiplier)) {
            window.GAME_SPEED_MULTIPLIER = data.speedMultiplier;
            updateTableSpeedUI();
        }
        const startScreen = document.getElementById('start-screen');
        if (startScreen) startScreen.style.display = 'none';
        if (typeof ui !== 'undefined' && ui) {
            ui.updatePlayerNames();
            ui.renderLog("🎮 Match Started!");
        }
        updateTopCompassBar();
        if (!isHost) {
            sendNetMessage({ type: 'REQUEST_STATE', seat: mySeat });
        } else if (typeof game !== 'undefined' && game && typeof ui !== 'undefined' && ui) {
            game.startRound();
            ui.gameLoop();
        }
    }
    else if (data.type === 'NEW_ROUND_RESET' && (!isHost || !sourceConn)) {
        const endModal = document.getElementById('end-modal');
        if (endModal) endModal.style.display = 'none';
        const logDrawer = document.getElementById('log-drawer');
        if (logDrawer) logDrawer.innerHTML = '';
        if (typeof ui !== 'undefined' && ui) {
            ui.uiTrumpRevealed = false;
            ui.animatingTrick = false;
            ui.clearTrickWinnerHalo();
        }
        const vault = document.getElementById('secret-trump-vault'); if (vault) vault.style.display = 'none';
        const watermark = document.getElementById('lead-suit-watermark'); if (watermark) { watermark.className = ''; watermark.innerHTML = ''; }
    }
    else if (data.type === 'STATE_UPDATE') {
        if (!isHost && (data.target === mySeat || data.target === 'ALL' || mySeat === 99)) {
            if (!assigned && sourceConn) return;
            if (data.state && typeof data.state === 'object' && typeof data.state.phase === 'string') {
                if (typeof game === 'undefined' || !game || typeof ui === 'undefined' || !ui) return;
                try {
                    ui.lastStateUpdateTime = Date.now();
                    // A heartbeat should not rebuild a hand mid-drag or reset an open bid range.
                    const snapshot = JSON.stringify(data.state);
                    if (snapshot === lastSnapshot && !uiLocked && data.state.phase === game.phase) return;
                    // Round Regression Guard: Ignore stale packets from an earlier round
                    if (data.state.roundId !== undefined && game.roundId !== undefined && data.state.roundId < game.roundId) {
                        return;
                    }
                    // Sequence Guard: Discard stale out-of-order packets for the same round
                    if (data.state.roundId !== undefined && data.state.roundId === game.roundId) {
                        if (data.state.stateSeq !== undefined && game.lastReceivedStateSeq !== undefined && data.state.stateSeq < game.lastReceivedStateSeq) {
                            return; // Stale update arrived out of order
                        }
                    }
                    if (data.state.stateSeq !== undefined) {
                        game.lastReceivedStateSeq = data.state.stateSeq;
                    }
                    if (isValidSpeedMultiplier(data.state.speedMultiplier)) {
                        window.GAME_SPEED_MULTIPLIER = data.state.speedMultiplier;
                        updateTableSpeedUI();
                    }
                    let isNewRound = (data.state.roundId !== undefined && (game.roundId === undefined || data.state.roundId > game.roundId));
                    let masterTricks = data.state.roundTricksCount !== undefined ? data.state.roundTricksCount : 0;
                    let localTricks = (game.roundTricks || []).length;
                    let isSeverelyBehind = (masterTricks > localTricks + 1);

                    // If a new round started or client is >1 trick behind, force clear any frozen animations immediately
                    if (isNewRound || isSeverelyBehind) {
                        ui.clearActiveTrickAnimation();
                        ui.clearActiveDealAnimation();
                        ui.animatingTrick = false;
                        ui.animatingReveal = false;
                        ui.dealingAnimationActive = false;
                        ui.isDealingState = false;
                        uiLocked = false;
                        ui.pendingMasterState = null;
                    }

                    if (ui.animatingTrick || ui.animatingReveal || ui.dealingAnimationActive) {
                        if (ui.animatingTrick && data.state.phase === 'TRICK_OVER') {
                            if (masterTricks <= localTricks && (!data.state.trickCards || data.state.trickCards.length === 0)) {
                                return; // Drop only stale TRICK_OVER for the trick already resolving
                            }
                        }
                        ui.pendingMasterState = data.state;
                        return;
                    }
                    ui.pendingMasterState = null;
                    game.syncFromMasterState(data.state);
                    ui.updatePlayerNames();
                    ui.gameLoop();
                    lastSnapshot = snapshot;
                } catch (netSyncErr) {
                    console.warn("Failed to sync state from master:", netSyncErr);
                }
            }
        }
    }
    else if (data.type === 'UI_EVENT' && !isHost) {
        if (typeof ui === 'undefined' || !ui) return;
        if (data.log) ui.renderLog(data.log);
        if (data.bidEvent) ui.handleRemoteBidUI(data.bidEvent.pIndex, data.bidEvent.val, data.bidEvent.won);
        if (data.pairEvent) {
            ui.playRoyalPairAnimation(data.pairEvent.player, () => {
                ui.syncTable();
                ui.renderStaticBoard();
            });
        }
    }
    else if (data.type === 'RESET_LOBBY' && !isHost) {
        clearActiveSeatSession(currentRoom);
        location.reload();
    }
    else if (isHost) {
        if (typeof game === 'undefined' || !game || typeof ui === 'undefined' || !ui) return;
        const senderSeat = sourceConn ? sourceConn.seat : mySeat;

        if (data.type === 'SUBMIT_BID') {
            if (!isValidPlayerSeat(data.player) || (sourceConn && senderSeat !== data.player)) return;
            consecutiveTimeouts[data.player] = 0;
            game.submitBid(data.player, data.val);
            ui.gameLoop();
        }
        else if (data.type === 'SET_TRUMP') {
            if (!VALID_SUITS.includes(data.suit)) return;
            if (sourceConn && (!isValidPlayerSeat(senderSeat) || senderSeat !== game.highestBidder)) return;
            const targetPlayer = isValidPlayerSeat(data.player) ? data.player : game.highestBidder;
            if (isValidPlayerSeat(targetPlayer)) consecutiveTimeouts[targetPlayer] = 0;
            game.setTrump(data.suit);
            ui.gameLoop();
        }
        else if (data.type === 'DECLARE_PAIR') {
            if (!isValidPlayerSeat(data.player) || (sourceConn && senderSeat !== data.player)) return;
            const canDeclare = (typeof game.canDeclarePair === 'function') ? game.canDeclarePair(data.player) : !game.pairDeclared;
            if (!canDeclare) return;
            consecutiveTimeouts[data.player] = 0;
            broadcastNetMessage({ type: 'UI_EVENT', pairEvent: { player: data.player } });
            ui.playRoyalPairAnimation(data.player, () => {
                game.declarePair(data.player);
                ui.broadcastGameState();
                ui.syncTable();
                ui.renderStaticBoard();
                ui.gameLoop();
            });
        }
        else if (data.type === 'PLAY_CARD') {
            if (!isValidPlayerSeat(data.player) || (sourceConn && senderSeat !== data.player)) return;
            if (!Number.isInteger(data.cardIndex) || data.cardIndex < 0) return;
            consecutiveTimeouts[data.player] = 0;
            game.playCard(data.player, data.cardIndex);
            ui.gameLoop();
        }
        else if (data.type === 'REVEAL_TRUMP') {
            if (!isValidPlayerSeat(data.player) || (sourceConn && senderSeat !== data.player)) return;
            game.revealTrump(data.player);
            ui.gameLoop();
        }
        else if (data.type === 'RESHUFFLE_REQUEST') {
            if (!isValidPlayerSeat(data.player) || (sourceConn && senderSeat !== data.player)) return;
            game.reshuffleRound(data.player);
            ui.gameLoop();
        }
    }
}

// Client active sync watchdog: Checks if client is out of sync or hasn't received state
if (typeof window !== 'undefined') setInterval(() => {
    if (typeof ui === 'undefined' || !ui || typeof game === 'undefined' || !game) return;
    const isMulti = (typeof gameMode !== 'undefined' ? gameMode : (typeof window !== 'undefined' ? window.gameMode : 'ai')) === 'multi';
    const hostFlag = (typeof isHost !== 'undefined' ? isHost : (typeof window !== 'undefined' ? window.isHost : true));
    const startScr = (typeof document !== 'undefined') ? document.getElementById('start-screen') : null;
    if (isMulti && !hostFlag && startScr && startScr.style.display === 'none') {
        const myS = (typeof mySeat !== 'undefined' ? mySeat : (typeof window !== 'undefined' ? window.mySeat : 0));
        let hasNoCards = (game.players && game.players[myS]) ? game.players[myS].length === 0 : true;
        let lastAge = Date.now() - (ui.lastStateUpdateTime || 0);
        let isStalled = (lastAge > 2800);

        // Stuck animation auto-recovery: if animation flags have been stuck for >3.5s, force clear them
        if (ui.animatingTrick || ui.dealingAnimationActive || ui.animatingReveal) {
            if (!ui._animStartTime) ui._animStartTime = Date.now();
            else if (Date.now() - ui._animStartTime > 3500) {
                console.warn("Watchdog: Animation stuck for >3.5s, force clearing!");
                ui.clearActiveTrickAnimation();
                ui.clearActiveDealAnimation();
                ui.animatingTrick = false;
                ui.animatingReveal = false;
                ui.dealingAnimationActive = false;
                ui.isDealingState = false;
                uiLocked = false;
                ui._animStartTime = null;
                if (ui.pendingMasterState) {
                    let pState = ui.pendingMasterState;
                    ui.pendingMasterState = null;
                    game.syncFromMasterState(pState);
                    ui.renderStaticBoard();
                    ui.syncTable();
                    ui.gameLoop();
                }
            }
        } else {
            ui._animStartTime = null;
        }

        if (assigned && lastAge > 10000 && peer && !document.hidden) {
            connectionFailed(peer, false);
        } else if (isStalled && assigned && hostConn?.open) {
            sendNetMessage({ type: 'REQUEST_STATE', seat: mySeat });
        }
    }
}, 1500);

// ==================== SCREEN WAKEUP & RE-SYNC HANDLER ====================
function handleDeviceWakeup() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    // Host and solo animations carry the callbacks that advance the game.
    if (gameMode !== 'multi' || isHost || !assigned || game.phase === 'LOBBY') return;
    lastSnapshot = '';
    // Clients can discard local animation and request the authoritative state.
    if (typeof ui !== 'undefined' && ui) {
        ui.clearActiveTrickAnimation();
        ui.clearActiveDealAnimation();
        ui.animatingTrick = false;
        ui.animatingReveal = false;
        ui.dealingAnimationActive = false;
        ui.isDealingState = false;
        uiLocked = false;
        const dealLayer = (typeof document !== 'undefined') ? document.getElementById('deal-layer') : null;
        if (dealLayer) dealLayer.innerHTML = '';

        if (ui.pendingMasterState && typeof game !== 'undefined' && game) {
            let pState = ui.pendingMasterState;
            ui.pendingMasterState = null;
            game.syncFromMasterState(pState);
            ui.renderStaticBoard();
            ui.syncTable();
            ui.gameLoop();
        }
    }

    if (!hostConn?.open) connectAsClient();
    else sendNetMessage({ type:'REQUEST_STATE' });
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            handleDeviceWakeup();
        }
    });
}
if (typeof window !== 'undefined') {
    window.addEventListener('pageshow', (e) => {
        if (e && e.persisted) handleDeviceWakeup();
    });
}

function hostStartGame() {
    closePartnerChangeModal();
    closeIncomingPartnerModalIfAny();
    closePartnerRejectedModal();
    pendingPartnerRequests = {};
    const startScreen = document.getElementById('start-screen');
    if (gameMode === 'ai') {
        if (startScreen) startScreen.style.display = 'none';
        ui.updatePlayerNames();
        ui.renderLog("🎮 Match Started!");
        ui.renderLog(window.cloudBots ? 'Online bot advice enabled' : 'Local bots · ' + window.currentDifficulty);
        game.startRound(); ui.gameLoop();
    } else if (isHost) {
        broadcastNetMessage({ type: 'START_GAME', humanSeats: humanSeats, playerNames: playerCustomNames, speedMultiplier: (typeof window !== 'undefined' && window.GAME_SPEED_MULTIPLIER) || 1.0, hostSeat: hostSeat });
        if (startScreen) startScreen.style.display = 'none';
        ui.updatePlayerNames();
        updateTopCompassBar();
        ui.renderLog("🎮 Match Started!");
        game.startRound();
        ui.gameLoop();
    }
}



export {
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
};
