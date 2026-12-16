'use strict';
// Звонки 1 на 1, пока только голос.
//
// Сигналы (вызов, ответ, SDP, ICE-кандидаты) идут через чат: studio.calls.send и события
// {t:'call'} в studio.chat.onEvent (сервер: calls.go). Звук идёт напрямую между
// приложениями по WebRTC. Если напрямую не выходит, WebRTC сам переключается на coturn
// на сервере через мост в главном процессе (main/turnbridge.js).
//
// Плохой интернет:
//   - Opus до 32 кбит/с с защитой от потерь (FEC), этого хватает для голоса и на 3G;
//   - чат переподключился: звонок не рвётся, звук идёт своим путём;
//   - связь со звуком пропала: звонящий пересогласует ICE каждые несколько секунд,
//     принимающий просит его об этом (op restart); через 45 с без связи звонок кончается;
//   - раз в 2 с смотрим потери и задержку и пишем "плохая связь", если всё совсем плохо.
//
// Видео потом: kind 'video', второй трек в тот же RTCPeerConnection и новый offer
// (пересогласование уже работает для ICE restart).

const CALL_RING_MS = 45000; // как на сервере, на случай если его "end" не дойдёт
const CALL_CONNECT_MS = 30000; // столько ждём первого соединения
const CALL_LOST_MS = 45000; // столько ждём, пока вернётся пропавшая связь
const CALL_RESTART_MS = 8000; // пауза между попытками пересогласовать ICE
const CALL_BITRATE = 32000;

let CALLS_ON = false; // сервер умеет звонки (поле calls в ready)
let CALL = null;

const callUser = (id) => S.users.get(id) || { id, name: tr('Собеседник') };
const callName = (id) => callUser(id).name;

function newCallId() {
  const b = new Uint8Array(10);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function callSig(op, extra) {
  if (!CALL) return Promise.resolve(false);
  return studio.calls.send({ op, call: CALL.id, ...extra }).then((r) => r && r.ok && r.data, () => false);
}

// ---------- звуки: гудки и звонок ----------
// Без файлов: короткие тоны WebAudio, расписанные сразу на весь звонок. Таймеры
// в свёрнутом окне засыпают, а расписание звуковой карты нет.

let toneCtx = null;
let toneNodes = [];

function stopTone() {
  for (const o of toneNodes) {
    try {
      o.stop();
    } catch {
      /* уже остановлен */
    }
  }
  toneNodes = [];
}

function playTone(kind) {
  stopTone();
  try {
    if (!toneCtx) toneCtx = new AudioContext();
    toneCtx.resume();
  } catch {
    return;
  }
  const ctx = toneCtx;
  const beep = (at, freq, dur, vol) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(vol, at + 0.02);
    g.gain.setValueAtTime(vol, at + dur - 0.04);
    g.gain.linearRampToValueAtTime(0, at + dur);
    o.connect(g).connect(ctx.destination);
    o.start(at);
    o.stop(at + dur + 0.02);
    toneNodes.push(o);
  };
  const t0 = ctx.currentTime + 0.05;
  if (kind === 'ring') {
    // Входящий: два коротких сигнала каждые 3 с.
    for (let t = 0; t < CALL_RING_MS / 1000; t += 3) {
      beep(t0 + t, 660, 0.3, 0.12);
      beep(t0 + t + 0.42, 880, 0.3, 0.12);
    }
  } else if (kind === 'back') {
    // Исходящий: длинный гудок 1 с, пауза 3 с.
    for (let t = 0; t < 60; t += 4) beep(t0 + t, 425, 1, 0.05);
  } else if (kind === 'end') {
    beep(t0, 520, 0.18, 0.07);
    beep(t0 + 0.22, 390, 0.25, 0.07);
  }
}

// ---------- микрофон и соединение ----------

async function callMic() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      video: false,
    });
  } catch (err) {
    const name = err && err.name;
    if (name === 'NotFoundError' || name === 'OverconstrainedError') toast(tr('Микрофон не найден.'));
    else toast(tr('Нет доступа к микрофону. Проверьте в Windows: Параметры, Конфиденциальность, Микрофон.'));
    return null;
  }
}

// ICE-серверы просим заранее, пока звонит: к ответу они уже готовы.
function callPrefetchIce() {
  CALL.ice = call(studio.calls.ice()).catch(() => ({ iceServers: [] }));
}

async function callPC() {
  const c = CALL;
  if (c.pc) return c.pc;
  const cfg = await c.ice;
  if (CALL !== c) throw new Error('gone');
  const pc = new RTCPeerConnection({ iceServers: cfg.iceServers || [], bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
  c.pc = pc;
  pc.onicecandidate = (e) => {
    if (e.candidate && CALL === c) callSig('ice', { cand: e.candidate.toJSON() });
  };
  pc.ontrack = (e) => {
    if (CALL !== c) return;
    c.audio.srcObject = e.streams[0] || new MediaStream([e.track]);
    c.audio.play().catch(() => {});
  };
  pc.onconnectionstatechange = () => {
    if (CALL === c) callConnState();
  };
  for (const t of c.local.getAudioTracks()) pc.addTrack(t, c.local);
  return pc;
}

// Всё, что меняет SDP, идёт строго по очереди.
function callQueue(fn) {
  const c = CALL;
  c.chain = c.chain.then(() => (CALL === c ? fn(c) : null)).catch((err) => {
    if (err && err.message !== 'gone') console.warn('call:', err);
  });
  return c.chain;
}

async function callOffer(c, restart) {
  const pc = await callPC();
  // Ответ на прошлый offer мог потеряться вместе со связью: начинаем заново.
  if (restart && pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' });
  if (pc.signalingState !== 'stable') return;
  const offer = await pc.createOffer(restart ? { iceRestart: true } : undefined);
  await pc.setLocalDescription(offer);
  callSig('sdp', { sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
}

async function callOnSdp(c, sdp) {
  const pc = await callPC();
  if (sdp.type === 'offer') {
    if (c.dir === 'out') return; // предлагает всегда звонящий
    await pc.setRemoteDescription(sdp);
    await callFlushIce(c);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    callSig('sdp', { sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
  } else if (sdp.type === 'answer' && pc.signalingState === 'have-local-offer') {
    await pc.setRemoteDescription(sdp);
    await callFlushIce(c);
  }
}

async function callFlushIce(c) {
  const list = c.iceQ;
  c.iceQ = [];
  for (const cand of list) await c.pc.addIceCandidate(cand).catch(() => {});
}

async function callLimitBitrate(c) {
  for (const s of c.pc.getSenders()) {
    if (!s.track || s.track.kind !== 'audio') continue;
    const p = s.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = CALL_BITRATE;
    await s.setParameters(p).catch(() => {});
  }
}

function callRestart() {
  const c = CALL;
  if (!c || !c.pc) return;
  c.lastRestart = Date.now();
  if (c.dir === 'out') callQueue((cc) => callOffer(cc, true));
  else callSig('restart');
}

function callConnState() {
  const c = CALL;
  const s = c.pc.connectionState;
  if (s === 'connected') {
    clearTimeout(c.tLost);
    c.tLost = null;
    clearTimeout(c.tConnect);
    if (!c.started) {
      c.started = Date.now();
      callLimitBitrate(c);
    }
    c.state = 'active';
  } else if (s === 'disconnected' || s === 'failed') {
    if (!c.started) return; // первое соединение ещё не установилось: ждёт tConnect
    c.state = 'reconnecting';
    if (!c.tLost) c.tLost = setTimeout(() => callEndBoth('lost'), CALL_LOST_MS);
    // "disconnected" часто проходит само за пару секунд, "failed" уже нет.
    setTimeout(() => {
      if (CALL === c && c.pc && c.pc.connectionState !== 'connected') callRestart();
    }, s === 'failed' ? 0 : 3000);
  }
  renderCallBar();
}

// Пока связь не вернулась, пробуем снова каждые CALL_RESTART_MS.
function callWatch() {
  const c = CALL;
  if (!c || !c.pc || c.state !== 'reconnecting') return;
  if (Date.now() - (c.lastRestart || 0) >= CALL_RESTART_MS) callRestart();
}

// ---------- качество связи ----------

async function callStats() {
  const c = CALL;
  if (!c || !c.pc || !c.started) return;
  let st;
  try {
    st = await c.pc.getStats();
  } catch {
    return;
  }
  let rtt = 0;
  let lost = 0;
  let recv = 0;
  let localId = '';
  st.forEach((r) => {
    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
      rtt = r.currentRoundTripTime || 0;
      localId = r.localCandidateId;
    }
    if (r.type === 'inbound-rtp' && r.kind === 'audio') {
      lost = r.packetsLost || 0;
      recv = r.packetsReceived || 0;
    }
  });
  const dl = lost - (c.prevLost || 0);
  const dr = recv - (c.prevRecv || 0);
  c.prevLost = lost;
  c.prevRecv = recv;
  const loss = dl + dr > 0 ? dl / (dl + dr) : 0;
  const local = localId && st.get(localId);
  c.relay = !!(local && local.candidateType === 'relay');
  c.bad = rtt > 0.6 || loss > 0.08;
  if (CALL === c) renderCallBar();
}

// ---------- действия ----------

async function startCall(peerId) {
  if (!CALLS_ON) return;
  if (CALL) {
    toast(tr('Сначала завершите текущий звонок.'));
    return;
  }
  if (S.status !== 'online') {
    toast(tr('Нет связи с сервером. Позвонить можно, когда чат снова в сети.'));
    return;
  }
  CALL = { id: newCallId(), peer: peerId, dir: 'out', kind: 'audio', state: 'calling', chain: Promise.resolve(), iceQ: [] };
  const c = CALL;
  renderCallBar();
  callHeader();
  const mic = await callMic();
  if (CALL !== c) {
    if (mic) mic.getTracks().forEach((t) => t.stop());
    return;
  }
  if (!mic) {
    callCleanup();
    return;
  }
  c.local = mic;
  c.audio = new Audio();
  studio.calls.active(true);
  callPrefetchIce();
  const sent = await callSig('invite', { to: peerId, kind: 'audio' });
  if (!sent) {
    toast(tr('Нет связи с сервером. Позвонить можно, когда чат снова в сети.'));
    callCleanup();
    return;
  }
  playTone('back');
  c.tRing = setTimeout(() => {
    if (CALL === c && c.state === 'calling') callEndBoth('no_answer');
  }, CALL_RING_MS + 5000);
}

async function acceptCall() {
  const c = CALL;
  if (!c || c.state !== 'incoming') return;
  stopTone();
  c.state = 'connecting';
  renderCallBar();
  const mic = await callMic();
  if (CALL !== c) {
    if (mic) mic.getTracks().forEach((t) => t.stop());
    return;
  }
  if (!mic) {
    callSig('decline');
    callCleanup();
    return;
  }
  c.local = mic;
  c.audio = new Audio();
  studio.calls.active(true);
  callPrefetchIce();
  clearTimeout(c.tRing);
  c.tConnect = setTimeout(() => {
    if (CALL === c && !c.started) callEndBoth('failed');
  }, CALL_CONNECT_MS);
  // Соединение готовим сразу: offer звонящего может прийти очень быстро.
  callQueue(() => callPC());
  callSig('accept');
}

function declineCall() {
  if (!CALL) return;
  callSig(CALL.state === 'incoming' ? 'decline' : 'hangup');
  callCleanup();
}

function hangUp() {
  if (!CALL) return;
  const c = CALL;
  callSig(c.state === 'incoming' ? 'decline' : 'hangup');
  callCleanup();
  playTone('end');
  if (c.started) toast(tr('Звонок завершён, {0}', callDuration(c)));
}

function toggleMute() {
  const c = CALL;
  if (!c || !c.local) return;
  c.muted = !c.muted;
  for (const t of c.local.getAudioTracks()) t.enabled = !c.muted;
  callSig('mute', { on: c.muted });
  renderCallBar();
}

// Звонок кончился по нашей стороне (не соединилось, пропала связь): говорим серверу и себе.
function callEndBoth(reason) {
  if (!CALL) return;
  callSig('hangup');
  callEnded(reason);
}

function callCleanup() {
  const c = CALL;
  CALL = null;
  stopTone();
  if (!c) return;
  for (const t of ['tRing', 'tConnect', 'tLost', 'tSync']) clearTimeout(c[t]);
  if (c.pc) {
    c.pc.onicecandidate = c.pc.ontrack = c.pc.onconnectionstatechange = null;
    c.pc.close();
  }
  if (c.local) c.local.getTracks().forEach((t) => t.stop());
  if (c.audio) {
    c.audio.pause();
    c.audio.srcObject = null;
  }
  studio.calls.active(false);
  renderCallBar();
  callHeader();
}

function callDuration(c) {
  const s = Math.max(0, Math.floor((Date.now() - c.started) / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? Math.floor(m / 60) + ':' + pad(m % 60) + ':' + pad(s % 60) : pad(m) + ':' + pad(s % 60);
}

function callEnded(reason) {
  const c = CALL;
  if (!c) return;
  callCleanup();
  const who = callName(c.peer);
  const missed = c.dir === 'in' && !c.started && (reason === 'cancelled' || reason === 'no_answer');
  if (c.started || missed || reason !== 'elsewhere') playTone('end');
  const text = missed
    ? tr('Пропущенный звонок: {0}', who)
    : {
        hangup: c.started ? tr('Звонок завершён, {0}', callDuration(c)) : '',
        declined: c.dir === 'out' ? tr('{0}: звонок отклонён', who) : '',
        busy: tr('{0} сейчас в другом звонке', who),
        offline: tr('{0} не в сети', who),
        no_answer: tr('{0} не отвечает', who),
        lost: tr('Связь пропала, звонок завершён'),
        failed: tr('Не удалось соединиться. Попробуйте ещё раз.'),
        elsewhere: tr('Звонок принят на другом устройстве'),
        in_call: tr('Сначала завершите текущий звонок.'),
        no_access: tr('Нет доступа к этой переписке.'),
        muted: errText('muted'),
        rate_limited: tr('Слишком много звонков подряд. Подождите минуту.'),
      }[reason];
  if (text) toast(text);
}

// ---------- события сервера ----------

function onCallEvent(ev) {
  const c = CALL;
  const mine = c && c.id === ev.call;
  switch (ev.op) {
    case 'invite':
      if (mine) {
        clearTimeout(c.tSync);
        return;
      }
      if (c) return; // сервер сам ответит звонящему "занято"; сюда попадает только гонка
      CALL = { id: ev.call, peer: ev.from, dir: 'in', kind: ev.kind || 'audio', state: 'incoming', chain: Promise.resolve(), iceQ: [] };
      CALL.tRing = setTimeout(() => {
        if (CALL && CALL.id === ev.call && CALL.state === 'incoming') callEnded('no_answer');
      }, CALL_RING_MS + 5000);
      playTone('ring');
      renderCallBar();
      callHeader();
      break;
    case 'ringing':
      break;
    case 'accept':
      if (!mine || c.dir !== 'out' || c.state !== 'calling') return;
      stopTone();
      clearTimeout(c.tRing);
      c.state = 'connecting';
      c.tConnect = setTimeout(() => {
        if (CALL === c && !c.started) callEndBoth('failed');
      }, CALL_CONNECT_MS);
      renderCallBar();
      callQueue((cc) => callOffer(cc, false));
      break;
    case 'sdp':
      if (mine && ev.sdp) callQueue((cc) => callOnSdp(cc, ev.sdp));
      break;
    case 'ice':
      if (!mine || !ev.cand) return;
      callQueue(async (cc) => {
        if (cc.pc && cc.pc.remoteDescription) await cc.pc.addIceCandidate(ev.cand).catch(() => {});
        else cc.iceQ.push(ev.cand);
      });
      break;
    case 'mute':
      if (!mine) return;
      c.peerMuted = !!ev.on;
      renderCallBar();
      break;
    case 'restart':
      if (mine && c.dir === 'out' && Date.now() - (c.lastRestart || 0) > 2000) callRestart();
      break;
    case 'resumed':
      // У собеседника переподключился чат: часть сигналов могла потеряться.
      if (mine && c.pc && c.pc.connectionState !== 'connected') callRestart();
      break;
    case 'sync':
      // Чат переподключился: сервер говорит, какой звонок у этого устройства ещё жив.
      if (!ev.call) {
        if (!c) return;
        // Входящий: если он ещё звонит, сервер сразу пришлёт invite ещё раз.
        if (c.state === 'incoming') c.tSync = setTimeout(() => CALL === c && callEnded('cancelled'), 2500);
        else callEnded('lost');
        return;
      }
      if (!c) {
        // Приложение перезапускали посреди звонка: на сервере он ещё висит.
        studio.calls.send({ op: 'hangup', call: ev.call });
        return;
      }
      if (!mine) return;
      if (c.pc && c.pc.connectionState !== 'connected') callRestart();
      break;
    case 'end':
      if (mine) callEnded(ev.reason);
      break;
  }
}

function callsReady(ev) {
  CALLS_ON = !!ev.calls;
}

function callsSignedOut() {
  if (CALL) callCleanup();
}

// ---------- интерфейс ----------

const CALL_ICONS = {
  phone: '<svg viewBox="0 0 24 24"><path d="M6.6 3.5l2.6 3.4-1.6 2.3c1 2.2 2.9 4.1 5.2 5.2l2.3-1.6 3.4 2.6-1.3 3.1c-.3.6-.9 1-1.6.9C9.8 18.8 5.2 14.2 4.6 8.4c-.1-.7.3-1.3.9-1.6z"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  micOff: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M4 4l16 16"/></svg>',
};

function callIco(name) {
  const s = h('span', { class: 'call-ico' });
  s.innerHTML = CALL_ICONS[name];
  return s;
}

/** Кнопка в шапке личной переписки (app.js, renderHeader). */
function callButton(u) {
  if (!CALLS_ON || !u || !S.me || u.id === S.me.id) return null;
  const here = CALL && CALL.peer === u.id;
  const btn = h('button', { class: 'btn btn-s call-btn', type: 'button' }, callIco('phone'), h('span', { text: here ? tr('Идёт звонок') : tr('Позвонить') }));
  if (here || CALL) btn.disabled = true;
  else if (!u.online) {
    btn.disabled = true;
    btn.title = tr('{0} не в сети', u.name);
  } else btn.title = tr('Голосовой звонок');
  btn.onclick = () => startCall(u.id);
  return btn;
}

let callTick = 0;
let callTicks = 0;

function callStateText(c) {
  switch (c.state) {
    case 'calling':
      return tr('Звоним...');
    case 'incoming':
      return tr('Входящий звонок');
    case 'connecting':
      return tr('Соединяем...');
    case 'reconnecting':
      return tr('Связь прервалась, восстанавливаем...');
    default:
      return c.started ? callDuration(c) : '';
  }
}

function renderCallBar() {
  let bar = $('call-bar');
  const c = CALL;
  if (!c) {
    if (bar) bar.remove();
    clearInterval(callTick);
    callTick = 0;
    return;
  }
  if (!bar) {
    bar = h('div', { id: 'call-bar', class: 'call-bar', role: 'status' });
    document.body.append(bar);
  }
  if (!callTick) {
    callTick = setInterval(() => {
      if (!CALL) return;
      if (CALL.state === 'active') {
        const el = $('call-state');
        if (el) el.textContent = callStateText(CALL);
      }
      if (++callTicks % 2 === 0) callStats();
      callWatch();
    }, 1000);
  }
  const u = callUser(c.peer);
  bar.className = 'call-bar' + (c.state === 'incoming' ? ' is-incoming' : '') + (c.bad || c.state === 'reconnecting' ? ' is-bad' : '');
  bar.innerHTML = '';
  const notes = [];
  if (c.peerMuted) notes.push(tr('у собеседника выключен микрофон'));
  if (c.bad && c.state === 'active') notes.push(tr('плохая связь'));
  const state = h('span', { id: 'call-state', class: 'call-state', text: callStateText(c) });
  if (c.started) state.title = c.relay ? tr('Звук идёт через сервер') : tr('Звук идёт напрямую');
  bar.append(
    h('button', { class: 'call-who', type: 'button', title: tr('Открыть переписку'), onclick: () => (setView('chat'), openRoom(dmId(S.me.id, c.peer))) },
      avatar(u, 34),
      h('span', { class: 'call-text' },
        h('b', { text: u.name }),
        h('span', { class: 'call-line' }, state, notes.length ? h('span', { class: 'call-note', text: ' · ' + notes.join(', ') }) : null),
      ),
    ),
  );
  if (c.state === 'incoming') {
    bar.append(
      h('button', { class: 'btn call-accept', type: 'button', onclick: acceptCall }, callIco('phone'), h('span', { text: tr('Принять') })),
      h('button', { class: 'btn btn-danger', type: 'button', text: tr('Отклонить'), onclick: declineCall }),
    );
  } else {
    const mute = h('button', { class: 'btn btn-ico call-mute' + (c.muted ? ' is-on' : ''), type: 'button', title: c.muted ? tr('Включить микрофон') : tr('Выключить микрофон'), onclick: toggleMute }, callIco(c.muted ? 'micOff' : 'mic'));
    mute.disabled = !c.local;
    bar.append(mute, h('button', { class: 'btn btn-danger', type: 'button', text: c.state === 'calling' ? tr('Отменить звонок') : tr('Завершить'), onclick: hangUp }));
  }
}

// Кнопка "Позвонить" в шапке переписки зависит от того, идёт ли звонок.
function callHeader() {
  if (S.me && S.view === 'chat' && S.room.startsWith('dm:')) renderHeader();
}

// Закрыли окно посреди звонка: собеседник сразу узнает, а не через 40 с.
window.addEventListener('beforeunload', () => {
  if (CALL) callSig(CALL.state === 'incoming' ? 'decline' : 'hangup');
});
