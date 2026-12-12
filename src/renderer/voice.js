// Голос в чатах.
//
// Озвучка: синтезатор речи, который уже есть в системе (speechSynthesis), или скачанный голос
// Piper (Настройки, Нейросети, "Чтение вслух"). Всё на этом компьютере, без сервера и интернета.
//   - Кнопка "прочитать" у чужих сообщений и у ответов ассистента, повторное нажатие "стоп".
//   - Галочка "Читать вслух новые сообщения" (Настройки, Нейросети): новое сообщение читается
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
    .replace(/```[\s\S]*?```/g, tr(' Тут блок кода. '))
    .replace(/`([^`]*)`/g, '$1')
    .replace(/https?:\/\/\S+/g, tr(' ссылка '))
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
      toast(tr('В системе нет русского голоса. Windows: Параметры, Время и язык, Речь, Добавить голоса, Русский.'));
    }
    return null;
  }
  return ru.find((v) => v.localService) || ru[0];
}
if (window.speechSynthesis) speechSynthesis.addEventListener('voiceschanged', () => {});

// ---------- голоса Piper ----------
// Скачиваются в настройках нейросетей и работают без интернета, синтез на этом компьютере (src/main/tts.js).
// Для русского и английского текста свой выбор: 'system' (голос Windows) или 'id:номер голоса'.

const TTS = {
  list: null, // { supported, engine, voices: [...] }
  progress: new Map(), // id голоса -> { phase, got, size }
  audio: null,
  playing: false,
  gen: 0, // растёт при "стоп": опоздавший звук не играет
  failed: false,
};

const TTS_ERRORS = {
  network: tr('Не удалось скачать голос: нет связи с GitHub.'),
  download_failed: tr('Файл голоса не нашёлся на GitHub. Попробуйте позже.'),
  bad_package: tr('Скачанный файл не совпал с ожидаемым. Попробуйте ещё раз.'),
  cancelled: tr('Загрузка отменена.'),
  tts_unpack: tr('Не получилось распаковать голос. Нужна Windows 10 или новее.'),
  tts_unsupported: tr('Голоса Piper работают только в Windows 10 и 11 (64 бита).'),
  tts_not_installed: tr('Голос не скачан. Настройки, Нейросети, "Чтение вслух".'),
  tts_failed: tr('Голос Piper не сработал, читаю голосом Windows.'),
};
const ttsErr = (code) => TTS_ERRORS[code] || errText(code);

const TTS_SAMPLE = {
  ru: 'Привет! Так я буду читать новые сообщения в чате.',
  en: 'Hi! This is how I will read new messages in the chat.',
};

const ttsPref = (lang) => localStorage.getItem('tw:tts-' + lang) || 'system';

function ttsPick(text) {
  if (!TTS.list || !TTS.list.engine) return null;
  const pref = ttsPref(/[а-яё]/i.test(text) ? 'ru' : 'en');
  if (pref === 'system') return null;
  const [voice, sid] = pref.split(':');
  const v = TTS.list.voices.find((x) => x.id === voice && x.installed);
  return v ? { voice, sid: Number(sid) || 0 } : null;
}

function ttsFetch(item) {
  if (!item.wav) item.wav = call(studio.tts.speak(item.p.voice, item.p.sid, item.text));
  return item.wav;
}

async function sayPiper(item) {
  const gen = TTS.gen;
  TTS.playing = true;
  let wav;
  try {
    wav = await ttsFetch(item);
  } catch (err) {
    if (gen !== TTS.gen) return;
    TTS.playing = false;
    if (!TTS.failed) {
      TTS.failed = true;
      toast(err.code === 'tts_not_installed' ? ttsErr(err.code) : TTS_ERRORS.tts_failed);
    }
    item.p = null; // этот кусок прочитает голос Windows
    SAY.queue.unshift(item);
    sayNext();
    return;
  }
  if (gen !== TTS.gen) return;
  // Пока играет этот кусок, следующий уже готовится: так нет паузы между предложениями.
  const nxt = SAY.queue[0];
  if (nxt) {
    if (nxt.p === undefined) nxt.p = ttsPick(nxt.text);
    if (nxt.p) ttsFetch(nxt).catch(() => {});
  }
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
  const a = new Audio(url);
  TTS.audio = a;
  const done = () => {
    URL.revokeObjectURL(url);
    if (TTS.audio !== a) return;
    TTS.audio = null;
    TTS.playing = false;
    setTimeout(sayNext, 60);
  };
  a.onended = done;
  a.onerror = done;
  a.play().catch(done);
}

function ttsPreview(voice, sid, lang) {
  sayStop();
  SAY.queue.push({ key: 'tts-preview', text: TTS_SAMPLE[lang], p: { voice, sid } });
  sayNext();
}

async function ttsLoad() {
  try {
    TTS.list = await call(studio.tts.list());
  } catch {
    TTS.list = null;
  }
  renderTtsSettings();
}

function sayNext() {
  if (TTS.playing || speechSynthesis.speaking || speechSynthesis.pending) return;
  const next = SAY.queue.shift();
  if (!next) {
    SAY.current = '';
    sayButtonsUpdate();
    return;
  }
  SAY.current = next.key;
  sayButtonsUpdate();
  if (next.p === undefined) next.p = ttsPick(next.text);
  if (next.p) {
    sayPiper(next);
    return;
  }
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
  TTS.gen++;
  TTS.playing = false;
  if (TTS.audio) TTS.audio.pause();
  TTS.audio = null;
  if (window.speechSynthesis) speechSynthesis.cancel();
  sayButtonsUpdate();
}

// Кнопка "прочитать" у сообщения. key: 'm' + id для чата, 'a' + id для ассистента.
function sayButton(key, text) {
  const b = h('button', { class: 'mini say-btn', type: 'button', dataset: { say: key }, text: SAY.current === key ? tr('стоп') : tr('прочитать') });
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
  for (const b of document.querySelectorAll('.say-btn')) b.textContent = SAY.current === b.dataset.say ? tr('стоп') : tr('прочитать');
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
  const btn = h('button', { class: 'btn btn-ico mic-btn', type: 'button', title: tr('Голосовой ввод: зажмите и говорите. Или нажмите, скажите и нажмите ещё раз. Esc отменить.') });
  btn.innerHTML = SAY_ICON;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    btn.setPointerCapture(e.pointerId);
    if (MIC.state === 'rec' && MIC.btn === btn) {
      MIC.stopOnUp = true; // второе нажатие в режиме "нажал, сказал, нажал"
      return;
    }
    if (MIC.state !== 'idle' || (typeof CP !== 'undefined' && CP.rec)) return; // идёт запись голосового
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
    toast(tr('Нет доступа к микрофону. Проверьте, что он подключён и разрешён: Параметры Windows, Конфиденциальность, Микрофон.'));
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
    if (!MIC.cancelled) toast(tr('Зажмите кнопку и говорите, отпустите, когда закончите.'));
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
    if (!text) toast(tr('Не расслышал. Попробуйте ещё раз, поближе к микрофону.'));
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
    MIC.btn.title = s.state === 'waiting' ? tr('Нет связи, запись ждёт и уйдёт сама') : MIC.btn.title;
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

// Галочка авточтения в настройках нейросетей.
{
  const box = $('set-autoread');
  if (box) {
    box.checked = SAY.auto;
    box.addEventListener('change', (e) => setAutoRead(e.target.checked));
  }
}

// ---------- Настройки, Нейросети: голос озвучки ----------

const ttsMb = (n) => Math.round(n / 1048576) + tr(' МБ');

// Голос LibriTTS: номер в своей группе (женские или мужские) -> номер диктора в модели.
function libriSid(v, group, n) {
  const list = (v.groups && v.groups[group]) || [];
  return list[Math.max(0, Math.min(list.length - 1, n - 1))] || 0;
}
function libriLabel(v, sid) {
  for (const g of ['f', 'm']) {
    const i = ((v.groups && v.groups[g]) || []).indexOf(sid);
    if (i >= 0) return (g === 'f' ? tr('женский') : tr('мужской')) + ' ' + (i + 1);
  }
  return '№' + sid;
}

function ttsVoiceLabel(v, sid) {
  if (v.speakers > 1) return v.name + ', ' + libriLabel(v, sid);
  return v.name + (v.gender ? ' (' + (v.gender === 'f' ? tr('женский') : tr('мужской')) + ')' : '');
}

function renderTtsSettings() {
  const box = $('tts-settings');
  if (!box) return;
  box.innerHTML = '';
  const L = TTS.list;
  if (!L) return;
  if (!L.supported) {
    box.append(h('p', { class: 'muted small', text: TTS_ERRORS.tts_unsupported }));
    return;
  }
  // Какой голос читает русский и какой английский текст.
  const pickers = h('div', { class: 'tts-pickers' });
  for (const [lang, label] of [['ru', tr('Русский текст')], ['en', tr('Английский текст')]]) {
    const sel = h('select', {});
    sel.append(h('option', { value: 'system', text: tr('Голос Windows') }));
    for (const v of L.voices.filter((x) => x.lang === lang && x.installed)) {
      const sid = v.speakers > 1 ? Number(localStorage.getItem('tw:tts-sid-' + v.id)) || libriSid(v, 'f', 1) : 0;
      sel.append(h('option', { value: v.id + ':' + sid, text: ttsVoiceLabel(v, sid) }));
    }
    const cur = ttsPref(lang);
    sel.value = [...sel.options].some((o) => o.value === cur) ? cur : 'system';
    sel.addEventListener('change', () => {
      localStorage.setItem('tw:tts-' + lang, sel.value);
      TTS.failed = false;
    });
    pickers.append(h('label', { class: 'field' }, h('span', { text: label }), sel));
  }
  box.append(pickers);

  const list = h('div', { class: 'tts-list' });
  for (const v of L.voices) list.append(ttsRow(v));
  const details = h('details', { class: 'tts-voices' },
    h('summary', { text: tr('Голоса Piper: скачать, прослушать, удалить') }),
    h('p', { class: 'muted small', text: tr('Голос скачивается один раз и дальше работает без интернета, на этом компьютере. С первым голосом скачивается движок, ещё {0}.', ttsMb(L.engineSize)) }),
    list);
  if (TTS.open) details.open = true;
  details.addEventListener('toggle', () => (TTS.open = details.open));
  box.append(details);
}

function ttsRow(v) {
  const pr = TTS.progress.get(v.id);
  const busy = v.busy || !!pr;
  const meta = [v.lang === 'ru' ? tr('русский') : tr('английский')];
  if (v.speakers > 1) meta.push(tr('{0} голосов в одной модели', v.speakers));
  else if (v.gender) meta.push(v.gender === 'f' ? tr('женский') : tr('мужской'));
  meta.push(ttsMb(v.size), tr('лицензия: {0}', v.license));
  const row = h('div', { class: 'tts-row' },
    h('div', { class: 'grow' }, h('b', { text: v.name }), h('div', { class: 'muted small', text: meta.join(' · ') })));
  const actions = h('div', { class: 'row gap-s tts-actions' });
  if (busy) {
    let text = tr('подготовка...');
    if (pr && pr.phase === 'engine') text = tr('движок: {0} из {1}', ttsMb(pr.got || 0), ttsMb(pr.size || 0));
    else if (pr && pr.phase === 'download') text = Math.floor(((pr.got || 0) / (pr.size || 1)) * 100) + '%';
    else if (pr && pr.phase === 'unpack') text = tr('распаковка...');
    actions.append(h('span', { class: 'muted small', text }), h('button', { class: 'btn btn-s', type: 'button', text: tr('Отмена'), onclick: () => studio.tts.cancel(v.id) }));
  } else if (!v.installed) {
    actions.append(h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Скачать'), onclick: () => ttsInstall(v) }));
  } else {
    let sid = 0;
    if (v.speakers > 1) {
      // Голоса LibriTTS поделены на женские и мужские по высоте голоса, автоматически.
      sid = Number(localStorage.getItem('tw:tts-sid-' + v.id)) || libriSid(v, 'f', 1);
      const inF = (v.groups.f || []).includes(sid);
      const group = h('select', {}, h('option', { value: 'f', text: tr('женские ({0})', v.groups.f.length) }), h('option', { value: 'm', text: tr('мужские ({0})', v.groups.m.length) }));
      group.value = inF ? 'f' : 'm';
      const num = h('input', { type: 'number', min: '1', class: 'tts-num', value: String(((inF ? v.groups.f : v.groups.m).indexOf(sid) + 1) || 1) });
      const apply = () => {
        num.max = String(v.groups[group.value].length);
        const n = Math.max(1, Math.min(v.groups[group.value].length, Number(num.value) || 1));
        num.value = String(n);
        sid = libriSid(v, group.value, n);
        localStorage.setItem('tw:tts-sid-' + v.id, String(sid));
        // Если этот голос уже выбран для чтения, берём новый номер.
        if (ttsPref(v.lang).split(':')[0] === v.id) localStorage.setItem('tw:tts-' + v.lang, v.id + ':' + sid);
      };
      group.addEventListener('change', () => {
        num.value = '1';
        apply();
        renderTtsSettings();
      });
      num.addEventListener('change', () => {
        apply();
        renderTtsSettings();
      });
      num.max = String(v.groups[group.value].length);
      actions.append(group, num);
    }
    actions.append(
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Прослушать'), onclick: () => ttsPreview(v.id, sid, v.lang) }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить'), onclick: () => ttsRemove(v) }),
    );
  }
  row.append(actions);
  return row;
}

async function ttsInstall(v) {
  TTS.progress.set(v.id, { phase: 'start' });
  renderTtsSettings();
  try {
    TTS.list = await call(studio.tts.install(v.id));
    // Первый скачанный голос сразу становится голосом для своего языка.
    if (ttsPref(v.lang) === 'system') {
      const sid = v.speakers > 1 ? libriSid(v, 'f', 1) : 0;
      localStorage.setItem('tw:tts-' + v.lang, v.id + ':' + sid);
    }
    TTS.failed = false;
    toast(tr('Голос {0} скачан.', v.name));
  } catch (err) {
    toast(ttsErr(err.code));
  }
  TTS.progress.delete(v.id);
  ttsLoad();
}

async function ttsRemove(v) {
  if (!(await modal({ title: tr('Удалить голос {0}?', v.name), body: tr('Файлы голоса удалятся с компьютера. Скачать его можно снова.'), ok: tr('Удалить'), danger: true }))) return;
  sayStop();
  try {
    TTS.list = await call(studio.tts.remove(v.id));
  } catch (err) {
    toast(ttsErr(err.code));
  }
  if (ttsPref(v.lang).split(':')[0] === v.id) localStorage.setItem('tw:tts-' + v.lang, 'system');
  renderTtsSettings();
}

studio.tts.onProgress((p) => {
  TTS.progress.set(p.id, p);
  const row = document.querySelector('.tts-voices');
  if (row) renderTtsSettings();
});

ttsLoad();
