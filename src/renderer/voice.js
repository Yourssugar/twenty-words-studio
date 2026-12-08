// Голос в чатах.
//
// Озвучка: синтезатор речи, который уже есть в системе (speechSynthesis), без сервера и интернета.
//   - Кнопка "прочитать" у чужих сообщений и у ответов ассистента, повторное нажатие "стоп".
//   - Галочка "Читать вслух новые сообщения" (Профиль, Приложение): новое сообщение читается
//     один раз, когда человек его правда видит: окно активно, нужный раздел открыт, строка
//     на экране. Свои сообщения не читаются.
// Голосовой ввод: зажать кнопку микрофона и говорить (или нажать, сказать, нажать ещё раз).
//   Запись в opus (около 3 КБ в секунду) уходит на сервер, там её распознаёт whisper.cpp,
//   текст появляется в поле ввода, чтобы проверить его перед отправкой. Если связи нет,
//   приложение подождёт и отправит запись само.

// ---------- озвучка ----------

const SAY = {
  auto: localStorage.getItem('tw:autoread') === '1',
  fresh: new Map(), // ключ -> текст: новые сообщения, прочитать, когда их увидят
  rows: new Map(), // ключ -> строка переписки, за которой следим
  shown: new Set(), // ключи строк, которые сейчас на экране
  queue: [], // [{ key, text }] куски текста по очереди
  current: '', // ключ того, что читается сейчас
  warned: false,
};

const SAY_ICON = '<svg viewBox="0 0 24 24"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M8 21h8"/></svg>';

// Что читать вслух: без кода, ссылок и разметки.
function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' Тут блок кода. ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ссылка ')
    .replace(/[#*_>|~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Длинный текст режем по предложениям: так синтезатор не обрывается на середине.
function speakChunks(text) {
  const out = [];
  let cur = '';
  for (const part of text.split(/(?<=[.!?;:])\s+/)) {
    if ((cur + ' ' + part).length > 220 && cur) {
      out.push(cur);
      cur = part;
    } else cur = cur ? cur + ' ' + part : part;
  }
  if (cur) out.push(cur);
  return out;
}

function pickVoice(text) {
  const voices = speechSynthesis.getVoices();
  if (!/[а-яё]/i.test(text)) return null; // не русский текст: голос по умолчанию
  const ru = voices.filter((v) => /^ru/i.test(v.lang));
  if (!ru.length) {
    if (!SAY.warned && voices.length) {
      SAY.warned = true;
      toast('В системе нет русского голоса. Windows: Параметры, Время и язык, Речь, Добавить голоса, Русский.');
    }
    return null;
  }
  return ru.find((v) => v.localService) || ru[0];
}
if (window.speechSynthesis) speechSynthesis.addEventListener('voiceschanged', () => {});

function sayNext() {
  if (speechSynthesis.speaking || speechSynthesis.pending) return;
  const next = SAY.queue.shift();
  if (!next) {
    SAY.current = '';
    sayButtonsUpdate();
    return;
  }
  SAY.current = next.key;
  sayButtonsUpdate();
  const u = new SpeechSynthesisUtterance(next.text);
  const v = pickVoice(next.text);
  if (v) {
    u.voice = v;
    u.lang = v.lang;
  }
  u.onend = u.onerror = () => setTimeout(sayNext, 60);
  speechSynthesis.speak(u);
}

function sayQueue(key, text) {
  const clean = speakable(text);
  if (!clean || !window.speechSynthesis) return;
  for (const t of speakChunks(clean)) SAY.queue.push({ key, text: t });
  sayNext();
}

function sayStop() {
  SAY.queue = [];
  SAY.current = '';
  if (window.speechSynthesis) speechSynthesis.cancel();
  sayButtonsUpdate();
}

// Кнопка "прочитать" у сообщения. key: 'm' + id для чата, 'a' + id для ассистента.
function sayButton(key, text) {
  const b = h('button', { class: 'mini say-btn', type: 'button', dataset: { say: key }, text: SAY.current === key ? 'стоп' : 'прочитать' });
  b.addEventListener('click', () => {
    if (SAY.current === key) {
      sayStop();
      return;
    }
    sayStop();
    SAY.fresh.delete(key);
    sayQueue(key, text);
  });
  return b;
}

function sayButtonsUpdate() {
  for (const b of document.querySelectorAll('.say-btn')) b.textContent = SAY.current === b.dataset.say ? 'стоп' : 'прочитать';
}

// ---------- авточтение ----------

const sayObserver = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const key = e.target.dataset.sayKey;
      if (SAY.rows.get(key) !== e.target) continue;
      if (e.isIntersecting && e.intersectionRatio >= 0.5) SAY.shown.add(key);
      else SAY.shown.delete(key);
    }
    sayCheck();
  },
  { threshold: [0, 0.5, 1] },
);

// Следить за строкой, если это новое сообщение, которое ещё не прочитано.
function sayWatch(row, key) {
  row.dataset.sayKey = key;
  if (!SAY.fresh.has(key)) return;
  const old = SAY.rows.get(key);
  if (old && old !== row) sayObserver.unobserve(old);
  SAY.rows.set(key, row);
  SAY.shown.delete(key);
  sayObserver.observe(row);
}

// Новое сообщение пришло прямо сейчас: прочитать, когда его увидят.
function sayFresh(key, text) {
  if (!SAY.auto || !speakable(text)) return;
  SAY.fresh.set(key, text);
  while (SAY.fresh.size > 30) SAY.fresh.delete(SAY.fresh.keys().next().value);
  // Строка могла отрисоваться раньше, чем дошла очередь до этого обработчика.
  for (const row of document.querySelectorAll('[data-say-key="' + key + '"]')) sayWatch(row, key);
}

function sayCheck() {
  if (!SAY.auto || document.hidden || !document.hasFocus() || MIC.state !== 'idle') return;
  for (const [key, text] of SAY.fresh) {
    const row = SAY.rows.get(key);
    if (!row || !row.isConnected || !SAY.shown.has(key)) continue;
    SAY.fresh.delete(key);
    SAY.rows.delete(key);
    SAY.shown.delete(key);
    sayObserver.unobserve(row);
    sayQueue(key, text);
  }
}
window.addEventListener('focus', sayCheck);
document.addEventListener('visibilitychange', sayCheck);

function setAutoRead(on) {
  SAY.auto = !!on;
  localStorage.setItem('tw:autoread', on ? '1' : '0');
  if (!on) {
    SAY.fresh.clear();
    for (const row of SAY.rows.values()) sayObserver.unobserve(row);
    SAY.rows.clear();
    SAY.shown.clear();
  }
}

// Чат команды и обсуждения карточек: чужие сообщения, пришедшие сейчас.
studio.chat.onEvent((ev) => {
  if (ev.t !== 'msg' || !ev.m || !S.me || ev.m.user === S.me.id || !ev.m.text) return;
  const room = ev.m.room || '';
  if (room.startsWith('ticket:')) return;
  const u = S.users.get(ev.m.user);
  sayFresh('m' + ev.m.id, (u ? u.name + ': ' : '') + ev.m.text);
});

// Ответ ассистента.
studio.ai.onEvent((ev) => {
  if (ev.t === 'done' && ev.message && ev.message.role === 'assistant') sayFresh('a' + ev.message.id, ev.message.content);
});

// ---------- голосовой ввод ----------

const MIC = {
  state: 'idle', // idle | starting | rec | busy
  rec: null,
  stream: null,
  chunks: [],
  startedAt: 0,
  downAt: 0,
  stopOnUp: false,
  cancelled: false,
  btn: null,
  ta: null,
  timer: null,
  id: '',
};
const MIC_MAX = 120000; // дольше двух минут не пишем
const MIC_MIN = 600;

function micButton(textarea) {
  const btn = h('button', { class: 'btn btn-ico mic-btn', type: 'button', title: 'Голосовой ввод: зажмите и говорите. Или нажмите, скажите и нажмите ещё раз. Esc отменить.' });
  btn.innerHTML = SAY_ICON;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    btn.setPointerCapture(e.pointerId);
    if (MIC.state === 'rec' && MIC.btn === btn) {
      MIC.stopOnUp = true; // второе нажатие в режиме "нажал, сказал, нажал"
      return;
    }
    if (MIC.state !== 'idle') return;
    MIC.downAt = Date.now();
    MIC.stopOnUp = false;
    micStart(btn, textarea);
  });
  btn.addEventListener('pointerup', () => {
    if (MIC.btn !== btn) return;
    const held = Date.now() - MIC.downAt > 400;
    if (MIC.stopOnUp || held) {
      if (MIC.state === 'rec') micStop();
      else if (MIC.state === 'starting') MIC.stopOnUp = true;
    }
  });
  return btn;
}

function micUI() {
  const b = MIC.btn;
  if (!b) return;
  b.classList.toggle('is-rec', MIC.state === 'rec');
  b.classList.toggle('is-busy', MIC.state === 'busy');
  if (MIC.state === 'rec') {
    const s = Math.floor((Date.now() - MIC.startedAt) / 1000);
    b.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  } else if (MIC.state === 'busy') {
    b.textContent = '...';
  } else {
    b.innerHTML = SAY_ICON;
    b.classList.remove('is-waiting');
  }
}

async function micStart(btn, ta) {
  MIC.state = 'starting';
  MIC.btn = btn;
  MIC.ta = ta;
  MIC.cancelled = false;
  sayStop(); // не читаем вслух поверх записи
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    MIC.state = 'idle';
    micUI();
    toast('Нет доступа к микрофону. Проверьте, что он подключён и разрешён: Параметры Windows, Конфиденциальность, Микрофон.');
    return;
  }
  const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 24000 });
  MIC.rec = rec;
  MIC.stream = stream;
  MIC.chunks = [];
  rec.ondataavailable = (e) => e.data && e.data.size && MIC.chunks.push(e.data);
  rec.onstop = micDone;
  rec.start(1000);
  MIC.startedAt = Date.now();
  MIC.state = 'rec';
  micUI();
  MIC.timer = setInterval(() => {
    micUI();
    if (Date.now() - MIC.startedAt > MIC_MAX) micStop();
  }, 250);
  if (MIC.stopOnUp) micStop(); // кнопку отпустили, пока включался микрофон
}

function micStop(cancel = false) {
  if (MIC.state !== 'rec') return;
  MIC.cancelled = cancel;
  clearInterval(MIC.timer);
  MIC.state = 'busy';
  micUI();
  try {
    MIC.rec.stop();
  } catch {
    micDone();
  }
  for (const t of MIC.stream.getTracks()) t.stop();
}

async function micDone() {
  const long = Date.now() - MIC.startedAt;
  const blob = new Blob(MIC.chunks, { type: 'audio/webm' });
  MIC.rec = null;
  MIC.stream = null;
  MIC.chunks = [];
  if (MIC.cancelled || long < MIC_MIN || blob.size < 200) {
    if (!MIC.cancelled) toast('Зажмите кнопку и говорите, отпустите, когда закончите.');
    MIC.state = 'idle';
    micUI();
    sayCheck();
    return;
  }
  MIC.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const r = await call(studio.voice.transcribe(MIC.id, bytes, 'audio/webm'));
    const text = (r && r.text) || '';
    if (!text) toast('Не расслышал. Попробуйте ещё раз, поближе к микрофону.');
    else micInsert(MIC.ta, text);
  } catch (err) {
    toast(errText(err.code));
  } finally {
    MIC.state = 'idle';
    micUI();
    sayCheck();
  }
}

// Текст в поле ввода: туда, где курсор, с пробелом от соседнего текста.
function micInsert(ta, text) {
  if (!ta || !ta.isConnected) return;
  // Курсор в поле ставил сам человек: вставляем туда, иначе в конец.
  const here = document.activeElement === ta;
  const a = here ? ta.selectionStart : ta.value.length;
  const b = here ? ta.selectionEnd : ta.value.length;
  const before = ta.value.slice(0, a);
  const after = ta.value.slice(b);
  const pre = before && !/\s$/.test(before) ? ' ' : '';
  const post = after && !/^\s/.test(after) ? ' ' : '';
  ta.value = before + pre + text + post + after;
  const pos = (before + pre + text).length;
  ta.focus();
  ta.setSelectionRange(pos, pos);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

studio.voice.onState((s) => {
  if (s.id === MIC.id && MIC.btn) {
    MIC.btn.classList.toggle('is-waiting', s.state === 'waiting');
    MIC.btn.title = s.state === 'waiting' ? 'Нет связи, запись ждёт и уйдёт сама' : MIC.btn.title;
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && MIC.state === 'rec') {
    e.preventDefault();
    micStop(true);
  }
});
window.addEventListener('blur', () => {
  // Окно потеряло фокус посреди удержания кнопки: отпускания не будет, останавливаем.
  if (MIC.state === 'rec' && !MIC.stopOnUp && Date.now() - MIC.downAt > 400) micStop();
});

// Кнопки микрофона в постоянных полях ввода: чат и ассистент. Обсуждения карточек
// добавляют свою сами (home.js, topicComposer).
for (const [form, ta] of [['composer', 'composer-text'], ['ai-composer', 'ai-text']]) {
  const f = $(form);
  const send = f && f.querySelector('button[type="submit"]');
  if (send) send.before(micButton($(ta)));
}

// Галочка авточтения в Профиле.
{
  const box = $('set-autoread');
  if (box) {
    box.checked = SAY.auto;
    box.addEventListener('change', (e) => setAutoRead(e.target.checked));
  }
}
