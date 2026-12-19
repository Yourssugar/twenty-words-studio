'use strict';
// Звонки: голос, один на один и группой до 6 человек.
//
// Сигналы (вызов, ответ, SDP, ICE-кандидаты) идут через чат: studio.calls.send и события
// {t:'call'} в studio.chat.onEvent (сервер: calls.go). Звук идёт напрямую между
// приложениями по WebRTC, в групповом звонке у каждого своё соединение с каждым
// (CALL.peers). Если напрямую не выходит, WebRTC сам переключается на coturn на сервере
// через мост в главном процессе (main/turnbridge.js).
//
// Кто кому шлёт offer: когда человек берёт трубку, сервер говорит всем, кто уже в звонке,
// "peer", и offer шлют они. Новенький только отвечает. Так у пары всегда один ведущий
// и пересогласования не сталкиваются.
//
// Плохой интернет:
//   - Opus до 32 кбит/с на собеседника (в группе 24), FEC в Opus включён по умолчанию;
//   - чат переподключился: звонок не рвётся, звук идёт своим путём;
//   - связь с собеседником пропала: ведущий пары пересогласует ICE каждые несколько
//     секунд, второй просит его об этом (op restart); через 45 с без связи со всеми
//     звонок кончается;
//   - раз в 2 с смотрим потери и задержку и пишем "плохая связь", если всё совсем плохо.
//
// Микрофон: "всегда" (кнопка выключает) или "по кнопке" (говорит, пока держишь клавишу
// или кнопку в полоске звонка). Клавиша работает и в других окнах: её слушает main
// (pttkey.js), а в окнах администратора помощник от администратора (pttadmin.js). Если
// перехват не завёлся, клавиша работает только в окне приложения.
//
// Видео потом: kind 'video', второй трек в те же соединения и новый offer.

const CALL_RING_MS = 45000; // как на сервере, на случай если его "end" не дойдёт
const CALL_CONNECT_MS = 30000; // столько ждём первого соединения
const CALL_LOST_MS = 45000; // столько ждём, пока вернётся связь хоть с кем-то
const CALL_RESTART_MS = 8000; // пауза между попытками пересогласовать ICE
const CALL_MAX = 6;

let CALLS_ON = false; // сервер умеет звонки (поле calls в ready)
let CALLS_GROUP = false; // и групповые (calls: 2)
let CALL = null;
const CALL_PREFS = { mic: 'open', key: 'ControlRight', admin: false, relayOnly: false, hop: 'auto' };
// Короткие соединения (main/hop.js): limit > 0, значит провайдер режет поток и звук
// идёт по цепочке соединений. Тогда просим Opus потише (opusLite).
let HOP = { mode: 'auto', limit: 0, checked: 0, bytes: 0, throttled: false };
let CALL_REPORT = null; // { at, text }: как прошёл последний звонок, для настроек
let pttDown = false;
let pttGlobal = false; // main слушает клавишу во всей системе
let pttSent = ''; // какую клавишу последней просили слушать

const callUser = (id) => S.users.get(id) || { id, name: tr('Собеседник') };
const callName = (id) => callUser(id).name;

studio.settings.get().then((r) => {
  if (r && r.ok && r.data) {
    CALL_PREFS.mic = r.data.callMic || 'open';
    CALL_PREFS.key = r.data.callPttKey || 'ControlRight';
    CALL_PREFS.admin = !!r.data.callPttAdmin;
    CALL_PREFS.relayOnly = !!r.data.callRelayOnly;
    CALL_PREFS.hop = r.data.callHop || 'auto';
  }
}, () => {});
studio.calls.hopInfo().then((r) => {
  if (r && r.ok && r.data) HOP = r.data;
}, () => {});
studio.calls.onHop((info) => {
  HOP = info;
  hopStateText();
});

// Меньше байт на звук: 16 кбит/с и тишина почти не передаётся (DTX). Правим и то, что
// отправляем собеседнику (как слать нам), и его описание у себя (как слать ему).
function opusLite(sdp) {
  if (!(HOP.limit > 0) || typeof sdp !== 'string') return sdp;
  const m = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp);
  if (!m) return sdp;
  const re = new RegExp('(a=fmtp:' + m[1] + ' )([^\r\n]*)');
  return sdp.replace(re, (all, head, params) => {
    const kv = params.split(';').filter((x) => x && !/^(maxaveragebitrate|usedtx)=/.test(x.trim()));
    kv.push('maxaveragebitrate=16000', 'usedtx=1');
    return head + kv.join(';');
  });
}

function newCallId() {
  const b = new Uint8Array(10);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function callSig(op, extra) {
  if (!CALL) return Promise.resolve(false);
  return studio.calls.send({ op, call: CALL.id, ...extra }).then((r) => r && r.ok && r.data, () => false);
}

// Участники по последнему state с сервера: кто в звонке, у кого ещё звонит.
const callJoined = (c) => c.members.filter((m) => m.state === 'joined').map((m) => m.id);
const callOthers = (c) => c.members.filter((m) => m.id !== S.me.id);
const callIsGroup = (c) => c.members.length > 2;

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
  if (!kind) return;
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
  } else if (kind === 'join') {
    beep(t0, 520, 0.12, 0.05);
    beep(t0 + 0.14, 700, 0.16, 0.05);
  }
}

// ---------- микрофон ----------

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

// Включён ли микрофон сейчас: по режиму, кнопке выключения и нажатой клавише.
function callApplyMic() {
  const c = CALL;
  if (!c || !c.local) return;
  const on = CALL_PREFS.mic === 'ptt' ? pttDown : !c.muted;
  for (const t of c.local.getAudioTracks()) t.enabled = on;
  const btn = $('call-ptt');
  if (btn) btn.classList.toggle('is-on', pttDown);
  callPttSync();
}

// Клавиша во всей системе нужна, только пока идёт звонок в режиме "по кнопке".
function callPttSync() {
  const want = CALL && CALL.local && CALL_PREFS.mic === 'ptt' ? CALL_PREFS.key : '';
  if (want === pttSent) return;
  pttSent = want;
  if (!want) pttGlobal = false;
  studio.calls.ptt(want).then((r) => {
    if (pttSent !== want) return;
    pttGlobal = !!(r && r.ok && r.data && r.data.global);
    if (want && !pttGlobal) console.warn('call: клавиша только в окне', r && r.data && r.data.error);
  }, () => {});
}

studio.calls.onPtt((ev) => {
  if (CALL && CALL.local && CALL_PREFS.mic === 'ptt') setPtt(!!(ev && ev.down));
});

function setPtt(down) {
  if (pttDown === down) return;
  pttDown = down;
  callApplyMic();
}

const KEY_NAMES = {
  ControlRight: 'правый Ctrl',
  ControlLeft: 'левый Ctrl',
  AltRight: 'правый Alt',
  AltLeft: 'левый Alt',
  ShiftRight: 'правый Shift',
  ShiftLeft: 'левый Shift',
  MetaLeft: 'Win',
  MetaRight: 'правый Win',
  Meta: 'Win',
  Space: 'Пробел',
  Backquote: 'Ё',
  CapsLock: 'Caps Lock',
  Tab: 'Tab',
  Insert: 'Insert',
  Pause: 'Pause',
  ScrollLock: 'Scroll Lock',
  Mouse3: 'средняя кнопка мыши',
  Mouse4: 'боковая кнопка мыши "назад"',
  Mouse5: 'боковая кнопка мыши "вперёд"',
};

// Клавиша в настройках: части через "+" (формат описан в main/pttkey.js).
function keyName(spec) {
  return String(spec || '').split('+').map((code) => {
    if (KEY_NAMES[code]) return tr(KEY_NAMES[code]);
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit\d$/.test(code)) return code.slice(5);
    if (/^Numpad\d$/.test(code)) return 'Num ' + code.slice(6);
    return code;
  }).join(' + ');
}

const MOD_OF = { ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'Alt', ShiftLeft: 'Shift', ShiftRight: 'Shift', MetaLeft: 'Meta', MetaRight: 'Meta' };
const MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta'];
const MOD_FLAG = { Ctrl: 'ctrlKey', Alt: 'altKey', Shift: 'shiftKey', Meta: 'metaKey' };
const MOUSE_OF = { 1: 'Mouse3', 3: 'Mouse4', 4: 'Mouse5' }; // MouseEvent.button; левую и правую не берём
const heldMods = (e) => MOD_ORDER.filter((m) => e[MOD_FLAG[m]]);

// Что из нажатого в окне подходит к части клавиши: "Ctrl" значит любой из двух.
function pttParts(spec) {
  return String(spec || '').split('+').filter(Boolean).map((p) => (MOD_FLAG[p] ? Object.keys(MOD_OF).filter((c) => MOD_OF[c] === p) : [p]));
}

const pttHeld = new Set(); // что из клавиши сейчас зажато в окне приложения

// Нажали или отпустили в окне: token это e.code или MouseN. true, если это часть клавиши.
function pttDom(token, down) {
  if (!CALL || !CALL.local || CALL_PREFS.mic !== 'ptt') return false;
  const parts = pttParts(CALL_PREFS.key);
  if (!parts.some((p) => p.includes(token))) return false;
  if (down) pttHeld.add(token);
  else pttHeld.delete(token);
  setPtt(parts.every((p) => p.some((t) => pttHeld.has(t))));
  return true;
}

// Настройки ждут клавишу: { done(spec), seen: какие Ctrl/Alt/Shift/Win зажимали }.
// Одна такая клавиша и отпустили: она сама (с левой или правой стороной). Несколько:
// сочетание из них. Обычная клавиша или кнопка мыши: она вместе с зажатыми Ctrl/Alt/Shift.
let keyCapture = null;

function captureEnd(spec) {
  const done = keyCapture.done;
  keyCapture = null;
  done(spec);
}

window.addEventListener('keydown', (e) => {
  if (keyCapture) {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'Escape') return captureEnd('');
    if (MOD_OF[e.code]) keyCapture.seen.add(e.code);
    else if (e.code) captureEnd([...heldMods(e), e.code].join('+'));
    return;
  }
  if (!e.repeat) pttDom(e.code, true);
}, true);
window.addEventListener('keyup', (e) => {
  if (keyCapture) {
    e.preventDefault();
    const seen = [...keyCapture.seen];
    if (!MOD_OF[e.code] || !seen.length) return;
    if (seen.length === 1) return captureEnd(seen[0]);
    return captureEnd(MOD_ORDER.filter((m) => seen.some((c) => MOD_OF[c] === m)).join('+'));
  }
  pttDom(e.code, false);
}, true);
window.addEventListener('mousedown', (e) => {
  const token = MOUSE_OF[e.button];
  if (!token) return;
  if (keyCapture) {
    e.preventDefault();
    e.stopPropagation();
    return captureEnd([...heldMods(e), token].join('+'));
  }
  if (pttDom(token, true)) e.preventDefault(); // без автопрокрутки колёсиком и "назад"
}, true);
window.addEventListener('mouseup', (e) => {
  const token = MOUSE_OF[e.button];
  if (token && !keyCapture && pttDom(token, false)) e.preventDefault();
}, true);
// Отпустили клавишу уже в другом окне: keyup сюда не придёт. Если клавишу слушает
// main, он и скажет, когда её отпустили.
window.addEventListener('blur', () => {
  pttHeld.clear();
  if (!pttGlobal) setPtt(false);
});

async function setCallMicMode(mode) {
  CALL_PREFS.mic = mode;
  pttDown = false;
  pttHeld.clear();
  const c = CALL;
  if (c && c.local) {
    if (mode === 'ptt' && c.muted) {
      c.muted = false;
      callSig('mute', { on: false });
    }
    callApplyMic();
    renderCallBar();
  }
  await studio.settings.set({ callMic: mode });
}

// ---------- соединения с участниками ----------
// CALL.peers: id собеседника -> { pc, offerer, chain, iceQ, audio, state, ... }

function callPrefetchIce() {
  CALL.ice = call(studio.calls.ice()).catch(() => ({ iceServers: [] }));
}

function peerFor(c, uid, offerer) {
  let p = c.peers.get(uid);
  if (!p) {
    p = { uid, offerer: !!offerer, chain: Promise.resolve(), iceQ: [], state: 'new' };
    c.peers.set(uid, p);
  } else if (offerer) p.offerer = true;
  return p;
}

// Всё, что меняет SDP одного соединения, идёт строго по очереди.
function peerQueue(p, fn) {
  const c = CALL;
  p.chain = p.chain.then(() => (CALL === c && c.peers.get(p.uid) === p ? fn(p) : null)).catch((err) => {
    if (err && err.message !== 'gone') console.warn('call:', err);
  });
  return p.chain;
}

async function peerPC(p) {
  const c = CALL;
  if (p.pc) return p.pc;
  const cfg = await c.ice;
  if (CALL !== c || c.peers.get(p.uid) !== p) throw new Error('gone');
  if (p.pc) return p.pc;
  // "Только через сервер": проверка моста и coturn, как у людей за мобильным интернетом.
  const pc = new RTCPeerConnection({ iceServers: cfg.iceServers || [], iceTransportPolicy: CALL_PREFS.relayOnly ? 'relay' : 'all', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
  p.pc = pc;
  p.audio = new Audio();
  p.lc = {};
  pc.onicecandidate = (e) => {
    if (e.candidate) p.lc[e.candidate.type || '?'] = (p.lc[e.candidate.type || '?'] || 0) + 1;
    if (e.candidate && CALL === c) callSig('ice', { to: p.uid, cand: e.candidate.toJSON() });
  };
  pc.ontrack = (e) => {
    if (CALL !== c) return;
    p.audio.srcObject = e.streams[0] || new MediaStream([e.track]);
    p.audio.play().catch(() => {});
  };
  pc.onconnectionstatechange = () => {
    if (CALL === c && c.peers.get(p.uid) === p) peerConnState(p);
  };
  for (const t of c.local.getAudioTracks()) pc.addTrack(t, c.local);
  return pc;
}

function peerClose(p) {
  if (p.pc) {
    p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null;
    p.pc.close();
  }
  if (p.audio) {
    p.audio.pause();
    p.audio.srcObject = null;
  }
}

async function peerOffer(p, restart) {
  const pc = await peerPC(p);
  // Ответ на прошлый offer мог потеряться вместе со связью: начинаем заново.
  if (restart && pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' });
  if (pc.signalingState !== 'stable') return;
  const offer = await pc.createOffer(restart ? { iceRestart: true } : undefined);
  await pc.setLocalDescription(offer);
  callSig('sdp', { to: p.uid, sdp: { type: pc.localDescription.type, sdp: opusLite(pc.localDescription.sdp) } });
}

async function peerOnSdp(p, sdp) {
  const pc = await peerPC(p);
  if (sdp.type === 'offer') {
    if (p.offerer) return; // в этой паре offer шлём мы
    await pc.setRemoteDescription({ type: sdp.type, sdp: opusLite(sdp.sdp) });
    await peerFlushIce(p);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    callSig('sdp', { to: p.uid, sdp: { type: pc.localDescription.type, sdp: opusLite(pc.localDescription.sdp) } });
  } else if (sdp.type === 'answer' && pc.signalingState === 'have-local-offer') {
    await pc.setRemoteDescription({ type: sdp.type, sdp: opusLite(sdp.sdp) });
    await peerFlushIce(p);
  }
}

async function peerFlushIce(p) {
  const list = p.iceQ;
  p.iceQ = [];
  for (const cand of list) await p.pc.addIceCandidate(cand).catch(() => {});
}

async function callLimitBitrate(c) {
  const rate = callJoined(c).length > 2 ? 24000 : 32000;
  for (const p of c.peers.values()) {
    if (!p.pc) continue;
    for (const s of p.pc.getSenders()) {
      if (!s.track || s.track.kind !== 'audio') continue;
      const prm = s.getParameters();
      if (!prm.encodings || !prm.encodings.length) prm.encodings = [{}];
      if (prm.encodings[0].maxBitrate === rate) continue;
      prm.encodings[0].maxBitrate = rate;
      await s.setParameters(prm).catch(() => {});
    }
  }
}

function peerRestart(p) {
  if (!CALL || !p.pc) return;
  p.lastRestart = Date.now();
  if (p.offerer) peerQueue(p, (pp) => peerOffer(pp, true));
  else callSig('restart', { to: p.uid });
}

function peerConnState(p) {
  const c = CALL;
  const s = p.pc.connectionState;
  if (s === 'connected') {
    // Третий и следующие в группе: короткий сигнал "кто-то вошёл".
    if (!p.connected && c.started) playTone('join');
    p.connected = true;
    p.state = 'connected';
    if (!c.started) c.started = Date.now();
    callLimitBitrate(c);
  } else if (s === 'disconnected' || s === 'failed') {
    if (!p.connected) return; // первое соединение ещё не установилось: ждёт callCheck
    p.state = 'reconnecting';
    // "disconnected" часто проходит само за пару секунд, "failed" уже нет.
    setTimeout(() => {
      if (CALL === c && c.peers.get(p.uid) === p && p.pc && p.pc.connectionState !== 'connected') peerRestart(p);
    }, s === 'failed' ? 0 : 3000);
  }
  callCheck();
}

// Общее состояние звонка по соединениям и таймеры "не соединилось" и "пропала связь".
function callCheck() {
  const c = CALL;
  if (!c || c.state === 'incoming') return;
  const others = callJoined(c).filter((id) => id !== S.me.id);
  const live = [...c.peers.values()].some((p) => p.state === 'connected');
  if (!others.length) c.state = 'calling';
  else if (live) c.state = 'active';
  else c.state = c.started ? 'reconnecting' : 'connecting';

  if (c.state === 'connecting' && !c.tConnect) {
    c.tConnect = setTimeout(() => {
      if (CALL === c && c.state === 'connecting') callEndBoth('failed');
    }, CALL_CONNECT_MS);
  }
  if (c.state !== 'connecting') {
    clearTimeout(c.tConnect);
    c.tConnect = null;
  }
  if (c.state === 'reconnecting' && !c.tLost) c.tLost = setTimeout(() => CALL === c && callEndBoth('lost'), CALL_LOST_MS);
  if (c.state !== 'reconnecting') {
    clearTimeout(c.tLost);
    c.tLost = null;
  }
  if (c.state !== 'calling' && c.backTone) {
    c.backTone = false;
    stopTone();
  }
  renderCallBar();
}

// Пока связь с кем-то не вернулась, пробуем снова каждые CALL_RESTART_MS.
function callWatch() {
  const c = CALL;
  if (!c) return;
  for (const p of c.peers.values()) {
    if (p.pc && p.state === 'reconnecting' && Date.now() - (p.lastRestart || 0) >= CALL_RESTART_MS) peerRestart(p);
  }
}

// ---------- качество связи и кто говорит ----------

async function callStats() {
  const c = CALL;
  if (!c || !c.started) return;
  let bad = false;
  let relay = false;
  for (const p of c.peers.values()) {
    if (!p.pc || p.state !== 'connected') continue;
    let st;
    try {
      st = await p.pc.getStats();
    } catch {
      continue;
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
    const dl = lost - (p.prevLost || 0);
    const dr = recv - (p.prevRecv || 0);
    p.prevLost = lost;
    p.prevRecv = recv;
    const loss = dl + dr > 0 ? dl / (dl + dr) : 0;
    const local = localId && st.get(localId);
    p.relay = !!(local && local.candidateType === 'relay');
    p.bad = rtt > 0.6 || loss > 0.08;
    bad = bad || p.bad;
    relay = relay || p.relay;
  }
  c.bad = bad;
  c.relay = relay;
  if (CALL === c) renderCallBar();
}

// Для отчёта о звонке: что видно по ICE у каждого собеседника. Раз в 2 с, пока звонок
// идёт, чтобы после конца звонка (соединения уже закрыты) было что показать.
async function callDiag() {
  const c = CALL;
  if (!c) return;
  for (const p of c.peers.values()) {
    if (!p.pc) continue;
    let st;
    try {
      st = await p.pc.getStats();
    } catch {
      continue;
    }
    const pairs = {};
    let sel = '';
    let up = 0;
    let down = 0;
    st.forEach((r) => {
      if (r.type === 'candidate-pair') {
        pairs[r.state] = (pairs[r.state] || 0) + 1;
        if (r.nominated && r.state === 'succeeded') {
          const l = st.get(r.localCandidateId);
          const rm = st.get(r.remoteCandidateId);
          sel = `${l ? l.candidateType : '?'} - ${rm ? rm.candidateType : '?'}`;
        }
      }
      if (r.type === 'transport') {
        up = r.bytesSent || 0;
        down = r.bytesReceived || 0;
      }
    });
    p.diag = { pairs, sel, up, down, conn: p.pc.connectionState, ice: p.pc.iceConnectionState, gather: p.pc.iceGatheringState };
  }
}

const countsText = (o) => (o && Object.keys(o).length ? Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ') : tr('нет'));
const bytesText = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' МБ' : n >= 1024 ? Math.round(n / 1024) + ' КБ' : n + ' Б');

// Отчёт о звонке: текстом, чтобы его можно было скопировать и прислать.
function callReportMake(c, reason) {
  const d = new Date();
  const lines = [
    `${tr('Звонок')} ${d.toLocaleDateString()} ${d.toLocaleTimeString()}, ${tr('итог')}: ${reason || '?'}${c.started ? ', ' + tr('разговор') + ' ' + callDuration(c) : ''}`,
    `${tr('Только через сервер')}: ${CALL_PREFS.relayOnly ? tr('да') : tr('нет')}`,
  ];
  if (c.ice) {
    c.ice.then((cfg) => {
      const urls = (cfg.iceServers || []).flatMap((x) => [].concat(x.urls || []));
      lines.splice(2, 0, `${tr('Серверы')}: STUN ${urls.filter((u) => u.startsWith('stun:')).length}, TURN ${urls.some((u) => u.startsWith('turn:')) ? tr('есть') : tr('нет')}`);
      renderCallReport();
    }, () => {});
  }
  for (const p of c.peers.values()) {
    const g = p.diag || {};
    lines.push(`${callName(p.uid)}: ${tr('соединение')} ${g.conn || (p.pc ? p.pc.connectionState : tr('не создано'))}, ICE ${g.ice || '?'}, ${tr('сбор')} ${g.gather || '?'}`);
    lines.push(`  ${tr('свои кандидаты')}: ${countsText(p.lc)}`);
    lines.push(`  ${tr('кандидаты собеседника')}: ${countsText(p.rc)}`);
    lines.push(`  ${tr('пары')}: ${countsText(g.pairs)}${g.sel ? ', ' + tr('выбрана') + ' ' + g.sel : ''}`);
    if (g.up || g.down) lines.push(`  ${tr('передано')} ${bytesText(g.up)}, ${tr('получено')} ${bytesText(g.down)}`);
  }
  CALL_REPORT = { at: Date.now(), reason, lines };
  // Мост живёт в main, его счётчики не сбрасываются до следующего звонка.
  studio.calls.bridgeStats().then((r) => {
    const b = r && r.ok && r.data;
    if (!b || CALL_REPORT.lines !== lines) return;
    lines.push(`${tr('Мост к серверу')}: ${tr('подключений')} ${b.conns}, ${tr('открылось')} ${b.wsOpen}, ${tr('ошибок')} ${b.wsErrors}, ${tr('отправлено')} ${bytesText(b.up)}, ${tr('получено')} ${bytesText(b.down)}${b.closes.length ? ', ' + tr('закрыт') + ': ' + b.closes.slice(0, 4).join('; ') : ''}${b.lastError ? ', ' + tr('ошибка') + ': ' + b.lastError : ''}`);
    if (b.hop) lines.push(`${tr('Короткие соединения')}: ${tr('запас')} ${bytesText(b.hop)}, ${tr('смен')} ${b.hops}, ${tr('замёрзло')} ${b.frozen}, ${tr('отправлено повторно')} ${bytesText(b.resent)}`);
    if (b.hopInfo) lines.push(`${tr('Проверка замедления')}: ${hopText(b.hopInfo)}${b.chatHops ? ', ' + tr('смен соединения чата') + ' ' + b.chatHops : ''}`);
    renderCallReport();
  }, () => {});
  renderCallReport();
}

// Подсветка того, кто сейчас говорит. Без перерисовки полоски: только класс на значке.
function callLevels() {
  const c = CALL;
  if (!c) return;
  for (const p of c.peers.values()) {
    if (!p.pc) continue;
    let level = 0;
    for (const r of p.pc.getReceivers()) {
      for (const src of r.getSynchronizationSources ? r.getSynchronizationSources() : []) level = Math.max(level, src.audioLevel || 0);
    }
    const el = document.querySelector(`.call-chip[data-uid="${p.uid}"]`);
    if (el) el.classList.toggle('is-talking', level > 0.04);
  }
}

// ---------- действия ----------

function newCall(fields) {
  return { members: [], host: 0, peers: new Map(), ...fields };
}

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
  CALL = newCall({ id: newCallId(), dir: 'out', kind: 'audio', state: 'calling', host: S.me.id, members: [{ id: S.me.id, state: 'joined' }, { id: peerId, state: 'ringing' }] });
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
  callApplyMic();
  studio.calls.active(true);
  callPrefetchIce();
  const sent = await callSig('invite', { to: peerId, kind: 'audio' });
  if (!sent) {
    toast(tr('Нет связи с сервером. Позвонить можно, когда чат снова в сети.'));
    callCleanup();
    return;
  }
  if (c.state === 'calling') {
    playTone('back');
    c.backTone = true;
  }
  renderCallBar();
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
  callApplyMic();
  studio.calls.active(true);
  callPrefetchIce();
  clearTimeout(c.tRing);
  // Сразу отмечаем себя в звонке: offer от тех, кто уже там, может прийти раньше state.
  for (const m of c.members) if (m.id === S.me.id) m.state = 'joined';
  callSig('accept');
  callCheck();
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
  callApplyMic();
  callSig('mute', { on: c.muted });
  renderCallBar();
}

function addToCall(uid) {
  if (!CALL) return;
  callSig('add', { to: uid });
  closeAddMenu();
}

async function removeFromCall(uid) {
  if (!CALL) return;
  const ok = await modal({ title: tr('Убрать из звонка?'), body: tr('{0} больше не будет в этом звонке. Позвать снова можно кнопкой "Добавить".', callName(uid)), ok: tr('Убрать'), danger: true });
  if (ok && CALL) callSig('remove', { user: uid });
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
  pttDown = false;
  pttHeld.clear();
  pttSent = '';
  pttGlobal = false;
  stopTone();
  closeAddMenu();
  if (!c) return;
  for (const t of ['tRing', 'tConnect', 'tLost', 'tSync']) clearTimeout(c[t]);
  for (const p of c.peers.values()) peerClose(p);
  c.peers.clear();
  if (c.local) c.local.getTracks().forEach((t) => t.stop());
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
  // Собеседник сдался раньше нас (его таймер соединения сработал первым): для нас это
  // тоже "не удалось соединиться", а не обычное завершение.
  if (reason === 'hangup' && !c.started && c.state === 'connecting') reason = 'failed';
  if (c.peers.size) callReportMake(c, reason);
  callCleanup();
  // Для одного собеседника пишем его имя, для группы того, кто звал.
  const others = callOthers(c);
  const who = others.length === 1 ? callName(others[0].id) : callName(c.from || c.host);
  const missed = c.dir === 'in' && !c.started && (reason === 'cancelled' || reason === 'no_answer');
  if (c.started || missed || reason !== 'elsewhere') playTone('end');
  const text = missed
    ? tr('Пропущенный звонок: {0}', callName(c.from || c.host))
    : {
        hangup: c.started ? tr('Звонок завершён, {0}', callDuration(c)) : '',
        declined: c.dir === 'out' ? tr('{0}: звонок отклонён', who) : '',
        busy: tr('{0} сейчас в другом звонке', who),
        offline: tr('{0} не в сети', who),
        no_answer: c.dir === 'out' ? tr('{0} не отвечает', who) : '',
        lost: tr('Связь пропала, звонок завершён'),
        failed: tr('Не удалось соединиться. Подробности: Настройки, Приложение, Звонки.'),
        elsewhere: tr('Звонок принят на другом устройстве'),
        removed: tr('Вас убрали из звонка'),
        in_call: tr('Сначала завершите текущий звонок.'),
        no_access: tr('Нет доступа к этой переписке.'),
        muted: errText('muted'),
        rate_limited: tr('Слишком много звонков подряд. Подождите минуту.'),
      }[reason];
  if (text) toast(text);
}

// ---------- события сервера ----------

function callSetMembers(c, ev) {
  if (Array.isArray(ev.members)) c.members = ev.members.map((m) => ({ id: m.id, state: m.state, by: m.by }));
  if (ev.host) c.host = ev.host;
  // Кто ушёл из звонка: его соединение больше не нужно.
  const ids = new Set(callJoined(c));
  for (const [uid, p] of c.peers) {
    if (!ids.has(uid)) {
      peerClose(p);
      c.peers.delete(uid);
    }
  }
}

const LEFT_TEXT = {
  declined: '{0}: звонок отклонён',
  no_answer: '{0} не отвечает',
  lost: 'Связь с {0} пропала',
  hangup: '{0} больше не в звонке',
  removed: '{0} больше не в звонке',
};

// Отправитель сигнала: поле from, а у старого сервера без него единственный собеседник.
function callFrom(c, ev) {
  if (ev.from) return ev.from;
  const others = callJoined(c).filter((id) => id !== S.me.id);
  return others.length === 1 ? others[0] : 0;
}

function onCallEvent(ev) {
  const c = CALL;
  const mine = c && c.id === ev.call;
  switch (ev.op) {
    case 'invite': {
      if (mine) {
        clearTimeout(c.tSync);
        return;
      }
      if (c) return; // сервер сам ответит звонящему "занято"; сюда попадает только гонка
      const members = Array.isArray(ev.members) ? ev.members : [{ id: ev.from, state: 'joined' }, { id: S.me.id, state: 'ringing' }];
      CALL = newCall({ id: ev.call, from: ev.from, host: ev.host || ev.from, dir: 'in', kind: ev.kind || 'audio', state: 'incoming', members });
      CALL.tRing = setTimeout(() => {
        if (CALL && CALL.id === ev.call && CALL.state === 'incoming') callEnded('no_answer');
      }, CALL_RING_MS + 5000);
      playTone('ring');
      renderCallBar();
      callHeader();
      break;
    }
    case 'ringing':
    case 'accept': // для приложения 0.9.7, у нас вместо него peer
      break;
    case 'state': {
      if (!mine) return;
      const before = new Set(c.members.map((m) => m.id));
      const wasGroup = callIsGroup(c);
      callSetMembers(c, ev);
      if (ev.left && ev.left.user !== S.me.id && (wasGroup || callIsGroup(c)) && before.has(ev.left.user)) {
        const t = LEFT_TEXT[ev.left.reason];
        if (t) toast(tr(t, callName(ev.left.user)));
      }
      callLimitBitrate(c);
      callCheck();
      break;
    }
    case 'peer': {
      // Человек взял трубку: offer ему шлём мы.
      if (!mine || !ev.user || ev.user === S.me.id) return;
      if (!c.members.some((m) => m.id === ev.user)) c.members.push({ id: ev.user, state: 'joined' });
      for (const m of c.members) if (m.id === ev.user) m.state = 'joined';
      const p = peerFor(c, ev.user, true);
      peerQueue(p, (pp) => peerOffer(pp, false));
      callCheck();
      break;
    }
    case 'sdp': {
      const from = mine && callFrom(c, ev);
      if (!from || !ev.sdp) return;
      const p = peerFor(c, from, false);
      peerQueue(p, (pp) => peerOnSdp(pp, ev.sdp));
      break;
    }
    case 'ice': {
      const from = mine && callFrom(c, ev);
      if (!from || !ev.cand) return;
      const p = peerFor(c, from, false);
      const typ = /\btyp (\w+)/.exec(String(ev.cand.candidate || ''));
      p.rc = p.rc || {};
      if (typ) p.rc[typ[1]] = (p.rc[typ[1]] || 0) + 1;
      peerQueue(p, async (pp) => {
        if (pp.pc && pp.pc.remoteDescription) await pp.pc.addIceCandidate(ev.cand).catch(() => {});
        else pp.iceQ.push(ev.cand);
      });
      break;
    }
    case 'mute': {
      const from = mine && callFrom(c, ev);
      const p = from && c.peers.get(from);
      if (!p) return;
      p.peerMuted = !!ev.on;
      renderCallBar();
      break;
    }
    case 'restart': {
      const from = mine && callFrom(c, ev);
      const p = from && c.peers.get(from);
      if (p && p.offerer && Date.now() - (p.lastRestart || 0) > 2000) peerRestart(p);
      break;
    }
    case 'resumed': {
      // У участника переподключился чат: часть сигналов могла потеряться.
      if (!mine) return;
      const ps = ev.user ? [c.peers.get(ev.user)] : [...c.peers.values()];
      for (const p of ps) if (p && p.pc && p.pc.connectionState !== 'connected') peerRestart(p);
      break;
    }
    case 'notadded': {
      if (!mine) return;
      const who = callName(ev.to);
      const text = {
        busy: tr('{0} сейчас в другом звонке', who),
        offline: tr('{0} не в сети', who),
        full: tr('В звонке уже {0} человек, больше нельзя.', CALL_MAX),
        old_app: tr('{0}: нужно обновить приложение, чтобы звонить группой', ev.user ? callName(ev.user) : who),
        not_host: tr('Добавлять людей может только тот, кто начал звонок.'),
        no_access: tr('Нет доступа к этой переписке.'),
        rate_limited: tr('Слишком много звонков подряд. Подождите минуту.'),
      }[ev.reason];
      toast(text || errText(ev.reason));
      break;
    }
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
      callSetMembers(c, ev);
      for (const p of c.peers.values()) if (p.pc && p.pc.connectionState !== 'connected') peerRestart(p);
      callCheck();
      break;
    case 'end':
      if (mine) callEnded(ev.reason);
      break;
  }
}

function callsReady(ev) {
  CALLS_ON = !!ev.calls;
  CALLS_GROUP = ev.calls >= 2;
  if (CALLS_GROUP) studio.calls.send({ op: 'hello', v: 2 });
}

function callsSignedOut() {
  if (CALL) callCleanup();
}

// ---------- интерфейс ----------

const CALL_ICONS = {
  phone: '<svg viewBox="0 0 24 24"><path d="M6.6 3.5l2.6 3.4-1.6 2.3c1 2.2 2.9 4.1 5.2 5.2l2.3-1.6 3.4 2.6-1.3 3.1c-.3.6-.9 1-1.6.9C9.8 18.8 5.2 14.2 4.6 8.4c-.1-.7.3-1.3.9-1.6z"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  micOff: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M4 4l16 16"/></svg>',
  add: '<svg viewBox="0 0 24 24"><circle cx="10" cy="8" r="4"/><path d="M3 21c.8-3.6 3.6-6 7-6 1.3 0 2.5.3 3.5.9M18 14v7M14.5 17.5h7"/></svg>',
};

function callIco(name) {
  const s = h('span', { class: 'call-ico' });
  s.innerHTML = CALL_ICONS[name];
  return s;
}

/** Кнопка в шапке личной переписки (app.js, renderHeader). */
function callButton(u) {
  if (!CALLS_ON || !u || !S.me || u.id === S.me.id) return null;
  const c = CALL;
  const here = c && c.members.some((m) => m.id === u.id);
  // Идёт свой звонок: из лички можно позвать этого человека.
  if (c && !here && CALLS_GROUP && c.host === S.me.id && c.state !== 'incoming' && c.members.length < CALL_MAX) {
    const btn = h('button', { class: 'btn btn-s call-btn', type: 'button', title: tr('Позвать в текущий звонок') }, callIco('add'), h('span', { text: tr('Позвать в звонок') }));
    btn.disabled = !u.online;
    btn.onclick = () => addToCall(u.id);
    return btn;
  }
  const btn = h('button', { class: 'btn btn-s call-btn', type: 'button' }, callIco('phone'), h('span', { text: here ? tr('Идёт звонок') : tr('Позвонить') }));
  if (here || c) btn.disabled = true;
  else if (!u.online) {
    btn.disabled = true;
    btn.title = tr('{0} не в сети', u.name);
  } else btn.title = tr('Голосовой звонок');
  btn.onclick = () => startCall(u.id);
  return btn;
}

let callTick = 0;
let callTicks = 0;
let callLevelTick = 0;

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

function callTitle(c) {
  const others = callOthers(c);
  if (c.state === 'incoming') {
    const from = callName(c.from || c.host);
    return others.length > 1 ? tr('{0} зовёт в групповой звонок', from) : from;
  }
  return others.map((m) => callName(m.id)).join(', ');
}

let addMenu = null;

function closeAddMenu() {
  if (addMenu) addMenu.remove();
  addMenu = null;
  document.removeEventListener('mousedown', addMenuOutside, true);
}

function addMenuOutside(e) {
  if (addMenu && !addMenu.contains(e.target) && !e.target.closest('.call-add')) closeAddMenu();
}

function openAddMenu(btn) {
  if (addMenu) {
    closeAddMenu();
    return;
  }
  const c = CALL;
  const inCall = new Set(c.members.map((m) => m.id));
  const list = [...S.users.values()].filter((u) => u.id !== S.me.id && !inCall.has(u.id)).sort((a, b) => b.online - a.online || a.name.localeCompare(b.name, 'ru'));
  addMenu = h('div', { class: 'call-menu' });
  if (!list.length) addMenu.append(h('div', { class: 'muted small call-menu-empty', text: tr('Звать больше некого.') }));
  for (const u of list) {
    const b = h('button', { class: 'call-menu-item', type: 'button', onclick: () => addToCall(u.id) },
      h('span', { class: 'presence' + (u.online ? ' on' : '') }, avatar(u, 24)),
      h('span', { class: 'grow', text: u.name }),
      u.online ? null : h('span', { class: 'muted small', text: tr('не в сети') }));
    b.disabled = !u.online;
    addMenu.append(b);
  }
  const r = btn.getBoundingClientRect();
  addMenu.style.top = r.bottom + 6 + 'px';
  addMenu.style.left = Math.max(8, r.right - 240) + 'px';
  document.body.append(addMenu);
  setTimeout(() => document.addEventListener('mousedown', addMenuOutside, true));
}

function callChip(c, m) {
  const u = callUser(m.id);
  const p = c.peers.get(m.id);
  let note = '';
  if (m.state === 'ringing') note = tr('звоним');
  else if (p && p.state === 'reconnecting') note = tr('нет связи');
  else if (p && p.bad) note = tr('плохая связь');
  const chip = h('span', { class: 'call-chip' + (m.state === 'ringing' ? ' is-ringing' : '') + (m.id === c.host ? ' is-host' : ''), title: m.id === c.host ? tr('{0} ведёт звонок', u.name) : u.name },
    avatar(u, 22),
    h('span', { class: 'call-chip-name', text: u.name }),
    p && p.peerMuted ? callIco('micOff') : null,
    note ? h('span', { class: 'call-chip-note', text: note }) : null);
  chip.dataset.uid = String(m.id);
  if (c.host === S.me.id && c.state !== 'incoming') {
    chip.append(h('button', { class: 'call-chip-x', type: 'button', title: m.state === 'ringing' ? tr('Отменить вызов') : tr('Убрать из звонка'), text: 'x', onclick: () => (m.state === 'ringing' ? callSig('remove', { user: m.id }) : removeFromCall(m.id)) }));
  }
  return chip;
}

function renderCallBar() {
  let bar = $('call-bar');
  const c = CALL;
  if (!c) {
    if (bar) bar.remove();
    clearInterval(callTick);
    clearInterval(callLevelTick);
    callTick = callLevelTick = 0;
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
      if (++callTicks % 2 === 0) {
        callStats();
        callDiag();
      }
      callWatch();
    }, 1000);
    callLevelTick = setInterval(callLevels, 250);
  }
  const others = callOthers(c);
  const group = others.length > 1;
  const mainUser = callUser(c.state === 'incoming' ? c.from || c.host : others.length ? others[0].id : c.host);
  bar.className = 'call-bar' + (c.state === 'incoming' ? ' is-incoming' : '') + ((c.bad && !group) || c.state === 'reconnecting' ? ' is-bad' : '') + (group ? ' is-group' : '');
  bar.innerHTML = '';
  const notes = [];
  if (!group) {
    const p = others[0] && c.peers.get(others[0].id);
    if (p && p.peerMuted) notes.push(tr('у собеседника выключен микрофон'));
    if (c.bad && c.state === 'active') notes.push(tr('плохая связь'));
  }
  if (c.state !== 'incoming' && c.local && CALL_PREFS.mic === 'ptt') notes.push(tr('говорите, удерживая {0}', keyName(CALL_PREFS.key)));
  const state = h('span', { id: 'call-state', class: 'call-state', text: callStateText(c) });
  if (c.started) state.title = c.relay ? tr('Звук идёт через сервер') : tr('Звук идёт напрямую');
  const row = h('div', { class: 'call-row' });
  const who = h('button', { class: 'call-who', type: 'button' },
    avatar(mainUser, 34),
    h('span', { class: 'call-text' },
      h('b', { text: callTitle(c) }),
      h('span', { class: 'call-line' }, state, notes.length ? h('span', { class: 'call-note', text: ' · ' + notes.join(', ') }) : null),
    ),
  );
  if (!group) {
    who.title = tr('Открыть переписку');
    who.onclick = () => {
      setView('chat');
      openRoom(dmId(S.me.id, mainUser.id));
    };
  }
  row.append(who);
  if (c.state === 'incoming') {
    row.append(
      h('button', { class: 'btn call-accept', type: 'button', onclick: acceptCall }, callIco('phone'), h('span', { text: tr('Принять') })),
      h('button', { class: 'btn btn-danger', type: 'button', text: tr('Отклонить'), onclick: declineCall }),
    );
  } else {
    if (CALLS_GROUP && c.host === S.me.id && c.members.length < CALL_MAX) {
      row.append(h('button', { class: 'btn btn-ico call-add', type: 'button', title: tr('Добавить в звонок'), onclick: (e) => openAddMenu(e.currentTarget) }, callIco('add')));
    }
    if (CALL_PREFS.mic === 'ptt') {
      const ptt = h('button', { id: 'call-ptt', class: 'btn call-ptt' + (pttDown ? ' is-on' : ''), type: 'button', title: tr('Держите, пока говорите. Клавиша: {0}', keyName(CALL_PREFS.key)) }, callIco('mic'), h('span', { text: tr('Говорить') }));
      ptt.disabled = !c.local;
      ptt.addEventListener('pointerdown', (e) => {
        ptt.setPointerCapture(e.pointerId);
        setPtt(true);
      });
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) ptt.addEventListener(ev, () => setPtt(false));
      row.append(ptt);
    } else {
      const mute = h('button', { class: 'btn btn-ico call-mute' + (c.muted ? ' is-on' : ''), type: 'button', title: c.muted ? tr('Включить микрофон') : tr('Выключить микрофон'), onclick: toggleMute }, callIco(c.muted ? 'micOff' : 'mic'));
      mute.disabled = !c.local;
      row.append(mute);
    }
    row.append(
      h('button', { class: 'btn btn-s call-mode', type: 'button', title: tr('Режим микрофона: всегда включён или только пока держите кнопку'), text: CALL_PREFS.mic === 'ptt' ? tr('по кнопке') : tr('всегда'), onclick: () => setCallMicMode(CALL_PREFS.mic === 'ptt' ? 'open' : 'ptt') }),
      h('button', { class: 'btn btn-danger', type: 'button', text: c.state === 'calling' && !group ? tr('Отменить звонок') : group ? tr('Выйти из звонка') : tr('Завершить'), onclick: hangUp }),
    );
  }
  bar.append(row);
  if (group) bar.append(h('div', { class: 'call-chips' }, ...others.map((m) => callChip(c, m))));
}

// Кнопка "Позвонить" в шапке переписки зависит от того, идёт ли звонок.
function callHeader() {
  if (S.me && S.view === 'chat' && S.room.startsWith('dm:')) renderHeader();
}

// Настройки, вкладка "Приложение", карточка "Звонки" (app.js, renderProfile).
const PTT_ADMIN_TEXT = {
  on: 'Помощник от администратора работает.',
  starting: 'Ждём разрешения Windows...',
  declined: 'Windows не дала разрешения.',
  failed: 'Помощник не запустился.',
};

function pttAdminState(status) {
  const el = $('ptt-admin-state');
  if (!el) return;
  const on = !!CALL_PREFS.admin;
  el.textContent = PTT_ADMIN_TEXT[status] ? tr(PTT_ADMIN_TEXT[status]) : on ? tr('Запустится в начале звонка "по кнопке".') : '';
  const btn = $('ptt-admin-start');
  if (btn) btn.hidden = !on || status === 'on' || status === 'starting';
}

studio.calls.onPttStatus((ev) => pttAdminState(ev && ev.status));

function renderCallReport() {
  const box = $('call-report');
  if (!box) return;
  box.innerHTML = '';
  if (!CALL_REPORT) return;
  const text = CALL_REPORT.lines.join('\n');
  box.append(
    h('div', { class: 'field' }, h('span', { text: tr('Последний звонок') }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Скопировать'), onclick: () => call(studio.app.copy(text)).then(() => toast(tr('Скопировано')), () => {}) })),
    h('pre', { class: 'call-report', text }),
  );
}

function hopText(i) {
  let t;
  if (!i.checked) t = i.error ? tr('не удалось проверить') : tr('ещё не проверялось');
  else if (i.throttled) t = tr('поток замирает после') + ' ' + bytesText(i.bytes);
  else t = tr('замедления нет');
  if (i.limit > 0) t += ', ' + tr('режим включён') + ' (' + tr('смена соединения каждые') + ' ' + bytesText(Math.round(i.limit * 0.5)) + ')';
  else if (i.mode === 'off') t += ', ' + tr('режим выключен');
  return t;
}

function hopStateText() {
  const st = $('hop-state');
  if (st) st.textContent = tr('Сейчас') + ': ' + hopText(HOP);
}

function renderCallSettings(s) {
  const box = $('call-settings');
  if (!box) return;
  CALL_PREFS.mic = s.callMic || 'open';
  CALL_PREFS.key = s.callPttKey || 'ControlRight';
  CALL_PREFS.admin = !!s.callPttAdmin;
  CALL_PREFS.hop = s.callHop || 'auto';
  box.innerHTML = '';
  const keyBtn = h('button', { class: 'btn btn-s', type: 'button', text: keyName(CALL_PREFS.key) });
  keyBtn.onclick = () => {
    if (keyCapture) return;
    keyBtn.textContent = tr('Нажмите клавишу, сочетание или кнопку мыши... (Esc: отмена)');
    keyCapture = {
      seen: new Set(),
      done: async (spec) => {
        if (spec && /^[A-Za-z0-9]{2,24}(\+[A-Za-z0-9]{2,24}){0,3}$/.test(spec)) {
          CALL_PREFS.key = spec;
          pttHeld.clear();
          setPtt(false);
          await studio.settings.set({ callPttKey: spec });
        }
        keyBtn.textContent = keyName(CALL_PREFS.key);
        callPttSync();
        renderCallBar();
      },
    };
  };
  const admin = h('input', { type: 'checkbox' });
  admin.checked = CALL_PREFS.admin;
  admin.onchange = async () => {
    CALL_PREFS.admin = admin.checked;
    await studio.settings.set({ callPttAdmin: admin.checked });
    const r = await studio.calls.pttAdmin(admin.checked ? 'start' : 'stop');
    pttAdminState(r && r.ok ? r.data : 'failed');
  };
  const relay = h('input', { type: 'checkbox' });
  relay.checked = CALL_PREFS.relayOnly;
  relay.onchange = async () => {
    CALL_PREFS.relayOnly = relay.checked;
    await studio.settings.set({ callRelayOnly: relay.checked });
  };
  const hopBtn = h('button', { class: 'btn btn-s', type: 'button', text: tr('Проверить') });
  hopBtn.onclick = async () => {
    hopBtn.disabled = true;
    const st = $('hop-state');
    if (st) st.textContent = tr('Проверяю...');
    const r = await studio.calls.hopCheck();
    hopBtn.disabled = false;
    if (r && r.ok && r.data) HOP = r.data;
    hopStateText();
  };
  const start = h('button', { id: 'ptt-admin-start', class: 'btn btn-s', type: 'button', text: tr('Запустить сейчас') });
  start.onclick = async () => {
    const r = await studio.calls.pttAdmin('start');
    pttAdminState(r && r.ok ? r.data : 'failed');
  };
  box.append(
    h('div', { class: 'field' }, h('span', { text: tr('Микрофон в звонке') }),
      segOf([['open', tr('Всегда включён')], ['ptt', tr('По кнопке')]], CALL_PREFS.mic, (v) => setCallMicMode(v))),
    h('div', { class: 'field' }, h('span', { text: tr('Клавиша "говорить"') }), keyBtn),
    h('p', { class: 'muted small', text: tr('"По кнопке": вас слышно, только пока держите клавишу или кнопку "Говорить" в полоске звонка. Подойдёт любая клавиша, сочетание с Ctrl, Alt или Shift (держать все сразу) и средняя или боковые кнопки мыши. Клавиша работает и когда приложение свёрнуто или открыта другая программа, при этом та программа её тоже получает. Поэтому лучше выбрать ту, что там ничего не делает: правый Ctrl, F-клавиши, боковую кнопку мыши. Режим можно сменить и во время звонка.') }),
    h('label', { class: 'check' }, admin, ' ', tr('Работать и в играх и программах, запущенных от администратора')),
    h('p', { class: 'muted small' }, h('span', { id: 'ptt-admin-state' }), ' ', start),
    h('p', { class: 'muted small', text: tr('Такие окна Windows закрывает от обычных программ. Для них студия запускает от администратора отдельный маленький процесс без окна, который слушает только эту клавишу. Windows спросит разрешение один раз за запуск студии. Закрыли студию: процесс закрывается вместе с ней.') }),
    h('div', { class: 'field' }, h('span', { text: tr('Обход замедления') }),
      segOf([['auto', tr('Авто')], ['on', tr('Всегда')], ['off', tr('Выключен')]], CALL_PREFS.hop, async (v) => {
        CALL_PREFS.hop = v;
        await studio.settings.set({ callHop: v });
      })),
    h('p', { class: 'muted small' }, h('span', { id: 'hop-state' }), ' ', hopBtn),
    h('p', { class: 'muted small', text: tr('Некоторые провайдеры в России, чаще мобильные, пропускают через одно соединение с сервером только около 16 КБ, потом оно замирает. Чат это почти не замечает, а звонок обрывается. В этом режиме студия меняет соединение раньше, чем его заморозят, и докачивает то, что не дошло, а звук сжимается сильнее. "Авто": студия сама проверяет при входе и перед звонком, включать ли.') }),
    h('label', { class: 'check' }, relay, ' ', tr('Звук только через сервер (проверка связи)')),
    h('p', { class: 'muted small', text: tr('Обычно звук идёт напрямую, а через сервер только когда напрямую нельзя, например у мобильного интернета. Галочка заставляет звук идти через сервер, даже если вы в одной сети. Так этот путь можно проверить дома. Достаточно поставить у одного из двоих. Действует со следующего звонка.') }),
    h('div', { id: 'call-report' }),
  );
  renderCallReport();
  hopStateText();
  studio.calls.pttAdmin('status').then((r) => pttAdminState(r && r.ok ? r.data : ''), () => pttAdminState(''));
}

// Закрыли окно посреди звонка: остальные сразу узнают, а не через 40 с.
window.addEventListener('beforeunload', () => {
  if (CALL) callSig(CALL.state === 'incoming' ? 'decline' : 'hangup');
});
