'use strict';
// Голосовой помощник. Ctrl+Alt+Пробел (или кнопка "Помощник" слева) и сказать, что сделать:
// "открой рабочую зону", "напиши Богдану, что созвон в восемь", "запусти Steam",
// "создай на рабочем столе папку Ролики", "найди в интернете рецепт блинов".
//
// Как это устроено:
//   1. Запись с микрофона, конец фразы ловится по тишине. Речь в текст переводит тот же
//      whisper на сервере студии, что и кнопка микрофона в чате (нужна связь).
//   2. Текст получает маленькая модель на этом компьютере (src/main/helper.js, llama.cpp),
//      вместе со списком инструментов. Модель выбирает инструмент и его параметры.
//   3. Инструмент выполняется здесь. Сообщения и запуск программ каждый раз подтверждает
//      человек, папки только создаются, удалять помощник ничего не умеет.
//   4. Короткий ответ показывается и читается вслух (голос озвучки из Профиля).
// Чтобы не ждать второго ответа модели, после инструмента говорим готовую фразу.

const HP = {
  list: null, // что скачано (helper:list)
  progress: new Map(), // id модели -> { phase, got, size }
  apps: [],
  tools: [], // установленные инструменты кузницы
  s: null, // настройки студии
  state: 'idle', // idle | listen | stt | think | act
  model: 'stopped', // stopped | loading | ready
  history: [], // последние обмены: [[сообщения одного обмена], ...]
  lastAt: 0,
  rec: null,
  pop: null,
  ctrl: 0, // номер текущего запроса: отменённый ответ не показываем
  background: false, // позвали клавишей, когда окно не в фокусе
};

const HP_KEY_TEXT = 'Ctrl+Alt+' + tr('Пробел');
const HP_MIC = '<svg viewBox="0 0 24 24"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3"/><path d="M19 3l1 2 2 1-2 1-1 2-1-2-2-1 2-1z"/></svg>';

const HP_ERRORS = {
  helper_unsupported: tr('Помощник работает только в Windows 10 и 11 (64 бита).'),
  helper_no_model: tr('Модель помощника не скачана. Профиль, "Голосовой помощник".'),
  helper_start_failed: tr('Модель не запустилась. Попробуйте меньше видеопамяти или только процессор.'),
  helper_failed: tr('Модель не ответила. Попробуйте ещё раз.'),
  helper_vcredist: tr('Движку не хватает библиотек Windows. Установите Microsoft Visual C++ Redistributable (x64) с сайта Microsoft и позовите помощника снова.'),
  helper_too_long: tr('Слишком длинный разговор. Начните заново.'),
  helper_unpack: tr('Не получилось распаковать движок. Нужна Windows 10 или новее.'),
  helper_no_perm: tr('Это помощнику пока не разрешено. Профиль, "Голосовой помощник".'),
  helper_app_missing: tr('Файла программы больше нет на месте. Добавьте её в список заново.'),
  helper_app_failed: tr('Windows не смогла запустить программу.'),
  helper_bad_name: tr('Такое имя папки Windows не примет.'),
  helper_apps_full: tr('В списке уже 40 программ.'),
  listen_not_installed: tr('Распознавание имени не скачано. Профиль, "Голосовой помощник".'),
  tts_unpack: tr('Не получилось распаковать файлы. Нужна Windows 10 или новее.'),
  busy: tr('Уже скачивается.'),
  network: tr('Не удалось скачать: нет связи.'),
  download_failed: tr('Файл не найден на сервере загрузки. Попробуйте позже.'),
  bad_package: tr('Скачанный файл не совпал с ожидаемым. Попробуйте ещё раз.'),
  cancelled: tr('Отменено.'),
};
const hpErr = (code) => HP_ERRORS[code] || errText(code);
const hpGb = (n) => (n / 1073741824).toFixed(2).replace('.', ',') + tr(' ГБ');
const hpMb = (n) => Math.round(n / 1048576) + tr(' МБ');

// ---------- окошко помощника ----------

function hpPop() {
  if (HP.pop) return HP.pop;
  const status = h('div', { class: 'hp-status' });
  const heard = h('div', { class: 'hp-heard' });
  const reply = h('div', { class: 'hp-reply' });
  const meta = h('div', { class: 'hp-meta muted small' });
  const input = h('input', { class: 'hp-input', placeholder: tr('Скажите или напишите, что сделать'), maxlength: '500' });
  const mic = h('button', { class: 'btn btn-ico hp-mic', type: 'button', title: tr('Слушать ({0})', HP_KEY_TEXT) });
  mic.innerHTML = HP_MIC;
  mic.addEventListener('click', () => hpListen());
  const close = h('button', { class: 'btn btn-ico hp-close', type: 'button', title: tr('Закрыть (Esc)') });
  close.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  close.addEventListener('click', hpClose);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && input.value.trim()) {
      e.preventDefault();
      const t = input.value.trim();
      input.value = '';
      hpAsk(t);
    } else if (e.key === 'Escape') hpClose();
  });
  const el = h('div', { class: 'hp-pop', role: 'dialog', 'aria-label': tr('Голосовой помощник') },
    h('div', { class: 'row between hp-head' }, status, close),
    heard,
    reply,
    meta,
    h('div', { class: 'row gap-s hp-row' }, input, mic),
  );
  el.hidden = true;
  document.body.append(el);
  HP.pop = { el, status, heard, reply, meta, input, mic };
  return HP.pop;
}

function hpShow() {
  const p = hpPop();
  p.el.hidden = false;
  hpDraw();
}

function hpClose() {
  if (!HP.pop) return;
  if (HP.state === 'listen') hpRecStop(true);
  if (HP.state === 'think') {
    HP.ctrl++;
    studio.helper.cancelAsk();
    HP.state = 'idle';
  }
  HP.pop.el.hidden = true;
}

function hpDraw() {
  const p = HP.pop;
  if (!p) return;
  const txt = {
    listen: tr('Слушаю... (Esc отмена)'),
    stt: tr('Распознаю речь...'),
    think: HP.model === 'loading' ? tr('Загружаю модель...') : tr('Думаю...'),
    act: tr('Выполняю...'),
    idle: HP.model === 'loading' ? tr('Загружаю модель...') : tr('Помощник'),
  }[HP.state];
  p.status.textContent = txt;
  p.el.dataset.state = HP.state;
  p.mic.classList.toggle('is-rec', HP.state === 'listen');
}

// ---------- запись голоса ----------

const HP_REC_MAX = 20000;
const HP_SILENCE = 1200; // столько тишины после речи: фраза закончилась
const HP_NO_SPEECH = 7000;

function hpBeep(up) {
  try {
    uiCtx = uiCtx || new AudioContext();
    const t = uiCtx.currentTime + 0.01;
    const o = uiCtx.createOscillator();
    const g = uiCtx.createGain();
    o.frequency.setValueAtTime(up ? 620 : 880, t);
    o.frequency.linearRampToValueAtTime(up ? 880 : 620, t + 0.12);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.05, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    o.connect(g).connect(uiCtx.destination);
    o.start(t);
    o.stop(t + 0.2);
  } catch {
    /* без звука */
  }
}

async function hpListen(opts = {}) {
  HP.background = !!opts.background;
  if (HP.state === 'listen') {
    hpRecStop(false);
    return;
  }
  if (HP.state !== 'idle') {
    hpShow();
    return;
  }
  if (!HP.list || !HP.list.current) {
    if (HP.background) return;
    toast(hpErr('helper_no_model'));
    setView('profile');
    const card = $('helper-card');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  hpShow();
  if (typeof sayStop === 'function') sayStop();
  if (typeof MIC !== 'undefined' && MIC.state !== 'idle') return; // идёт голосовой ввод в чате
  // Пока человек говорит, модель уже грузится.
  studio.helper.warm().then((r) => r && !r.ok && r.error !== 'cancelled' && hpSay(hpErr(r.error)));
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    toast(tr('Нет доступа к микрофону. Проверьте, что он подключён и разрешён: Параметры Windows, Конфиденциальность, Микрофон.'));
    return;
  }
  const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 24000 });
  const r = { rec, stream, chunks: [], started: Date.now(), spoke: 0, quietFrom: 0, floor: 0, n: 0, cancel: false, ctx: null };
  HP.rec = r;
  rec.ondataavailable = (e) => e.data && e.data.size && r.chunks.push(e.data);
  rec.onstop = () => hpRecDone(r);
  // Конец фразы по тишине. ScriptProcessor работает и в свёрнутом окне, таймеры там почти стоят.
  try {
    r.ctx = new AudioContext();
    const src = r.ctx.createMediaStreamSource(stream);
    const proc = r.ctx.createScriptProcessor(2048, 1, 1);
    proc.onaudioprocess = (e) => {
      if (HP.rec !== r || HP.state !== 'listen') return;
      const d = e.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      const rms = Math.sqrt(sum / d.length);
      const now = Date.now();
      r.n++;
      if (r.n <= 6) {
        r.floor = (r.floor * (r.n - 1) + rms) / r.n; // первые 0,25 с: шум комнаты
        return;
      }
      const loud = rms > Math.max(0.012, r.floor * 3);
      if (loud) {
        r.spoke = r.spoke || now;
        r.quietFrom = 0;
      } else if (r.spoke && !r.quietFrom) r.quietFrom = now;
      if (r.spoke && r.quietFrom && now - r.quietFrom > HP_SILENCE && now - r.spoke > 400) hpRecStop(false);
      else if (!r.spoke && now - r.started > HP_NO_SPEECH) hpRecStop(true, tr('Ничего не слышно.'));
      else if (now - r.started > HP_REC_MAX) hpRecStop(false);
    };
    const mute = r.ctx.createGain();
    mute.gain.value = 0;
    src.connect(proc);
    proc.connect(mute).connect(r.ctx.destination);
  } catch {
    /* без определения тишины: остановка клавишей или кнопкой */
  }
  rec.start(500);
  HP.state = 'listen';
  hpBeep(true);
  const p = hpPop();
  p.heard.textContent = '';
  p.reply.textContent = '';
  p.meta.textContent = '';
  hpDraw();
}

function hpRecStop(cancel, why) {
  const r = HP.rec;
  if (!r || HP.state !== 'listen') return;
  r.cancel = cancel;
  HP.state = cancel ? 'idle' : 'stt';
  hpDraw();
  if (why && HP.pop) HP.pop.reply.textContent = why;
  try {
    r.rec.stop();
  } catch {
    hpRecDone(r);
  }
  for (const t of r.stream.getTracks()) t.stop();
  if (r.ctx) r.ctx.close().catch(() => {});
  if (!cancel) hpBeep(false);
}

async function hpRecDone(r) {
  if (HP.rec !== r) return;
  HP.rec = null;
  const blob = new Blob(r.chunks, { type: 'audio/webm' });
  if (r.cancel || blob.size < 200) {
    HP.state = 'idle';
    hpDraw();
    return;
  }
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  let text = '';
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const res = await call(studio.voice.transcribe(id, bytes, 'audio/webm'));
    text = ((res && res.text) || '').trim();
  } catch (err) {
    HP.state = 'idle';
    hpDraw();
    hpSay(err.code === 'network' || err.code === 'timeout' ? tr('Нет связи с сервером, речь не распознать. Можно написать текстом.') : errText(err.code));
    return;
  }
  HP.state = 'idle';
  if (!text) {
    hpDraw();
    hpSay(tr('Не удалось разобрать. Попробуйте ещё раз.'));
    return;
  }
  hpAsk(text);
}

// Ответ: в окошко и вслух, если это включено.
function hpSay(text) {
  const p = hpPop();
  p.reply.textContent = text;
  if (p.el.hidden && !HP.background) hpShow();
  if (HP.s && HP.s.helperSpeak && typeof sayQueue === 'function') {
    sayStop();
    sayQueue('helper', text);
  } else if (HP.background && !(HP.s && HP.s.helperSpeak)) {
    studio.app.notify(tr('Помощник'), text);
  }
}

// ---------- разговор с моделью ----------

const HP_SECTIONS = {
  home: 'Главная',
  chat: 'Чат',
  projects: 'Проекты',
  assistant: 'Ассистент',
  contrib: 'Вклад',
  materials: 'Материалы',
  bugs: 'Баги',
  tools: 'Инструменты',
  profile: 'Профиль',
};

function hpChats() {
  const rooms = [];
  for (const r of S.rooms.values()) if ((r.kind === 'public' || r.kind === 'sub') && r.title) rooms.push({ id: r.id, name: r.kind === 'public' ? tr(r.title) : r.title });
  const people = [];
  if (S.me) for (const u of S.users.values()) if (u.id !== S.me.id) people.push({ id: dmId(S.me.id, u.id), name: u.name, login: u.login || '' });
  return { rooms, people };
}

function hpInstalledTools() {
  const list = typeof T !== 'undefined' && Array.isArray(T.list) && T.list.length ? T.list : HP.tools;
  return list.filter((t) => t.installed).map((t) => ({ id: t.id, name: t.name }));
}

function hpSystem() {
  const now = new Date();
  const { rooms, people } = hpChats();
  const perms = HP.s.helperPerms;
  const tools = hpInstalledTools();
  const en = LANG === 'en';
  const list = (a, empty) => (a.length ? a.join(', ') : empty);
  const when = now.toLocaleString(en ? 'en-GB' : 'ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const lines = en
    ? [
      'You are the voice helper in the Twenty Words Studio app on the user\'s computer. Now: ' + when + '.',
      'Rules:',
      '- Answer in English, briefly, one or two sentences, no lists or markup: the answer is read aloud.',
      '- If a tool can do what the user asks, call it right away, without asking again.',
      '- Take names of chats, people, programs and tools only from the lists below. If nothing fits, say so.',
      '- You cannot delete, rename or move files and cannot do anything else on the computer except the tools.',
    ]
    : [
      'Ты голосовой помощник в приложении Twenty Words Studio на компьютере пользователя. Сейчас ' + when + '.',
      'Правила:',
      '- Отвечай по-русски, коротко, одно-два предложения, без списков и разметки: ответ читается вслух.',
      '- Если просьбу можно выполнить инструментом, сразу вызывай его, не переспрашивай.',
      '- Названия чатов, людей, программ и инструментов бери только из списков ниже. Если подходящего нет, так и скажи.',
      '- Удалять, переименовывать и перемещать файлы ты не умеешь. Других действий на компьютере, кроме инструментов, тоже нет.',
    ];
  const none = en ? 'none' : 'нет';
  if (perms.nav || perms.send) {
    lines.push((en ? 'Chats: ' : 'Чаты: ') + list(rooms.map((r) => r.name), none) + '.');
    lines.push((en ? 'People (private chats): ' : 'Люди (личные чаты): ') + list(people.map((p) => p.name), none) + '.');
  }
  if (perms.nav && tools.length) lines.push((en ? 'Studio tools: ' : 'Инструменты студии: ') + tools.map((t) => t.name).join(', ') + '.');
  if (perms.apps) lines.push((en ? 'Programs and games: ' : 'Программы и игры: ') + list(HP.apps.filter((a) => !a.missing).map((a) => a.name), en ? 'the list is empty, programs are added in Profile' : 'список пуст, их добавляют в Профиле') + '.');
  lines.push(en
    ? 'Examples: "open the work zone" -> open_chat. "tell Bogdan the call is at eight" -> send_message(chat="Bogdan", text="The call is at eight").'
    : 'Примеры: "открой рабочую зону" -> open_chat(chat="Рабочая зона"). "напиши Богдану, что созвон в восемь" -> send_message(chat="Богдан", text="Созвон в восемь").');
  return lines.join('\n');
}

function hpFn(name, description, props, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties: props, required: required || Object.keys(props) } } };
}

// Инструменты: только то, что разрешено в Профиле.
function hpTools() {
  const p = HP.s.helperPerms;
  const out = [];
  const chatArg = { type: 'string', description: 'Chat or person name exactly as in the lists, e.g. "Рабочая зона" or "Богдан"' };
  if (p.nav) {
    out.push(hpFn('open_section', 'Open a section of the studio app.', { section: { type: 'string', enum: Object.keys(HP_SECTIONS), description: Object.entries(HP_SECTIONS).map(([k, v]) => k + ' = ' + v).join(', ') } }));
    out.push(hpFn('open_chat', 'Open a team chat room or a private chat with a person.', { chat: chatArg }));
    const tools = hpInstalledTools();
    if (tools.length) out.push(hpFn('open_tool', 'Open a studio tool (editor) in its own window.', { name: { type: 'string', enum: tools.map((t) => t.name) } }));
  }
  if (p.send) {
    out.push(hpFn('send_message', 'Send a text message to a chat room or a person. The user confirms before it is sent.', {
      chat: chatArg,
      text: { type: 'string', description: 'Message text as the user wants it, in the user\'s language, without the words "напиши" or "send"' },
    }));
  }
  if (p.apps) {
    const names = HP.apps.filter((a) => !a.missing).map((a) => a.name);
    if (names.length) out.push(hpFn('open_app', 'Start a program or game from the user\'s list.', { name: { type: 'string', enum: names } }));
  }
  if (p.folders) {
    out.push(hpFn('create_folder', 'Create a new folder. Cannot delete or rename anything.', {
      place: { type: 'string', enum: ['desktop', 'documents', 'downloads'], description: 'desktop = Рабочий стол, documents = Документы, downloads = Загрузки' },
      name: { type: 'string', description: 'Folder name. For a folder inside a folder use /, e.g. "Ролики/Декабрь"' },
    }));
  }
  if (p.web) {
    out.push(hpFn('web_search', 'Search the internet: opens the search results in the built-in browser.', { query: { type: 'string' } }));
    out.push(hpFn('open_site', 'Open a website in the built-in browser.', { url: { type: 'string', description: 'Full address starting with https://' } }));
  }
  return out;
}

// Что модель прислала текстом: без рассуждений и разметки.
function hpClean(t) {
  return String(t || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/<\/?tool_call>[\s\S]*/g, '')
    .replace(/[*_#`>]+/g, '')
    .trim()
    .slice(0, 600);
}

async function hpAsk(text) {
  try {
    [HP.s, HP.tools] = await Promise.all([call(studio.settings.get()), call(studio.tools.list())]);
  } catch {
    /* остаются прежние */
  }
  if (!HP.s) return;
  hpShow();
  const p = hpPop();
  p.heard.textContent = text;
  p.reply.textContent = '';
  p.meta.textContent = '';
  // Короткая память: продолжение разговора в течение двух минут ("а теперь напиши ему...").
  if (Date.now() - HP.lastAt > 120000) HP.history = [];
  const user = { role: 'user', content: text.slice(0, 1000) };
  const messages = [{ role: 'system', content: hpSystem() }, ...HP.history.flat(), user];
  const tools = hpTools();
  const my = ++HP.ctrl;
  HP.state = 'think';
  hpDraw();
  const t0 = Date.now();
  let r;
  try {
    r = await call(studio.helper.complete(messages, tools, 300));
  } catch (err) {
    if (my !== HP.ctrl) return;
    HP.state = 'idle';
    hpDraw();
    if (err.code !== 'cancelled') hpSay(hpErr(err.code));
    return;
  }
  if (my !== HP.ctrl) return;
  const cur = HP.list && HP.list.models.find((m) => m.id === HP.list.current);
  p.meta.textContent = (cur ? cur.name + ', ' : '') + ((Date.now() - t0) / 1000).toFixed(1).replace('.', ',') + tr(' с');
  const turn = [user];
  let say = '';
  if (r.tool_calls.length) {
    HP.state = 'act';
    hpDraw();
    turn.push({ role: 'assistant', content: r.content || '', tool_calls: r.tool_calls });
    const said = [];
    for (const c of r.tool_calls) {
      let args = {};
      try {
        args = JSON.parse(c.function.arguments || '{}') || {};
      } catch {
        args = {};
      }
      let res;
      try {
        res = await hpRun(c.function.name, args);
      } catch (err) {
        res = { ok: false, say: hpErr(err.code) };
      }
      said.push(res.say);
      turn.push({ role: 'tool', tool_call_id: c.id, content: (res.ok ? 'OK. ' : 'ERROR. ') + res.say });
    }
    say = said.filter(Boolean).join(' ');
    turn.push({ role: 'assistant', content: say });
  } else {
    say = hpClean(r.content) || tr('Непонятно, что сделать. Скажите по-другому.');
    turn.push({ role: 'assistant', content: say });
  }
  HP.history = [...HP.history, turn].slice(-3); // три последних обмена целиком
  HP.lastAt = Date.now();
  HP.state = 'idle';
  hpDraw();
  hpSay(say);
}

// ---------- инструменты ----------

const hpNorm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
// Лишние слова в начале: "чат", "с", "комнату", "личку"...
const hpStrip = (s) => hpNorm(s).replace(/^(чат|чате|комнату|комната|канал|переписку|личку|личный чат|лс|с|со|в|во|chat|room|with|the)\s+/g, '').replace(/^(с|со|в|with)\s+/, '');

// Насколько имя из списка похоже на сказанное: окончания падежей отбрасываются.
function hpScore(said, name) {
  const a = hpStrip(said);
  const b = hpNorm(name);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (b.startsWith(a) || a.startsWith(b)) return 80;
  const stem = (w) => w.slice(0, Math.max(3, w.length - 2));
  const aw = a.split(' ');
  const bw = b.split(' ');
  const hits = aw.filter((w) => w.length >= 3 && bw.some((x) => x.length >= 3 && (stem(x) === stem(w) || x.startsWith(stem(w)) || w.startsWith(stem(x))))).length;
  if (hits && hits >= Math.min(aw.length, bw.length)) return 60 + Math.min(hits, 3);
  if (b.includes(a) || a.includes(b)) return 50;
  return 0;
}

function hpPick(said, items, names) {
  let best = [];
  let top = 0;
  for (const it of items) {
    const sc = Math.max(...names(it).map((n) => hpScore(said, n)));
    if (sc > top) {
      top = sc;
      best = [it];
    } else if (sc === top && sc > 0) best.push(it);
  }
  if (!top) return { none: true };
  if (best.length > 1) return { many: best };
  return { one: best[0] };
}

function hpFindChat(said) {
  const { rooms, people } = hpChats();
  const all = [...rooms.map((r) => ({ ...r, kind: 'room' })), ...people.map((u) => ({ ...u, kind: 'dm' }))];
  return hpPick(said, all, (x) => [x.name, x.login || ''].filter(Boolean));
}

function hpChatMiss(said, f) {
  if (f.many) return { ok: false, say: tr('Подходит несколько: {0}. Какой?', f.many.map((x) => x.name).join(', ')) };
  return { ok: false, say: tr('Чат "{0}" не найден.', said) };
}

const HP_NOT_ALLOWED = () => ({ ok: false, say: hpErr('helper_no_perm') });

// Окно в фокусе для подтверждения, если помощника позвали из другой программы.
function hpFront() {
  if (!HP.background) return;
  studio.app.notify(tr('Помощник ждёт подтверждения'), tr('Откройте окно студии.'));
}

async function hpRun(name, a) {
  const P = HP.s.helperPerms;
  switch (name) {
    case 'open_section': {
      if (!P.nav) return HP_NOT_ALLOWED();
      const v = Object.keys(HP_SECTIONS).includes(a.section) ? a.section : Object.keys(HP_SECTIONS).find((k) => hpScore(a.section, tr(HP_SECTIONS[k])) >= 60);
      if (!v) return { ok: false, say: tr('Нет такого раздела.') };
      setView(v);
      return { ok: true, say: tr('Открыт раздел {0}.', tr(HP_SECTIONS[v])) };
    }
    case 'open_chat': {
      if (!P.nav) return HP_NOT_ALLOWED();
      const f = hpFindChat(a.chat);
      if (!f.one) return hpChatMiss(a.chat, f);
      setView('chat');
      await openRoom(f.one.id);
      return { ok: true, say: f.one.kind === 'dm' ? tr('Открыт личный чат: {0}.', f.one.name) : tr('Открыт чат {0}.', f.one.name) };
    }
    case 'send_message': {
      if (!P.send) return HP_NOT_ALLOWED();
      const f = hpFindChat(a.chat);
      if (!f.one) return hpChatMiss(a.chat, f);
      const text = String(a.text || '').trim().slice(0, 4000);
      if (!text) return { ok: false, say: tr('Непонятно, что написать.') };
      // Человек видит и может поправить текст перед отправкой.
      const ta = h('textarea', { class: 'hp-edit', rows: '4', maxlength: '4000' });
      ta.value = text;
      hpFront();
      const go = await modal({
        title: tr('Отправить сообщение?'),
        body: h('div', { class: 'col gap-s' },
          h('p', { text: (f.one.kind === 'dm' ? tr('Кому: ') : tr('Куда: ')) + f.one.name }),
          ta,
          h('p', { class: 'muted small', text: tr('Текст записал помощник, его можно поправить.') })),
        ok: tr('Отправить'),
      });
      const final = ta.value.trim();
      if (!go || !final) return { ok: false, say: tr('Не отправлено.') };
      const sent = await sendWithImages(f.one.id, final, { count: 0, busy: false, clear() {} });
      return sent ? { ok: true, say: tr('Отправлено.') } : { ok: false, say: tr('Не получилось отправить.') };
    }
    case 'open_tool': {
      if (!P.nav) return HP_NOT_ALLOWED();
      const f = hpPick(a.name, hpInstalledTools(), (t) => [t.name, tr(t.name), t.id]);
      if (!f.one) return { ok: false, say: tr('Такой инструмент не установлен.') };
      await call(studio.tools.open(f.one.id));
      return { ok: true, say: tr('Открываю инструмент {0}.', f.one.name) };
    }
    case 'open_app': {
      if (!P.apps) return HP_NOT_ALLOWED();
      const f = hpPick(a.name, HP.apps.filter((x) => !x.missing), (x) => [x.name]);
      if (f.many) return { ok: false, say: tr('Подходит несколько: {0}. Какую?', f.many.map((x) => x.name).join(', ')) };
      if (!f.one) return { ok: false, say: tr('"{0}" нет в списке программ помощника.', a.name || '') };
      hpFront();
      const go = await modal({ title: tr('Запустить {0}?', f.one.name), body: tr('Помощник запустит программу из вашего списка: {0}', f.one.file), ok: tr('Запустить') });
      if (!go) return { ok: false, say: tr('Не запускаю.') };
      await call(studio.helper.openApp(f.one.id));
      return { ok: true, say: tr('Запускаю {0}.', f.one.name) };
    }
    case 'create_folder': {
      if (!P.folders) return HP_NOT_ALLOWED();
      const r = await call(studio.helper.mkdir(String(a.place || 'desktop'), String(a.name || '')));
      const where = { desktop: tr('на Рабочем столе'), documents: tr('в Документах'), downloads: tr('в Загрузках') }[a.place] || '';
      hpFolderToast(r.path);
      return { ok: true, say: r.existed ? tr('Такая папка {0} уже есть.', where) : tr('Папка создана {0}.', where) };
    }
    case 'web_search': {
      if (!P.web) return HP_NOT_ALLOWED();
      await call(studio.helper.web({ query: String(a.query || '') }));
      return { ok: true, say: tr('Ищу в браузере.') };
    }
    case 'open_site': {
      if (!P.web) return HP_NOT_ALLOWED();
      let url = String(a.url || '').trim();
      if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
      await call(studio.helper.web({ url }));
      return { ok: true, say: tr('Открываю сайт.') };
    }
    default:
      return { ok: false, say: tr('Этого я не умею.') };
  }
}

function hpFolderToast(p) {
  const el = h('div', { class: 'toast' },
    h('span', { text: p + ' ' }),
    h('button', { class: 'b-link', type: 'button', text: tr('Открыть'), onclick: () => studio.helper.showFolder() }));
  $('toasts').append(el);
  setTimeout(() => el.classList.add('out'), 6000);
  setTimeout(() => el.remove(), 6500);
}

// ---------- клавиша и кнопка ----------

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.altKey && !e.shiftKey && e.code === 'Space') {
    e.preventDefault();
    if (S.me) hpListen();
  } else if (e.key === 'Escape' && HP.pop && !HP.pop.el.hidden && $('modal').hidden) {
    if (HP.state === 'listen') hpRecStop(true);
    else if (document.activeElement !== HP.pop.input) hpClose();
  }
});
studio.helper.onHotkey((d) => S.me && hpListen({ background: d && d.background }));

{
  const b = $('rail-helper');
  if (b) {
    b.querySelector('.ico').innerHTML = HP_MIC;
    b.addEventListener('click', () => {
      if (HP.pop && !HP.pop.el.hidden && HP.state === 'idle') hpClose();
      else hpListen();
    });
  }
}

studio.helper.onState((d) => {
  if (d.state === 'loading') HP.model = 'loading';
  else if (d.state === 'ready') HP.model = 'ready';
  else if (d.state === 'stopped') HP.model = 'stopped';
  else if (d.state === 'key_busy') toast(tr('{0} уже занята другой программой: работает только в окне студии.', HP_KEY_TEXT));
  hpDraw();
});

// ---------- отзывается на имя ----------
// Микрофон слушается постоянно, пока окно открыто (в свёрнутом, только если это включено).
// Звук по четверти секунды уходит в src/main/listen.js: там детектор речи и маленькая модель
// распознавания, всё на этом компьютере. Обратно приходят фразы, имя в них ищем здесь.
// "Помощник, открой рабочую зону": сразу выполняем. "Помощник" и пауза: сигнал, и дальше
// обычная запись (как по Ctrl+Alt+Пробел). Пока помощник занят, говорит сам, идёт голосовой
// ввод или запись голосового, звук не отправляется.

const WK = {
  list: null, // listen:list
  progress: null, // { phase, got, size }
  stream: null,
  ctx: null,
  on: false, // микрофон открыт
  starting: false,
  ready: false, // модель распознавания загружена
  paused: false,
  hidden: false, // окно свёрнуто
  heard: '', // последнее услышанное, для Профиля
  fails: 0, // неудачные запуски подряд; с трёх перестаём пробовать до переключения галочки
};
const WK_RATE = 16000;

function wkWanted() {
  const s = HP.s;
  return !!(S.me && s && s.helperWake && WK.list && WK.list.installed && HP.list && HP.list.current && (!(WK.hidden || document.hidden) || s.helperWakeBg) && WK.fails < 3);
}

function wkBusy() {
  return HP.state !== 'idle' ||
    (typeof MIC !== 'undefined' && MIC.state !== 'idle') ||
    (typeof CP !== 'undefined' && !!CP.rec) ||
    (typeof SAY !== 'undefined' && !!SAY.current) ||
    (typeof TTS !== 'undefined' && !!TTS.playing) ||
    (!!window.speechSynthesis && speechSynthesis.speaking) ||
    !$('modal').hidden; // открыт диалог, например подтверждение сообщения
}

async function wkSync() {
  const want = wkWanted();
  if (want && !WK.on && !WK.starting) await wkStart();
  else if (!want && (WK.on || WK.starting)) wkStop();
  wkDraw();
}

async function wkStart() {
  WK.starting = true;
  let stream = null;
  try {
    WK.list = await call(studio.listen.start());
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    WK.starting = false;
    if (stream) for (const t of stream.getTracks()) t.stop();
    // Не долбимся каждые 3 секунды: снова попробуем, когда человек переключит галочку.
    WK.fails = 3;
    studio.listen.stop();
    if (err && err.code) toast(hpErr(err.code));
    else toast(tr('Нет доступа к микрофону. Проверьте, что он подключён и разрешён: Параметры Windows, Конфиденциальность, Микрофон.'));
    wkDraw();
    return;
  }
  if (!WK.starting || !wkWanted()) {
    // Пока ждали микрофон, слушать передумали.
    for (const t of stream.getTracks()) t.stop();
    WK.starting = false;
    return;
  }
  // Просим у звуковой системы сразу 16 кГц. Если не даст, уменьшаем частоту сами.
  let ctx = null;
  let src = null;
  try {
    ctx = new AudioContext({ sampleRate: WK_RATE });
    src = ctx.createMediaStreamSource(stream);
  } catch {
    if (ctx) ctx.close().catch(() => {});
    ctx = new AudioContext();
    src = ctx.createMediaStreamSource(stream);
  }
  const ratio = ctx.sampleRate / WK_RATE;
  // ScriptProcessor работает и в свёрнутом окне. Кусок около четверти секунды.
  const proc = ctx.createScriptProcessor(ratio > 1.5 ? 16384 : 4096, 1, 1);
  proc.onaudioprocess = (e) => wkChunk(e.inputBuffer.getChannelData(0), ratio);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  src.connect(proc);
  proc.connect(mute).connect(ctx.destination);
  Object.assign(WK, { stream, ctx, on: true, starting: false, paused: false });
  wkDraw();
}

function wkStop() {
  WK.starting = false;
  if (WK.stream) for (const t of WK.stream.getTracks()) t.stop();
  if (WK.ctx) WK.ctx.close().catch(() => {});
  Object.assign(WK, { stream: null, ctx: null, on: false, ready: false });
  studio.listen.stop(); // процесс выгружается: память нужнее играм
  wkDraw();
}

function wkChunk(d, ratio) {
  if (!WK.on) return;
  if (wkBusy()) {
    if (!WK.paused) {
      WK.paused = true;
      studio.listen.reset();
      wkDraw();
    }
    return;
  }
  if (WK.paused) {
    WK.paused = false;
    wkDraw();
  }
  if (!WK.ready) return;
  let out;
  if (ratio === 1) out = new Float32Array(d);
  else {
    // Среднее по окну: заодно срезает высокие частоты, которые иначе дали бы искажения.
    const n = Math.floor(d.length / ratio);
    out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * ratio);
      const b = Math.min(d.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = a; j < b; j++) sum += d[j];
      out[i] = sum / Math.max(1, b - a);
    }
  }
  for (let i = 0; i < out.length; i += WK_RATE) studio.listen.audio(out.subarray(i, i + WK_RATE).slice());
}

// Имена из настройки: "Помощник, Тви" -> [['помощник'], ['тви']].
function wkNames() {
  return String((HP.s && HP.s.helperName) || '')
    .split(',')
    .map((x) => hpNorm(x).split(' ').filter(Boolean))
    .filter((w) => w.join('').length >= 2)
    .slice(0, 3);
}

// Первое имя как его написали, для подсказок.
const wkFirstName = () => String((HP.s && HP.s.helperName) || '').split(',')[0].trim();

function wkDist(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

// Похоже ли слово на имя: короткие имена только точно, длинные с одной-двумя ошибками
// и в любом падеже ("помощнику", "помощница").
function wkSame(said, name) {
  if (said === name) return true;
  if (name.length <= 3) return false;
  if (name.length >= 6 && said.startsWith(name.slice(0, -1))) return true;
  return wkDist(said, name) <= (name.length >= 7 ? 2 : 1);
}

// Имя должно быть в начале фразы: первым словом или вторым ("эй, помощник").
function wkMatch(text) {
  const words = hpNorm(text).split(' ').filter(Boolean);
  for (const name of wkNames()) {
    for (let start = 0; start <= 1 && start + name.length <= words.length; start++) {
      const part = words.slice(start, start + name.length);
      if (part.every((w, i) => wkSame(w, name[i]))) return { rest: words.slice(start + name.length).join(' ') };
    }
  }
  return null;
}

studio.listen.onText((d) => {
  WK.heard = d.text;
  const el = $('wk-heard');
  if (el) el.textContent = d.text;
  if (!WK.on || wkBusy() || !wkWanted()) return;
  const m = wkMatch(d.text);
  if (!m) return;
  const background = WK.hidden || document.hidden;
  if (m.rest.replace(/ /g, '').length >= 3) {
    // Имя и просьба одной фразой: распознанное здесь сразу идёт модели.
    HP.background = background;
    hpBeep(true);
    hpAsk(m.rest);
  } else {
    hpListen({ background });
  }
});

studio.listen.onState((d) => {
  if (d.state === 'ready') {
    WK.ready = true;
  } else if (d.state === 'error' && !WK.ready) {
    // Модель не загрузилась: скорее всего, файлы испорчены.
    WK.fails = 3;
    toast(tr('Распознавание имени не запустилось. Удалите его в Профиле и скачайте заново.'));
    wkStop();
  } else if (d.state === 'stopped') {
    // Процесс упал сам. Пробуем поднять, но не бесконечно.
    WK.ready = false;
    if (WK.on) {
      WK.fails++;
      wkStop();
      setTimeout(wkSync, 3000);
    }
  }
  wkDraw();
});

studio.listen.onProgress((p) => {
  WK.progress = p;
  if (hpDrawTimer) return;
  hpDrawTimer = setTimeout(() => {
    hpDrawTimer = 0;
    hpSettings();
  }, 250);
});

studio.win.onState((st) => {
  if (!('hidden' in st)) return;
  WK.hidden = st.hidden;
  wkSync();
});
document.addEventListener('visibilitychange', wkSync);
setInterval(wkSync, 3000); // вход и выход из аккаунта, скачанная модель и прочее

// Точка на кнопке "Помощник": микрофон слушает имя.
function wkDraw() {
  const b = $('rail-helper');
  if (!b) return;
  const on = WK.on && WK.ready;
  b.classList.toggle('hp-wake', on);
  b.classList.toggle('hp-wake-paused', on && WK.paused);
  const first = wkFirstName();
  b.title = on && first
    ? tr('Слушаю имя "{0}". Или {1}', first, HP_KEY_TEXT)
    : tr('Голосовой помощник: {0}', HP_KEY_TEXT);
}

async function wkInstall() {
  WK.progress = { phase: 'download', got: 0, size: WK.list ? WK.list.size : 0 };
  hpSettings();
  try {
    WK.list = await call(studio.listen.install());
    if (!HP.s.helperWake) HP.s = await call(studio.settings.set({ helperWake: true }));
    toast(tr('Готово. Скажите "{0}" и что сделать.', wkFirstName()));
  } catch (err) {
    if (err.code !== 'cancelled') toast(hpErr(err.code));
  } finally {
    WK.progress = null;
  }
  WK.fails = 0;
  hpSettings();
  wkSync();
}

async function wkRemove() {
  if (!(await modal({ title: tr('Удалить распознавание имени?'), body: tr('Помощник перестанет отзываться на имя. Скачать можно снова.'), ok: tr('Удалить'), danger: true }))) return;
  wkStop();
  try {
    WK.list = await call(studio.listen.remove());
  } catch (err) {
    toast(hpErr(err.code));
  }
  hpSettings();
}

// Блок в карточке помощника.
function wkSettings(s) {
  const L = WK.list;
  const box = h('div', { class: 'field' }, h('span', { text: tr('Отзываться на имя') }));
  if (!L) return box;
  box.append(h('p', { class: 'muted small', text: tr('Помощник слушает микрофон, пока студия открыта, и откликается на своё имя: "Помощник, открой рабочую зону". Звук разбирается на этом компьютере и никуда не уходит. На сервер попадает только просьба, если после имени сделать паузу.') }));
  const pr = WK.progress;
  if (pr || L.busy) {
    let text = tr('подготовка...');
    if (pr && pr.phase === 'engine') text = tr('движок: {0} из {1}', hpMb(pr.got || 0), hpMb(pr.size || 0));
    else if (pr && pr.phase === 'unpack') text = tr('распаковка...');
    else if (pr && pr.size) text = tr('{0} из {1}', hpMb(pr.got || 0), hpMb(pr.size));
    const pct = pr && pr.size && pr.phase === 'download' ? Math.min(100, Math.round(((pr.got || 0) / pr.size) * 100)) : 0;
    box.append(h('div', { class: 'row gap-s tts-actions' }, h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'muted small', text }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Отмена'), onclick: () => studio.listen.cancel() })));
    return box;
  }
  if (!L.installed) {
    const size = L.size + (L.engineSize || 0);
    box.append(h('div', { class: 'row gap-s' },
      h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Скачать распознавание имени ({0})', hpMb(size)), onclick: wkInstall })),
      h('p', { class: 'muted small', text: tr('Пока только для русской речи.') }));
    return box;
  }
  box.append(checkOf(tr('Слушать микрофон и отзываться на имя'), s.helperWake, (v) => {
    WK.fails = 0;
    hpSave({ helperWake: v });
  }));
  if (s.helperWake && WK.fails >= 3) box.append(h('p', { class: 'muted small', text: tr('Слушать не получилось. Снимите и поставьте галочку, чтобы попробовать снова.') }));
  if (!s.helperWake) {
    box.append(h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить распознавание имени'), onclick: wkRemove })));
    return box;
  }
  const name = h('input', { value: s.helperName, maxlength: '60', placeholder: tr('Помощник') });
  name.addEventListener('change', () => {
    const v = name.value.trim();
    if (v.length < 2) {
      name.value = s.helperName;
      return;
    }
    hpSave({ helperName: v });
  });
  box.append(
    h('label', { class: 'col gap-s' }, h('span', { class: 'small', text: tr('Имя (можно несколько через запятую)') }), name),
    h('p', { class: 'muted small', text: tr('Лучше всего узнаются имена из двух-трёх слогов, например "Помощник" или "Ассистент". Короткие вроде "Тви" легко спутать с другими словами.') }),
    checkOf(tr('Слушать и когда окно студии свёрнуто или закрыто другими окнами'), s.helperWakeBg, (v) => hpSave({ helperWakeBg: v })),
    h('p', { class: 'muted small' }, tr('Последнее услышанное: '), h('span', { id: 'wk-heard', text: WK.heard || tr('пока ничего') })),
    h('p', { class: 'muted small', text: tr('Распознаёт отдельный процесс с низким приоритетом: в тишине почти не нагружает процессор, памяти занимает около 200 МБ. Пока окно свёрнуто или закрыто игрой, он выгружается, если не включено слушать и в этом случае.') }),
    h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить распознавание имени'), onclick: wkRemove })));
  return box;
}

// ---------- Профиль: голосовой помощник ----------

async function hpLoad() {
  try {
    [HP.list, HP.apps, HP.s, WK.list] = await Promise.all([call(studio.helper.list()), call(studio.helper.apps()), call(studio.settings.get()), call(studio.listen.list())]);
  } catch {
    return;
  }
  const b = $('rail-helper');
  if (b) b.hidden = !HP.list.current;
  hpSettings();
  wkSync();
}

async function hpSave(patch) {
  try {
    HP.s = await call(studio.settings.set(patch));
  } catch (err) {
    toast(errText(err.code));
  }
  hpSettings();
  wkSync();
}

function hpSettings() {
  const box = $('helper-settings');
  if (!box || !HP.list || !HP.s) return;
  box.innerHTML = '';
  const L = HP.list;
  const s = HP.s;
  box.append(h('p', { class: 'muted small', text: tr('Говорите, что сделать: открыть чат, написать сообщение, запустить игру, создать папку, найти в интернете. Модель работает на этом компьютере и скачивается по желанию. Речь в текст переводит сервер студии, как кнопка микрофона в чате.') }));
  if (!L.supported) {
    box.append(h('p', { class: 'muted small', text: HP_ERRORS.helper_unsupported }));
    return;
  }

  // Модели
  const list = h('div', { class: 'tts-list' });
  for (const m of L.models) list.append(hpModelRow(m, L));
  box.append(list, h('p', { class: 'muted small', text: tr('С первой моделью скачивается движок llama.cpp ({0}), ещё около {1}. Пока помощника не зовут, модель не занимает память: она выгружается после паузы.', L.engineTag, hpMb(L.engineSize)) }));
  if (!L.models.some((m) => m.installed)) return;

  // Видеокарта
  const dev = L.devices && L.devices[0];
  const vram = h('div', { class: 'field' }, h('span', { text: tr('Видеопамять для помощника') }),
    segOf([[0, tr('Только процессор')], [512, '512 ' + tr('МБ')], [1024, '1 ' + tr('ГБ')], [2048, '2 ' + tr('ГБ')]], s.helperVram, (v) => hpSave({ helperVram: v })),
    h('p', { class: 'muted small', text: L.devices === null
      ? tr('Видеокарта проверится при первом запуске модели.')
      : dev
        ? tr('Видеокарта: {0}, свободно {1} из {2} МБ. С видеокартой ответы быстрее, но в игре ей останется меньше памяти.', dev.name, dev.free, dev.total)
        : tr('Подходящей видеокарты не нашлось, помощник работает на процессоре.') }));
  box.append(vram);
  box.append(h('div', { class: 'field' }, h('span', { text: tr('Выгружать модель из памяти, если помощник молчит') }),
    segOf([[30, tr('30 с')], [60, tr('1 мин')], [180, tr('3 мин')], [600, tr('10 мин')]], s.helperIdle, (v) => hpSave({ helperIdle: v }))));

  // Разрешения
  const P = s.helperPerms;
  const perm = (k, text) => checkOf(text, !!P[k], (v) => hpSave({ helperPerms: { ...P, [k]: v } }));
  box.append(h('div', { class: 'field' }, h('span', { text: tr('Что помощнику можно') }),
    perm('nav', tr('Открывать разделы, чаты и инструменты студии')),
    perm('send', tr('Писать сообщения в чаты (каждое вы видите и подтверждаете)')),
    perm('apps', tr('Запускать программы и игры из списка ниже (каждый запуск подтверждаете)')),
    perm('folders', tr('Создавать папки на Рабочем столе, в Документах и Загрузках')),
    perm('web', tr('Искать в интернете и открывать сайты во встроенном браузере')),
    h('p', { class: 'muted small', text: tr('Удалять, переименовывать и перемещать файлы помощник не умеет совсем.') })));

  // Программы
  const apps = h('div', { class: 'col gap-s' });
  for (const a of HP.apps) {
    const name = h('input', { class: 'hp-app-name', value: a.name, maxlength: '60', title: tr('Так её называть помощнику') });
    name.addEventListener('change', async () => {
      try {
        HP.apps = await call(studio.helper.renameApp(a.id, name.value));
      } catch (err) {
        toast(errText(err.code));
      }
    });
    apps.append(h('div', { class: 'row gap-s hp-app' }, name,
      h('span', { class: 'muted small grow', text: a.missing ? tr('{0} (файла нет)', a.file) : a.file }),
      h('button', { class: 'btn btn-s btn-danger-ghost', type: 'button', text: tr('Убрать'), onclick: async () => {
        HP.apps = await call(studio.helper.removeApp(a.id));
        hpSettings();
      } })));
  }
  box.append(h('div', { class: 'field' }, h('span', { text: tr('Программы и игры') }), apps,
    h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s', type: 'button', text: tr('Добавить программу или игру'), onclick: async () => {
      try {
        HP.apps = await call(studio.helper.addApp());
      } catch (err) {
        toast(hpErr(err.code));
      }
      hpSettings();
    } })),
    h('p', { class: 'muted small', text: tr('Выберите .exe или ярлык (игры Steam и других лаунчеров: ярлык с Рабочего стола). Имя можно поменять: так помощник поймёт, что запускать.') })));

  // Клавиша и голос
  box.append(h('div', { class: 'field' }, h('span', { text: tr('Как позвать') }),
    h('p', { class: 'small', text: tr('{0} или кнопка "Помощник" слева. Скажите фразу и замолчите: конец фразы помощник поймёт сам.', HP_KEY_TEXT) }),
    checkOf(tr('{0} работает, даже когда окно студии свёрнуто (например, в игре)', HP_KEY_TEXT), s.helperGlobal, (v) => hpSave({ helperGlobal: v })),
    checkOf(tr('Читать ответы помощника вслух'), s.helperSpeak, (v) => hpSave({ helperSpeak: v }))));
  box.append(wkSettings(s));
}

function hpModelRow(m, L) {
  const pr = HP.progress.get(m.id);
  const meta = [hpGb(m.size), tr('в памяти около {0} ГБ', String(m.ram).replace('.', ',')), tr('лицензия: {0}', m.license)];
  const desc = m.id === 'qwen35-2b' ? tr('Обычный режим, подходит для большинства ноутбуков.') : tr('Умный режим: точнее понимает сложные просьбы, но медленнее, нужно 8 ГБ памяти и больше.');
  const actions = h('div', { class: 'row gap-s tts-actions' });
  if (m.busy || pr) {
    let text = tr('подготовка...');
    if (pr && pr.phase === 'engine') text = tr('движок: {0} из {1}', hpMb(pr.got || 0), hpMb(pr.size || 0));
    else if (pr && pr.phase === 'check') text = tr('проверяю скачанное...');
    else if (pr && pr.phase === 'unpack') text = tr('распаковка...');
    else if (pr && pr.size) text = tr('{0} из {1}', hpGb(pr.got || 0), hpGb(pr.size));
    const pct = pr && pr.size && pr.phase === 'download' ? Math.min(100, Math.round((pr.got / pr.size) * 100)) : 0;
    actions.append(h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'muted small', text }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Отмена'), onclick: () => studio.helper.cancel(m.id) }));
  } else if (!m.installed) {
    actions.append(h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Скачать'), onclick: () => hpInstall(m) }));
  } else {
    const on = L.current === m.id;
    actions.append(
      on ? h('span', { class: 'tag', text: tr('используется') }) : h('button', { class: 'btn btn-s', type: 'button', text: tr('Использовать'), onclick: () => hpSave({ helperModel: m.id }).then(hpLoad) }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить'), onclick: () => hpRemove(m) }),
    );
  }
  return h('div', { class: 'tts-row' },
    h('div', { class: 'grow' }, h('div', { text: m.name }), h('div', { class: 'muted small', text: desc }), h('div', { class: 'muted small', text: meta.join(' · ') })),
    actions);
}

async function hpInstall(m) {
  HP.progress.set(m.id, { phase: 'download', got: 0, size: m.size });
  hpSettings();
  try {
    HP.list = await call(studio.helper.install(m.id));
    if (!HP.list.models.some((x) => x.installed && x.id !== m.id)) await call(studio.settings.set({ helperModel: m.id }));
    toast(tr('Модель скачана. Позвать помощника: {0}.', HP_KEY_TEXT));
  } catch (err) {
    if (err.code !== 'cancelled') toast(hpErr(err.code));
  } finally {
    HP.progress.delete(m.id);
  }
  hpLoad();
}

async function hpRemove(m) {
  if (!(await modal({ title: tr('Удалить модель?'), body: tr('Файл модели удалится с компьютера. Скачать её можно снова.'), ok: tr('Удалить'), danger: true }))) return;
  try {
    HP.list = await call(studio.helper.remove(m.id));
  } catch (err) {
    toast(hpErr(err.code));
  }
  hpLoad();
}

let hpDrawTimer = 0;
studio.helper.onProgress((p) => {
  HP.progress.set(p.id, p);
  if (hpDrawTimer) return;
  hpDrawTimer = setTimeout(() => {
    hpDrawTimer = 0;
    hpSettings();
  }, 250);
});

hpLoad();
