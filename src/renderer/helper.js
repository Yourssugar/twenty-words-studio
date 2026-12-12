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
//   4. Короткий ответ показывается и читается вслух (голос озвучки из настроек нейросетей).
// Чтобы не ждать второго ответа модели, после инструмента говорим готовую фразу.

const HP = {
  list: null, // что скачано (helper:list)
  progress: new Map(), // id модели -> { phase, got, size }
  apps: [],
  memory: [], // заметки о пользователе (helper:memory)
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
  root: null, // доверенная папка для модели: { name, items, total }
  projUndo: [], // правки файлов проектов: [{ projectId, fileId, path, body }]
  lastChange: '', // что отменять словами "отмени": 'proj' или 'file'
};

const HP_KEY_TEXT = 'Ctrl+Alt+' + tr('Пробел');
const HP_MIC = '<svg viewBox="0 0 24 24"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3"/><path d="M19 3l1 2 2 1-2 1-1 2-1-2-2-1 2-1z"/></svg>';

const HP_ERRORS = {
  helper_unsupported: tr('Помощник работает только в Windows 10 и 11 (64 бита).'),
  helper_no_model: tr('Модель помощника не скачана. Настройки, Нейросети, "Голосовой помощник".'),
  helper_start_failed: tr('Модель не запустилась. Попробуйте меньше видеопамяти или только процессор.'),
  helper_failed: tr('Модель не ответила. Попробуйте ещё раз.'),
  helper_vcredist: tr('Движку не хватает библиотек Windows. Установите Microsoft Visual C++ Redistributable (x64) с сайта Microsoft и позовите помощника снова.'),
  helper_too_long: tr('Слишком длинный разговор. Начните заново.'),
  helper_unpack: tr('Не получилось распаковать движок. Нужна Windows 10 или новее.'),
  helper_no_perm: tr('Это помощнику пока не разрешено. Настройки, Нейросети, "Голосовой помощник".'),
  helper_app_missing: tr('Файла программы больше нет на месте. Добавьте её в список заново.'),
  helper_app_failed: tr('Windows не смогла запустить программу.'),
  helper_bad_name: tr('Такое имя папки Windows не примет.'),
  helper_apps_full: tr('В списке уже 40 программ.'),
  helper_no_root: tr('Доверенная папка не выбрана. Настройки, Нейросети, "Голосовой помощник".'),
  helper_root_missing: tr('Доверенной папки больше нет на месте. Выберите её заново в настройках нейросетей.'),
  helper_root_drive: tr('Целый диск выбрать нельзя. Создайте для помощника отдельную папку.'),
  helper_root_home: tr('Всю папку пользователя выбрать нельзя. Лучше отдельную папку, например в Документах.'),
  helper_root_system: tr('Системные папки и папки программ выбрать нельзя.'),
  helper_need_4b: tr('Это умеет только модель 4B. Её можно скачать и выбрать в настройках нейросетей.'),
  images_not_installed: tr('Модель для картинок не скачана. Настройки, Нейросети, "Голосовой помощник", блок "Картинки".'),
  images_busy: tr('Уже рисую другую картинку. Подождите.'),
  images_no_prompt: tr('Непонятно, что нарисовать.'),
  images_no_memory: tr('Для картинки не хватило памяти. Закройте игры и тяжёлые программы или включите рисование на процессоре в настройках нейросетей.'),
  images_failed: tr('Картинка не получилась. Попробуйте ещё раз.'),
  images_missing: tr('Этой картинки больше нет.'),
  helper_read_only: tr('Создавать, править и удалять файлы помощник не умеет: только находить, открывать и читать.'),
  helper_outside: tr('Это за пределами доверенной папки.'),
  helper_bad_ext: tr('Создавать можно только текстовые файлы: txt, md, csv, json, html и похожие.'),
  helper_trash_failed: tr('Windows не дала удалить в Корзину.'),
  helper_nothing_undo: tr('Отменять нечего.'),
  helper_bad_time: tr('Напоминание можно поставить на время в ближайшую неделю.'),
  helper_timers_full: tr('Уже 30 таймеров и напоминаний. Отмените ненужные.'),
  helper_screenshot_failed: tr('Не получилось снять экран.'),
  listen_not_installed: tr('Распознавание имени не скачано. Настройки, Нейросети, "Голосовой помощник".'),
  tts_unpack: tr('Не получилось распаковать файлы. Нужна Windows 10 или новее.'),
  busy: tr('Уже скачивается.'),
  network: tr('Не удалось скачать: нет связи.'),
  download_failed: tr('Файл не найден на сервере загрузки. Попробуйте позже.'),
  bad_package: tr('Скачанный файл не совпал с ожидаемым. Попробуйте ещё раз.'),
  cancelled: tr('Отменено.'),
};
const hpErr = (code) => HP_ERRORS[code] || errText(code);
// Ошибки с подробностями: какой файл не нашёлся, какие подошли.
function hpErrOf(e) {
  const d = e && e.detail;
  const one = Array.isArray(d) ? '' : String(d || '');
  switch (e && e.code) {
    case 'helper_file_missing': return tr('В доверенной папке нет "{0}".', one);
    case 'helper_file_many': return tr('Подходит несколько: {0}. Какой?', (Array.isArray(d) ? d : []).join(', '));
    case 'helper_not_text': return tr('{0} не текстовый файл, его можно только открыть.', one);
    case 'helper_file_big': return tr('{0} слишком большой, чтобы прочитать целиком.', one);
    case 'helper_file_exists': return tr('{0} уже есть.', one);
    case 'helper_undo_trash': return tr('Удалённое лежит в Корзине Windows, вернуть {0} можно оттуда.', one);
    default: return hpErr(e && e.code);
  }
}
// Как call(), но с подробностями ошибки.
async function hpF(promise) {
  const r = await promise;
  if (!r.ok) throw Object.assign(new Error(r.error), { code: r.error, detail: r.detail });
  return r.data;
}
// Можно ли выбранной модели читать и менять файлы (4B).
function hpWriter() {
  const m = HP.list && HP.list.models.find((x) => x.id === HP.list.current);
  return !!(m && m.writer);
}
const HP_APPS_ENUM = 40; // больше программ: названия не перечисляем в подсказке, ищем по сказанному
const hpGb = (n) => (n / 1073741824).toFixed(2).replace('.', ',') + tr(' ГБ');
const hpMb = (n) => Math.round(n / 1048576) + tr(' МБ');

// ---------- окошко помощника ----------

function hpPop() {
  if (HP.pop) return HP.pop;
  const status = h('div', { class: 'hp-status' });
  const heard = h('div', { class: 'hp-heard' });
  const reply = h('div', { class: 'hp-reply' });
  const meta = h('div', { class: 'hp-meta muted small' });
  const media = h('div', { class: 'hp-media' });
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
    media,
    h('div', { class: 'row gap-s hp-row' }, input, mic),
  );
  el.hidden = true;
  document.body.append(el);
  HP.pop = { el, status, heard, reply, meta, media, input, mic };
  imDraw();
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
    openSettings('ai', 'helper-card');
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
  const r = { rec, stream, chunks: [], pcm: [], pcmLen: 0, started: Date.now(), spoke: 0, quietFrom: 0, floor: 0, n: 0, cancel: false, ctx: null };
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
      // Копия в 16 кГц: распознать на компьютере, если сервер недоступен.
      if (r.pcmLen < HP_PCM_MAX) {
        const part = wkDown(d, r.ctx.sampleRate / WK_RATE).subarray(0, HP_PCM_MAX - r.pcmLen);
        r.pcm.push(part);
        r.pcmLen += part.length;
      }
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
  // Распознавание на компьютере: модель имени (25 МБ). Точнее сервер, поэтому она запасная,
  // если не включено "всегда на компьютере".
  const pcm = hpPcm(r);
  const local = !!(pcm && hpSttReady());
  const offline = !!(S.status && S.status !== 'online');
  let text = '';
  try {
    if (local && ((HP.s && HP.s.helperSttLocal) || offline)) text = await hpSttLocal(pcm);
    else {
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const res = await call(studio.voice.transcribe(id, bytes, 'audio/webm', local));
        text = ((res && res.text) || '').trim();
      } catch (err) {
        if (!local || err.code === 'bad_audio') throw err;
        text = await hpSttLocal(pcm);
      }
    }
  } catch (err) {
    HP.state = 'idle';
    hpDraw();
    if (err.code === 'local_stt') hpSay(tr('Не удалось распознать речь на компьютере. Можно написать текстом.'));
    else if (err.code === 'helper_vcredist') hpSay(hpErr(err.code));
    else if (err.code === 'network' || err.code === 'timeout') hpSay(tr('Нет связи с сервером, речь не распознать. В настройках нейросетей можно скачать распознавание речи: тогда помощник поймёт и без сервера.'));
    else hpSay(errText(err.code));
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

const HP_PCM_MAX = 20 * 16000;

function hpPcm(r) {
  if (!r.pcmLen || r.pcmLen < 0.3 * WK_RATE) return null;
  const out = new Float32Array(r.pcmLen);
  let at = 0;
  for (const part of r.pcm) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// Чем распознать на компьютере: whisper (точнее, если скачан) или модель имени.
const WH = { list: null };
// Картинки для 4B: { list, job: { prompt, state, step, total, started }, last: { id, url, prompt, seconds } }
const IM = { list: null, job: null, last: null };
const hpSttReady = () => !!((WH.list && WH.list.installed) || (WK.list && WK.list.installed));

// Подсказка для whisper: имя помощника, чаты и люди, чтобы он писал их правильно.
function hpSttPrompt() {
  const names = [String((HP.s && HP.s.helperName) || '').split(',')[0].trim()];
  if (typeof S !== 'undefined' && S.rooms) {
    for (const r of S.rooms.values()) if (r.kind !== 'dm') names.push(hpRoomName(r));
    for (const u of S.users.values()) if (!S.me || u.id !== S.me.id) names.push(u.name);
  }
  return names.filter(Boolean).join(', ').slice(0, 280);
}

async function hpSttLocal(pcm) {
  if (HP.pop) HP.pop.meta.textContent = tr('Распознаю на компьютере...');
  try {
    if (WH.list && WH.list.installed) {
      try {
        return String(await call(studio.whisper.recognize(pcm, LANG === 'en' ? 'en' : 'ru', hpSttPrompt())) || '').trim();
      } catch (err) {
        // Whisper не запустился: модель имени, если есть. Нет библиотек Visual C++: скажем об этом.
        if (!(WK.list && WK.list.installed)) throw err;
      }
    }
    return String(await call(studio.listen.recognize(pcm)) || '').trim();
  } catch (err) {
    throw Object.assign(new Error('local_stt'), { code: err && err.code === 'helper_vcredist' ? 'helper_vcredist' : 'local_stt' });
  } finally {
    if (HP.pop) HP.pop.meta.textContent = '';
  }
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
  pictures: 'Картинки',
  analyst: 'Аналитик',
  profile: 'Профиль',
  settings: 'Настройки',
  neuro: 'Нейросети',
};
// Профиль, Настройки и Нейросети: один раздел с тремя вкладками.
const HP_SET_TABS = { profile: 'profile', settings: 'app', neuro: 'ai' };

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
  // Время не здесь, а в просьбе (hpNow): тогда начало подсказки не меняется каждую минуту
  // и движок не пересчитывает его заново (кэш подсказки).
  const root = HP.s.helperRoot ? HP.root || { name: HP.s.helperRoot.split(/[\\/]/).pop(), items: [], total: 0 } : null;
  const writer = hpWriter();
  const fileRule = !root
    ? (en ? '- You cannot delete, rename or move files and cannot do anything else on the computer except the tools.' : '- Удалять, переименовывать и перемещать файлы ты не умеешь. Других действий на компьютере, кроме инструментов, тоже нет.')
    : writer
      ? (en ? `- In the trusted folder "${root.name}" you find, open and read files. You cannot create, change, rename or delete files. Outside it you touch nothing. File names are relative to it, e.g. "Notes/ideas.txt".`
        : `- В доверенной папке "${root.name}" ты находишь, открываешь и читаешь файлы. Создавать, менять, переименовывать и удалять файлы ты не умеешь. За её пределами ничего не трогаешь. Имена файлов считаются от неё, например "Заметки/идеи.txt".`)
      : (en ? `- In the trusted folder "${root.name}" you can only find and open files. Reading them needs the 4B model (Settings, "AI models"). You cannot create, change or delete files.`
        : `- В доверенной папке "${root.name}" ты только находишь и открываешь файлы. Читать их умеет модель 4B (её выбирают в Настройках, вкладка "Нейросети"). Создавать, менять и удалять файлы ты не умеешь.`);
  const lines = en
    ? [
      'You are the voice helper in the Twenty Words Studio app on the user\'s computer.',
      'Rules:',
      '- Answer in English, no lists or markup: the answer is read aloud.',
      '- A command (open, write, start, find, set) is done with a tool right away, without asking again, and answered with one short phrase.',
      '- A question or conversation (what can you do, how can you help, advice, explain something) gets a full friendly answer, 3-8 sentences, with examples of phrases the user can say.',
      '- Take names of chats, people, programs and tools only from the lists below. If nothing fits, say so.',
      fileRule,
    ]
    : [
      'Ты голосовой помощник в приложении Twenty Words Studio на компьютере пользователя.',
      'Правила:',
      '- Отвечай по-русски, без списков и разметки: ответ читается вслух.',
      '- Команду (открой, напиши, запусти, найди, поставь) сразу выполняй инструментом, не переспрашивай, и отвечай одной короткой фразой.',
      '- На вопрос или разговор (что ты умеешь, чем можешь помочь, совет, объясни) отвечай полно и дружелюбно, 3-8 предложений, с примерами фраз, которые можно сказать.',
      '- О себе и о пользователе говори без родовых окончаний: "Сделано", "Не вышло", а не "сделал" или "сделала".',
      '- Названия чатов, людей, программ и инструментов бери только из списков ниже. Если подходящего нет, так и скажи.',
      fileRule,
    ];
  lines.push(hpAbilities());
  const mem = hpMemoryLines();
  if (mem) lines.push(mem);
  const none = en ? 'none' : 'нет';
  if (perms.nav || perms.send) {
    lines.push((en ? 'Chats: ' : 'Чаты: ') + list(rooms.map((r) => r.name), none) + '.');
    lines.push((en ? 'People (private chats): ' : 'Люди (личные чаты): ') + list(people.map((p) => p.name), none) + '.');
  }
  if (perms.nav && tools.length) lines.push((en ? 'Studio tools: ' : 'Инструменты студии: ') + tools.map((t) => t.name).join(', ') + '.');
  if (perms.apps) {
    const names = HP.apps.filter((a) => !a.missing).map((a) => a.name);
    if (names.length > HP_APPS_ENUM) lines.push(en ? 'Programs and games: any installed program by its name.' : 'Программы и игры: любая установленная, по названию.');
    else lines.push((en ? 'Programs and games: ' : 'Программы и игры: ') + list(names, en ? 'the list is empty, programs are added in Settings, "AI models"' : 'список пуст, их добавляют в Настройках, вкладка "Нейросети"') + '.');
  }
  if (perms.nav && typeof PJ !== 'undefined' && PJ.loaded) {
    const titles = PJ.list.map((x) => x.title).slice(0, 30);
    if (titles.length) lines.push((en ? 'Studio projects: ' : 'Проекты студии: ') + titles.join(', ') + '.');
    const cur = hpProjCur();
    if (cur) {
      const f = cur.fileList.find((x) => x.id === PJ.sel);
      const here = S.view === 'projects';
      lines.push((en ? `${here ? 'Open' : 'Last opened'} project "${cur.title}", files: ` : `${here ? 'Открыт' : 'Последний открытый'} проект "${cur.title}", файлы: `) + cur.fileList.slice(0, 30).map((x) => x.path).join(', ') + '.' +
        (f ? (en ? ` Selected file: ${f.path}.` : ` Выбран файл: ${f.path}.`) : ''));
    }
  }
  if (root && root.items.length) {
    const top = root.items.map((x) => x.name + (x.dir ? '/' : '')).join(', ') + (root.total > root.items.length ? (en ? ' and more' : ' и другие') : '');
    lines.push((en ? 'In the trusted folder: ' : 'В доверенной папке: ') + top + '.');
  }
  lines.push(en
    ? 'Examples: "open the work zone" -> open_chat. "tell Bogdan the call is at eight" -> send_message(chat="Bogdan", text="The call is at eight").'
    : 'Примеры: "открой рабочую зону" -> open_chat(chat="Рабочая зона"). "напиши Богдану, что созвон в восемь" -> send_message(chat="Богдан", text="Созвон в восемь").');
  return lines.join('\n');
}

// Что помощник умеет сейчас и что включается в настройках: для ответа на "что ты умеешь".
function hpAbilities() {
  const en = LANG === 'en';
  const P = HP.s.helperPerms;
  const writer = hpWriter();
  const on = [];
  const off = [];
  const put = (cond, ru, eng) => (cond ? on : off).push(en ? eng : ru);
  on.push(en ? 'timers and reminders, studio music and radio, Windows volume' : 'таймеры и напоминания, музыка и радио студии, громкость Windows');
  put(P.nav, 'открывать разделы, чаты, инструменты и проекты студии, читать новые сообщения и делать сводки за день', 'open studio sections, chats, tools and projects, read new messages and summarize the day');
  put(P.send, 'писать сообщения и отправлять скриншоты в чаты', 'write messages and send screenshots to chats');
  put(P.apps, 'запускать программы и игры', 'start programs and games');
  put(!!HP.s.helperRoot, writer ? 'искать, открывать, читать и пересказывать файлы в доверенной папке' : 'искать и открывать файлы в доверенной папке', writer ? 'find, open, read and summarize files in the trusted folder' : 'find and open files in the trusted folder');
  if (writer) put(P.nav, 'объяснять код в Проектах', 'explain code in Projects');
  put(P.folders, 'создавать папки на Рабочем столе, в Документах и Загрузках', 'create folders on the Desktop, in Documents and Downloads');
  put(P.web, 'искать в интернете', 'search the internet');
  put(!!HP.s.helperMemory, 'запоминать заметки о пользователе', 'remember notes about the user');
  if (writer && IM.list && IM.list.installed) on.push(en ? 'draw pictures by description (you write the description in English yourself); all drawn pictures are in the section "Pictures" (open_section pictures), the user can also draw there directly' : 'рисовать картинки по описанию (описание для модели ты пишешь сам по-английски); все нарисованные картинки лежат в разделе "Картинки" (open_section pictures), там же человек может рисовать сам');
  if (typeof anReady === 'function' && anReady()) on.push(en ? 'pass questions about documents and hard tasks to the Analyst (the big local AI, it answers in its own window)' : 'передавать вопросы о документах и сложные задачи Аналитику (большой локальный ИИ, отвечает в своём окне)');
  let t = (en ? 'What you can do now: ' : 'Что ты умеешь сейчас: ') + on.join('; ') + '.';
  if (off.length) t += (en ? ' Turned off, the user can turn it on in Settings, "AI models" tab, "Voice helper": ' : ' Выключено, человек может включить в Настройках, вкладка "Нейросети", блок "Голосовой помощник": ') + off.join('; ') + '.';
  if (!writer) t += en ? ' Reading files and explaining code needs the 4B model (Settings, "AI models").' : ' Читать файлы и объяснять код умеет модель 4B (выбирается в Настройках, вкладка "Нейросети").';
  t += en ? ' You never create, edit or delete files: if asked, say so.' : ' Создавать, править и удалять файлы ты не умеешь никогда: если просят, так и скажи.';
  t += en ? ' You can be called with a hotkey, the button on the left, or by name if that is on.' : ' Позвать тебя можно клавишей, кнопкой слева или по имени, если это включено.';
  return t;
}

// Память о пользователе для подсказки: самые новые заметки, не больше 1500 знаков.
function hpMemoryLines() {
  if (!HP.s.helperMemory || !HP.memory || !HP.memory.length) return '';
  const out = [];
  let left = 1500;
  for (let i = HP.memory.length - 1; i >= 0 && left > 0; i--) {
    out.unshift('- ' + HP.memory[i].text);
    left -= HP.memory[i].text.length + 3;
  }
  return (LANG === 'en' ? 'What you remember about the user (your memory, use it when it helps):\n' : 'Что ты помнишь о пользователе (твоя память, используй, когда это к месту):\n') + out.join('\n');
}

// Время для просьбы: дата и час, чтобы помощник знал "сегодня" и "вечером".
function hpNow() {
  const en = LANG === 'en';
  return new Date().toLocaleString(en ? 'en-GB' : 'ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function hpFn(name, description, props, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties: props, required: required || Object.keys(props) } } };
}

// Инструменты: только то, что разрешено в настройках.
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
  if (p.nav) {
    out.push(hpFn('whats_new', 'Read aloud new (unread) messages from all chats, or from one chat. With summary: a short summary of everything written today.', {
      chat: { type: 'string', description: 'Optional: only this chat or person' },
      summary: { type: 'boolean', description: 'true: summary of the whole day ("что нового за сегодня", "сводка", "о чём сегодня говорили") instead of reading unread messages one by one' },
    }, []));
    out.push(hpFn('read_chat', 'Read aloud the last messages of a chat or a person ("what did Bogdan write", "what is in the work zone").', {
      chat: chatArg,
      person: { type: 'string', description: 'Optional: only messages of this person inside a room' },
      summary: { type: 'boolean', description: 'true: retell the recent conversation briefly ("о чём говорили", "перескажи чат") instead of reading the last messages' },
    }, ['chat']));
  }
  // Таймеры, музыка и громкость: всегда, это ничего не меняет за пределами студии.
  out.push(hpFn('set_timer', 'Start a timer. When it ends, the helper says so.', {
    minutes: { type: 'number', description: 'Duration in minutes, may be fractional: 0.5 = 30 seconds' },
    label: { type: 'string', description: 'Optional: what the timer is for, e.g. "чай"' },
  }, ['minutes']));
  out.push(hpFn('set_reminder', 'Remind the user about something at a time (today, or another day within a week).', {
    text: { type: 'string', description: 'What to remind about, e.g. "позвонить маме"' },
    time: { type: 'string', description: 'Time "HH:MM" (24h), optionally with date "YYYY-MM-DD HH:MM"' },
    in_minutes: { type: 'number', description: 'Or: in how many minutes' },
  }, ['text']));
  out.push(hpFn('list_timers', 'Tell which timers and reminders are set.', {}, []));
  out.push(hpFn('cancel_timer', 'Cancel a timer or reminder.', { which: { type: 'string', description: 'Its label or text; "all" cancels everything' } }, []));
  out.push(hpFn('music', 'Control the studio music player.', {
    action: { type: 'string', enum: ['play', 'pause', 'next', 'louder', 'quieter', 'source'] },
    source: { type: 'string', enum: ['studio', 'folder', 'radio', 'ambient'], description: 'For action=source: studio = музыка студии, folder = моя папка, radio = радио, ambient = фоновые звуки' },
  }, ['action']));
  out.push(hpFn('system_volume', 'Change the Windows sound volume.', {
    action: { type: 'string', enum: ['up', 'down', 'mute'] },
    percent: { type: 'number', description: 'How much, default 10' },
  }, ['action']));
  if (p.send) {
    out.push(hpFn('screenshot_to_chat', 'Take a screenshot and send it to a chat or a person. The user sees it and confirms first.', {
      chat: chatArg,
      text: { type: 'string', description: 'Optional caption' },
    }, ['chat']));
    out.push(hpFn('send_message', 'Send a text message to a chat room or a person. The user confirms before it is sent.', {
      chat: chatArg,
      text: { type: 'string', description: 'Message text as the user wants it, in the user\'s language, without the words "напиши" or "send"' },
    }));
  }
  if (p.apps) {
    const names = HP.apps.filter((a) => !a.missing).map((a) => a.name);
    if (names.length > HP_APPS_ENUM) out.push(hpFn('open_app', 'Start an installed program or game by its name.', { name: { type: 'string', description: 'Program name as the user said it, e.g. "Steam" or "Блокнот"' } }));
    else if (names.length) out.push(hpFn('open_app', 'Start a program or game from the user\'s list.', { name: { type: 'string', enum: names } }));
  }
  if (p.nav && typeof PJ !== 'undefined') {
    const projArg = { type: 'string', description: 'Project name from the list. Empty: the open project' };
    const pfArg = { type: 'string', description: 'File name in the project, e.g. "index.html". Empty: the selected file' };
    out.push(hpFn('open_project', 'Open a studio project (section Projects), optionally a file in it.', { project: projArg, file: pfArg }, ['project']));
    out.push(hpFn('run_project', 'Run a studio project in its own window.', { project: projArg }, []));
    out.push(hpFn('ask_assistant', 'Send a project file to the studio Assistant (big server models) with a question, for big code changes or hard questions.', { project: projArg, file: pfArg, question: { type: 'string' } }, ['question']));
    if (hpWriter()) {
      out.push(hpFn('explain_project_file', 'Read a project file to explain it, a function in it, or answer a question about the code.', { project: projArg, file: pfArg, question: { type: 'string', description: 'What to explain, in the user\'s words' } }, ['question']));
    }
  }
  if (HP.s.helperRoot) {
    const fileArg = { type: 'string', description: 'File or folder name or path inside the trusted folder, e.g. "список покупок" or "Заметки/идеи.txt"' };
    out.push(hpFn('find_files', 'Find files or folders in the trusted folder by part of the name.', {
      query: { type: 'string', description: 'Part of the name, e.g. "отчёт" or "скрин"' },
      newest: { type: 'boolean', description: 'true: newest first' },
    }, ['query']));
    out.push(hpFn('open_file', 'Open a file or folder from the trusted folder in its usual program. Empty name opens the trusted folder itself.', { name: fileArg }, []));
    if (hpWriter()) {
      out.push(hpFn('read_file', 'Read a text file from the trusted folder to answer about it, retell or explain it.', {
        name: fileArg,
        whole: { type: 'boolean', description: 'true: the user wants a summary or retelling of the whole file, even a long one' },
      }, ['name']));
    }
  }
  if (typeof anReady === 'function' && anReady()) {
    out.push(hpFn('ask_analyst', 'Pass a question or a task to the Analyst, the big local AI of the studio. It reads and analyzes documents in the user\'s folder, compares, calculates, writes reports, answers hard questions. It answers in its own window, in text. Use it when the user names the Analyst or asks for analysis, a comparison, a report or a long document.', {
      question: { type: 'string', description: 'The question or task in the user\'s words, complete, without "спроси аналитика"' },
    }));
  }
  if (hpWriter() && IM.list && IM.list.installed) {
    out.push(hpFn('draw_image', 'Draw a picture with the local image model. You write the picture description yourself, in English. The picture appears in the helper window in 10-60 seconds (several minutes without a video card).', {
      prompt: { type: 'string', description: 'Detailed picture description in ENGLISH, 20-80 words: subject, setting, style (photo, illustration, pixel art, watercolor...), light, colors, composition. Any text to show in the picture in "quotes".' },
      shape: { type: 'string', enum: ['square', 'portrait', 'landscape', 'wide'], description: 'square by default; portrait = vertical (phone, poster); landscape = horizontal; wide = 16:9 (wallpaper, video cover)' },
    }, ['prompt']));
  }
  if (HP.s.helperMemory) {
    out.push(hpFn('memory', 'Your memory about the user. save: when the user asks to remember something about them, or tells a lasting fact about themselves (name, likes, habits, plans, who is who in the team). Not for one-time things and not for notes to a file. forget: remove a note, or everything.', {
      action: { type: 'string', enum: ['save', 'forget'] },
      text: { type: 'string', description: 'save: the fact in third person, short, e.g. "Зовут Саша, любит стратегии". forget: which note, or "all"' },
    }, ['action', 'text']));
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
function hpClean(t, max = 600) {
  return String(t || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/<\/?tool_call>[\s\S]*/g, '')
    .replace(/[*_#`>]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .trim()
    .slice(0, max);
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
  if (HP.s.helperPerms.nav && typeof PJ !== 'undefined' && !PJ.loaded) {
    try {
      await pjLoadList();
    } catch {
      /* без списка проектов */
    }
  }
  HP.memory = [];
  if (HP.s.helperMemory) {
    try {
      HP.memory = await call(studio.helper.memory());
    } catch {
      /* без памяти */
    }
  }
  if (HP.s.helperRoot) {
    try {
      const l = await hpF(studio.hfiles.list(''));
      HP.root = { name: HP.s.helperRoot.split(/[\\/]/).pop(), items: l.items.slice(0, 25), total: l.total };
    } catch {
      HP.root = null;
    }
  } else HP.root = null;
  const user = { role: 'user', content: text.slice(0, 1000) + '\n(' + (LANG === 'en' ? 'now ' : 'сейчас ') + hpNow() + ')' };
  const messages = [{ role: 'system', content: hpSystem() }, ...HP.history.flat(), user];
  const tools = hpTools();
  const my = ++HP.ctrl;
  HP.state = 'think';
  hpDraw();
  const t0 = Date.now();
  let r;
  try {
    r = await call(studio.helper.complete(messages, tools, 500));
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
  const said = []; // фразы для ответа вслух
  // До трёх шагов: например, прочитать файл и ответить по нему или прочитать и дописать.
  // Если инструмент не просит продолжения, говорим готовую фразу без второго вызова модели.
  for (let step = 0; ; step++) {
    if (!r.tool_calls.length) {
      const t = hpClean(r.content, 1500);
      if (t) {
        said.push(t);
        turn.push({ role: 'assistant', content: t });
      } else if (!said.length) said.push(tr('Непонятно, что сделать. Скажите по-другому.'));
      break;
    }
    HP.state = 'act';
    hpDraw();
    turn.push({ role: 'assistant', content: r.content || '', tool_calls: r.tool_calls });
    const now = [];
    let more = false;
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
        res = { ok: false, say: hpErrOf(err) };
      }
      if (res.say) now.push(res.say);
      if (res.followup) more = true;
      turn.push({ role: 'tool', tool_call_id: c.id, content: res.followup || (res.ok ? 'OK. ' : 'ERROR. ') + res.say });
    }
    said.push(...now);
    if (my !== HP.ctrl) return;
    if (!more || step >= 2) {
      if (now.length) turn.push({ role: 'assistant', content: now.join(' ') });
      break;
    }
    HP.state = 'think';
    hpDraw();
    try {
      r = await call(studio.helper.complete([...messages.slice(0, -1), ...turn], tools, 600));
    } catch (err) {
      if (my !== HP.ctrl) return;
      said.push(hpErr(err.code));
      break;
    }
    if (my !== HP.ctrl) return;
  }
  const say = said.join(' ');
  // Три последних обмена. Прочитанные файлы в памяти не держим: только начало.
  HP.history = [...HP.history, turn.map((m) => (m.role === 'tool' && m.content.length > 300 ? { ...m, content: m.content.slice(0, 300) + '...' } : m))].slice(-3);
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

// С 0.9.4 помощник файлы не меняет. Если модель всё же позовёт старый инструмент, отказ.
const HP_CHANGE_TOOLS = new Set(['edit_project_file', 'create_file', 'append_to_file', 'edit_file', 'rename_file', 'make_folder', 'delete_file', 'undo_last']);

async function hpRun(name, a) {
  const P = HP.s.helperPerms;
  if (HP_CHANGE_TOOLS.has(name)) return { ok: false, say: hpErr('helper_read_only') };
  switch (name) {
    case 'open_section': {
      if (!P.nav) return HP_NOT_ALLOWED();
      const v = Object.keys(HP_SECTIONS).includes(a.section) ? a.section : Object.keys(HP_SECTIONS).find((k) => hpScore(a.section, tr(HP_SECTIONS[k])) >= 60);
      if (!v) return { ok: false, say: tr('Нет такого раздела.') };
      if (HP_SET_TABS[v]) openSettings(HP_SET_TABS[v]);
      else setView(v);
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
      const go = await hpConfirm({
        title: tr('Отправить сообщение?'),
        body: h('div', { class: 'col gap-s' },
          h('p', { text: (f.one.kind === 'dm' ? tr('Кому: ') : tr('Куда: ')) + f.one.name }),
          ta,
          h('p', { class: 'muted small', text: tr('Текст записал помощник, его можно поправить.') })),
        ok: tr('Отправить'),
      }, tr('Сообщение. Кому: {0}. Текст: {1}. Отправить?', f.one.name, text.slice(0, 300).replace(/[.!?]+$/, '')));
      const final = ta.value.trim();
      if (!go || !final) return { ok: false, say: tr('Не отправлено.') };
      const sent = await sendWithImages(f.one.id, final, { count: 0, busy: false, clear() {} });
      return sent ? { ok: true, say: tr('Отправлено.') } : { ok: false, say: tr('Не получилось отправить.') };
    }
    case 'set_timer': {
      const min = Number(a.minutes);
      if (!(min > 0) || min > 24 * 60) return { ok: false, say: tr('Таймер можно поставить от нескольких секунд до суток.') };
      const t = await hpF(studio.helper.timerAdd('timer', Date.now() + min * 60000, String(a.label || '')));
      return { ok: true, say: tr('Таймер на {0}{1}.', hpDur(min * 60000, true), t.text ? ', ' + t.text : '') };
    }
    case 'set_reminder': {
      const at = hpWhen(a.time, a.in_minutes);
      if (!at) return { ok: false, say: tr('Непонятно, когда напомнить. Скажите время, например "в 18:30" или "через час".') };
      const text = String(a.text || '').trim();
      if (!text) return { ok: false, say: tr('Непонятно, о чём напомнить.') };
      await hpF(studio.helper.timerAdd('reminder', at, text));
      return { ok: true, say: tr('Напомню {0}: {1}.', hpAt(at), text) };
    }
    case 'list_timers': {
      const list = await hpF(studio.helper.timers());
      if (!list.length) return { ok: true, say: tr('Таймеров и напоминаний нет.') };
      return { ok: true, say: list.map((t) => (t.kind === 'timer' ? tr('Таймер{0}: ещё {1}', t.text ? ' ' + t.text : '', hpDur(t.at - Date.now())) : tr('Напоминание {0}: {1}', hpAt(t.at), t.text))).join('. ') + '.' };
    }
    case 'cancel_timer': {
      const list = await hpF(studio.helper.timers());
      if (!list.length) return { ok: true, say: tr('Таймеров и напоминаний нет.') };
      const w = String(a.which || '').trim();
      if (/^(all|все|всё)$/i.test(w)) {
        const n = await hpF(studio.helper.timerCancel('', true));
        return { ok: true, say: tr('Отменено всё: {0}.', n) };
      }
      let t = list.length === 1 ? list[0] : null;
      if (w) {
        const f = hpPick(w, list, (x) => [x.text || (x.kind === 'timer' ? tr('таймер') : tr('напоминание'))]);
        t = f.one || (f.many ? null : t);
        if (f.many) return { ok: false, say: tr('Подходит несколько: {0}. Какой?', f.many.map((x) => x.text || tr('таймер')).join(', ')) };
      }
      if (!t) return { ok: false, say: tr('Какой отменить? Сейчас: {0}.', list.map((x) => x.text || tr('таймер')).join(', ')) };
      await hpF(studio.helper.timerCancel(t.id, false));
      return { ok: true, say: t.kind === 'timer' ? tr('Таймер отменён.') : tr('Напоминание "{0}" отменено.', t.text) };
    }
    case 'music':
      return hpMusic(String(a.action || ''), String(a.source || ''));
    case 'system_volume': {
      const action = ['up', 'down', 'mute'].includes(a.action) ? a.action : '';
      if (!action) return { ok: false, say: tr('Непонятно, что сделать со звуком.') };
      await hpF(studio.helper.volume(action, Math.round((Number(a.percent) || 10) / 2)));
      return { ok: true, say: action === 'mute' ? tr('Звук выключен или включён обратно.') : action === 'up' ? tr('Громче.') : tr('Тише.') };
    }
    case 'screenshot_to_chat': {
      if (!P.send) return HP_NOT_ALLOWED();
      return hpScreenshot(String(a.chat || ''), String(a.text || ''));
    }
    case 'whats_new': {
      if (!P.nav) return HP_NOT_ALLOWED();
      return a.summary === true ? hpDaySummary(String(a.chat || '')) : hpWhatsNew(String(a.chat || ''));
    }
    case 'read_chat': {
      if (!P.nav) return HP_NOT_ALLOWED();
      return a.summary === true ? hpChatSummary(String(a.chat || ''), String(a.person || '')) : hpReadChat(String(a.chat || ''), String(a.person || ''));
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
      if (HP.s.helperAppsAsk) {
        const go = await hpConfirm({ title: tr('Запустить {0}?', f.one.name), body: f.one.file ? tr('Помощник запустит программу из вашего списка: {0}', f.one.file) : tr('Помощник запустит программу из меню Пуск.'), ok: tr('Запустить') }, tr('Запустить {0}?', f.one.name));
        if (!go) return { ok: false, say: tr('Не запускаю.') };
      }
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
    // ---------- проекты студии ----------
    case 'open_project': {
      if (!P.nav) return HP_NOT_ALLOWED();
      const pr = await hpProj(a.project);
      if (pr.say) return pr;
      const f = a.file ? hpProjFile(pr.full, a.file) : null;
      if (a.file && !f) return { ok: false, say: tr('В проекте {0} нет файла "{1}".', pr.full.title, a.file) };
      openProjectsView({ project: pr.full.id, file: f ? f.id : undefined });
      return { ok: true, say: f ? tr('Открываю {0} в проекте {1}.', f.path, pr.full.title) : tr('Открываю проект {0}.', pr.full.title) };
    }
    case 'run_project': {
      if (!P.nav) return HP_NOT_ALLOWED();
      const pr = await hpProj(a.project);
      if (pr.say) return pr;
      if (!PJ.cur || PJ.cur.id !== pr.full.id || PJ.cur.snap) await selectProject(pr.full.id);
      if (S.view !== 'projects') setView('projects');
      await runCurrent();
      return { ok: true, say: tr('Запускаю {0}.', pr.full.title) };
    }
    case 'draw_image': {
      if (!hpWriter()) return { ok: false, say: hpErr('helper_need_4b') };
      if (!IM.list || !IM.list.installed) return { ok: false, say: hpErr('images_not_installed') };
      if (IM.job) return { ok: false, say: hpErr('images_busy') };
      const prompt = String(a.prompt || '').trim();
      if (!prompt) return { ok: false, say: hpErr('images_no_prompt') };
      imStart(prompt, String(a.shape || 'square'));
      return { ok: true, say: HP.s.imagesGpu === false ? tr('Рисую на процессоре, это займёт несколько минут. Картинка появится здесь.') : tr('Рисую, картинка появится здесь.') };
    }
    case 'ask_analyst': {
      if (typeof anFromHelper !== 'function') return { ok: false, say: tr('Аналитик не скачан.') };
      const q = String(a.question || '').trim();
      if (!q) return { ok: false, say: tr('Что спросить у Аналитика?') };
      return anFromHelper(q);
    }
    case 'ask_assistant': {
      if (!P.nav) return HP_NOT_ALLOWED();
      const pr = await hpProj(a.project);
      if (pr.say) return pr;
      const f = hpProjFile(pr.full, a.file);
      if (!f) return { ok: false, say: tr('Непонятно, какой файл отправить.') };
      if (!PJ.cur || PJ.cur.id !== pr.full.id || PJ.cur.snap) await selectProject(pr.full.id, f.id);
      await sendToChat(f);
      // Вопрос попадает в поле ввода. Отправляет человек сам: это тратит лимит Ассистента.
      setTimeout(() => {
        const ta = $('ai-text');
        if (ta && a.question) {
          ta.value = String(a.question).slice(0, 2000);
          ta.dispatchEvent(new Event('input'));
        }
      }, 200);
      return { ok: true, say: tr('Файл {0} у Ассистента, вопрос в поле ввода. Проверьте и отправьте.', f.path) };
    }
    case 'explain_project_file': {
      if (!P.nav) return HP_NOT_ALLOWED();
      if (!hpWriter()) return { ok: false, say: hpErr('helper_need_4b') };
      const pr = await hpProj(a.project);
      if (pr.say) return pr;
      const f = hpProjFile(pr.full, a.file);
      if (!f) return { ok: false, say: tr('Непонятно, какой файл объяснить.') };
      const part = hpCodePart(f.body || '', String(a.question || ''), 6000);
      return { ok: true, say: '', followup: `Project ${pr.full.title}, file ${f.path}` + (part.cut ? ' (only a part, the file is longer)' : '') + ':\n' + part.text + '\n\n' +
        (LANG === 'en' ? 'Now answer the user\'s question about this code simply and briefly, 2-4 sentences, no code blocks: the answer is read aloud.' : 'Теперь ответь на вопрос пользователя про этот код просто и коротко, 2-4 предложения, без блоков кода: ответ читается вслух.') };
    }
    case 'edit_project_file': {
      if (!P.projects) return HP_NOT_ALLOWED();
      if (!hpWriter()) return { ok: false, say: hpErr('helper_need_4b') };
      return hpEditProjectFile(a);
    }

    // ---------- доверенная папка ----------
    case 'find_files': {
      const list = await hpF(studio.hfiles.find(String(a.query || ''), 'any', '', a.newest === true));
      if (!list.length) return { ok: false, say: tr('В доверенной папке ничего похожего на "{0}" нет.', a.query || '') };
      hpFilesToast(list.slice(0, 5));
      return { ok: true, say: tr('Найдено: {0}.', list.slice(0, 5).map((x) => x.rel).join(', ')) };
    }
    case 'open_file': {
      const r = await hpF(studio.hfiles.open(String(a.name || '')));
      if (r.how === 'folder') return { ok: true, say: tr('Открываю папку {0}.', r.rel || HP.root?.name || '') };
      if (r.how === 'shown') return { ok: true, say: tr('{0} показан в Проводнике: такие файлы помощник сам не открывает.', r.rel) };
      return { ok: true, say: tr('Открываю {0}.', r.rel) };
    }
    case 'read_file': {
      if (a.whole === true) return hpFileSummary(String(a.name || ''));
      const r = await hpF(studio.hfiles.read(String(a.name || ''), 6000));
      // Текст уходит модели следующим шагом, она и отвечает.
      return { ok: true, say: '', followup: (r.cut ? `File ${r.rel} (only the beginning, the file is longer):\n` : `File ${r.rel}:\n`) + r.text + '\n\n' + (LANG === 'en' ? 'Now answer the user\'s request about this file briefly.' : 'Теперь коротко ответь на просьбу пользователя по этому файлу.') };
    }
    case 'create_file': {
      const r = await hpF(studio.hfiles.create(String(a.name || ''), String(a.content || '')));
      HP.lastChange = 'file';
      hpUndoToast(tr('Создан {0}', r.rel));
      return { ok: true, say: tr('Создан файл {0}.', r.rel) };
    }
    case 'append_to_file': {
      const text = String(a.text || '').trim();
      if (!text) return { ok: false, say: tr('Непонятно, что записать.') };
      const r = await hpF(studio.hfiles.append(String(a.name || ''), text));
      HP.lastChange = 'file';
      hpUndoToast(tr('Изменён {0}', r.rel));
      return { ok: true, say: r.created ? tr('Создан файл {0}, запись добавлена.', r.rel) : tr('Добавлено в {0}.', r.rel) };
    }
    case 'edit_file':
      return hpEditFile(String(a.name || ''), String(a.instruction || ''));
    case 'rename_file': {
      const r = await hpF(studio.hfiles.rename(String(a.name || ''), String(a.new_name || '')));
      HP.lastChange = 'file';
      hpUndoToast(tr('{0} теперь {1}', r.from, r.rel));
      return { ok: true, say: tr('Готово: {0} теперь {1}.', r.from, r.rel) };
    }
    case 'make_folder': {
      const r = await hpF(studio.hfiles.mkdir(String(a.name || '')));
      return { ok: true, say: r.existed ? tr('Папка {0} уже есть.', r.rel) : tr('Папка {0} создана.', r.rel) };
    }
    case 'delete_file': {
      const w = await hpF(studio.hfiles.what(String(a.name || '')));
      const go = await hpConfirm({
        title: tr('Удалить в Корзину?'),
        body: w.dir ? tr('Папка {0} и всё, что в ней ({1}).', w.rel, w.count) : tr('Файл {0}.', w.rel),
        ok: tr('Удалить'),
        danger: true,
      }, tr('Удалить {0} в Корзину?', w.rel));
      if (!go) return { ok: false, say: tr('Не удаляю.') };
      await hpF(studio.hfiles.trash(w.rel));
      return { ok: true, say: tr('{0} в Корзине.', w.rel) };
    }
    case 'memory':
      return hpMemoryTool(String(a.action || ''), String(a.text || ''));
    case 'undo_last': {
      if (HP.lastChange === 'proj' && HP.projUndo.length) return hpProjUndo();
      const r = await hpF(studio.hfiles.undo());
      if (r.kind === 'create') return { ok: true, say: tr('Отменено: {0} убран в Корзину.', r.rel) };
      if (r.kind === 'edit') return { ok: true, say: tr('Отменено: {0} снова в прежнем виде.', r.rel) };
      return { ok: true, say: tr('Отменено: {0} на прежнем месте.', r.rel) };
    }
    default:
      return { ok: false, say: tr('Этого я не умею.') };
  }
}

// Правка файла: модель отдельным запросом переписывает его целиком по просьбе человека.
// Старая версия сохраняется, отменить можно кнопкой или словами "отмени".
async function hpEditFile(name, instruction) {
  if (!instruction.trim()) return { ok: false, say: tr('Непонятно, что поменять.') };
  const f = await hpF(studio.hfiles.read(name, 8000));
  if (f.cut) return { ok: false, say: tr('{0} слишком большой, чтобы переписать целиком. Можно дописать в конец.', f.rel) };
  const en = LANG === 'en';
  const sys = en
    ? 'You edit text files. You get a file and an instruction. Output the complete new text of the file with the change made. Change only what the instruction asks, keep everything else exactly. No explanations, no quotes, no ``` around it.'
    : 'Ты редактор текстовых файлов. Тебе дают файл и указание. Выведи полный новый текст файла с внесённой правкой. Меняй только то, что просят, остальное оставь как есть. Без пояснений, без кавычек и без ``` вокруг.';
  const r = await call(studio.helper.complete([
    { role: 'system', content: sys },
    { role: 'user', content: (en ? 'Instruction: ' : 'Указание: ') + instruction.slice(0, 1000) + '\n\n' + (en ? 'File ' : 'Файл ') + f.rel + ':\n' + f.text },
  ], [], 3000));
  let out = String(r.content || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const fence = out.match(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/);
  if (fence) out = fence[1];
  out = out.replace(/^\n+/, '');
  if (!out.trim()) return { ok: false, say: tr('Модель не прислала новый текст. Попробуйте сказать по-другому.') };
  if (f.text.endsWith('\n') && !out.endsWith('\n')) out += '\n';
  if (out === f.text) return { ok: true, say: tr('В {0} ничего не поменялось.', f.rel) };
  // Подозрительно короткий ответ: модель могла потерять часть файла.
  if (out.length < f.text.length * 0.5 && f.text.length > 400 && !/удал|убер|сократ|короч|delete|remove|shorten/i.test(instruction)) {
    hpFront();
    const go = await modal({ title: tr('Сохранить правку?'), body: tr('Новая версия {0} заметно короче старой ({1} вместо {2} знаков). Возможно, модель что-то потеряла.', f.rel, out.length, f.text.length), ok: tr('Сохранить') });
    if (!go) return { ok: false, say: tr('Правку не сохраняю.') };
  }
  await hpF(studio.hfiles.replace(f.rel, out));
  HP.lastChange = 'file';
  const a = new Set(f.text.split('\n'));
  const b = new Set(out.split('\n'));
  const plus = [...b].filter((x) => !a.has(x)).length;
  const minus = [...a].filter((x) => !b.has(x)).length;
  hpUndoToast(tr('Изменён {0}: строк +{1} -{2}', f.rel, plus, minus));
  return { ok: true, say: tr('Готово, {0} изменён.', f.rel) };
}

// ---------- таймеры, музыка, снимок экрана ----------

// "5 минут", "1 час 20 минут", "30 секунд" для ответа вслух, словами: голос читает их лучше
// сокращений. acc: винительный падеж ("таймер на 1 минуту"), иначе именительный ("ещё 1 минута").
function hpPlural(n, one, few, many) {
  const a = n % 10;
  const b = n % 100;
  return n + ' ' + (a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many);
}
function hpDur(ms, acc) {
  const sec = Math.max(1, Math.round(ms / 1000));
  const en = LANG === 'en';
  const S_ = (n) => (en ? n + (n === 1 ? ' second' : ' seconds') : hpPlural(n, acc ? 'секунду' : 'секунда', 'секунды', 'секунд'));
  const M_ = (n) => (en ? n + (n === 1 ? ' minute' : ' minutes') : hpPlural(n, acc ? 'минуту' : 'минута', 'минуты', 'минут'));
  const H_ = (n) => (en ? n + (n === 1 ? ' hour' : ' hours') : hpPlural(n, 'час', 'часа', 'часов'));
  if (sec < 60) return S_(sec);
  const min = Math.round(sec / 60);
  if (min < 60) return M_(min);
  const hh = Math.floor(min / 60);
  const mm = min % 60;
  return mm ? H_(hh) + ' ' + M_(mm) : H_(hh);
}

// Время напоминания вслух: "в 18:30", "завтра в 9:00", "10 декабря в 12:00".
function hpAt(at) {
  const d = new Date(at);
  const now = new Date();
  const hm = d.toLocaleTimeString(LANG === 'en' ? 'en-GB' : 'ru-RU', { hour: '2-digit', minute: '2-digit' });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86400000);
  if (diff === 0) return tr('в {0}', hm);
  if (diff === 1) return tr('завтра в {0}', hm);
  return tr('{0} в {1}', d.toLocaleDateString(LANG === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long' }), hm);
}

// Когда напомнить: "HH:MM" (сегодня, а если прошло, завтра), "YYYY-MM-DD HH:MM" или через N минут.
function hpWhen(time, inMinutes) {
  const n = Number(inMinutes);
  if (n > 0) return Date.now() + n * 60000;
  const m = String(time || '').trim().match(/^(?:(\d{4})-(\d{2})-(\d{2})[ T])?(\d{1,2})[:.](\d{2})$/);
  if (!m) return 0;
  const now = new Date();
  const d = m[1] ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : new Date(now.getFullYear(), now.getMonth(), now.getDate(), +m[4], +m[5]);
  if (!m[1] && d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  const at = d.getTime();
  return at > Date.now() && at < Date.now() + 7 * 86400000 ? at : 0;
}

// Таймер сработал (из src/main/helper-timers.js): звук, уведомление и голос.
studio.helper.onTimer((t) => {
  for (let i = 0; i < 3; i++) setTimeout(() => hpBeep(i % 2 === 0), i * 260);
  const text = t.kind === 'timer'
    ? (t.text ? tr('Таймер "{0}": время вышло.', t.text) : tr('Таймер: время вышло.'))
    : t.missed ? tr('Пропущенное напоминание ({0}): {1}', new Date(t.at).toLocaleString(LANG === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }), t.text) : tr('Напоминание: {0}', t.text);
  HP.background = !document.hasFocus();
  hpSay(text);
});
studio.helper.timers(); // запускает таймеры: окно готово их слушать

async function hpMusic(action, source) {
  if (typeof PL === 'undefined' || !PL.s) return { ok: false, say: tr('Плеер ещё не готов.') };
  if (action === 'play') {
    await playMusic();
    return { ok: true, say: tr('Включаю музыку.') };
  }
  if (action === 'pause') {
    stopMusic();
    return { ok: true, say: tr('Музыка на паузе.') };
  }
  if (action === 'next') {
    await nextTrack(true);
    return { ok: true, say: PL.cur && PL.cur.title ? tr('Дальше: {0}.', PL.cur.title) : tr('Следующий трек.') };
  }
  if (action === 'louder' || action === 'quieter') {
    const v = Math.max(0, Math.min(1, Math.round(((PL.s.musicVolume || 0.5) + (action === 'louder' ? 0.15 : -0.15)) * 100) / 100));
    onMusicSettings(await call(studio.settings.set({ musicVolume: v })));
    return { ok: true, say: tr('Громкость музыки {0}%.', Math.round(v * 100)) };
  }
  if (action === 'source' && ['studio', 'folder', 'radio', 'ambient'].includes(source)) {
    await setSource(source);
    if (!PL.playing) await playMusic();
    const names = { studio: tr('музыка студии'), folder: tr('ваша папка'), radio: tr('радио'), ambient: tr('фоновые звуки') };
    return { ok: true, say: tr('Играет: {0}.', names[source]) };
  }
  return { ok: false, say: tr('Непонятно, что сделать с музыкой.') };
}

// Снимок экрана в чат: сначала окно с картинкой, подписью и кнопкой "Отправить".
async function hpScreenshot(chat, caption) {
  const f = hpFindChat(chat);
  if (!f.one) return hpChatMiss(chat, f);
  if (typeof imagesAllowedIn === 'function' && !imagesAllowedIn(f.one.id)) return { ok: false, say: tr('В общих чатах картинок нет. Отправьте в личку или подчат.') };
  // Окошко помощника не должно попасть на снимок.
  const pop = HP.pop && !HP.pop.el.hidden ? HP.pop.el : null;
  if (pop) pop.style.visibility = 'hidden';
  let url;
  try {
    await new Promise((r) => setTimeout(r, 120));
    url = await call(studio.helper.screenshot());
  } finally {
    if (pop) pop.style.visibility = '';
  }
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const img = await chatWebP(new Blob([bytes], { type: 'image/jpeg' }));
  const ta = h('textarea', { class: 'hp-edit', rows: '2', maxlength: '2000', placeholder: tr('Подпись (можно пусто)') });
  ta.value = caption.trim();
  const go = await hpConfirm({
    title: tr('Отправить снимок экрана?'),
    body: h('div', { class: 'col gap-s' },
      h('p', { text: (f.one.kind === 'dm' ? tr('Кому: ') : tr('Куда: ')) + f.one.name }),
      h('img', { class: 'hp-shot', src: img.url, alt: '' }),
      ta),
    ok: tr('Отправить'),
    wide: true,
  }, tr('Снимок экрана. Кому: {0}. Отправить?', f.one.name));
  if (!go) return { ok: false, say: tr('Не отправлено.') };
  const att = {
    count: 1,
    busy: false,
    upload: async (room) => [(await call(studio.chatImages.upload(room, img.b64, img.w, img.h))).id],
    clear() {},
  };
  const sent = await sendWithImages(f.one.id, ta.value.trim(), att);
  return sent ? { ok: true, say: tr('Снимок отправлен.') } : { ok: false, say: tr('Не получилось отправить.') };
}

// ---------- подтверждение голосом ----------

// Окно подтверждения. Если помощник слушает имя (распознавание на компьютере), вопрос
// читается вслух, и можно ответить "да" или "нет", не трогая мышь.
async function hpConfirm(opts, spoken) {
  hpFront();
  const voice = typeof WK !== 'undefined' && WK.on && WK.ready;
  if (voice) {
    WK.confirm = true;
    if (spoken && HP.s && HP.s.helperSpeak && typeof sayQueue === 'function') {
      sayStop();
      sayQueue('helper', spoken + ' ' + tr('Да или нет?'));
    }
  }
  try {
    return await modal(opts);
  } finally {
    if (voice) WK.confirm = false;
  }
}

const HP_YES = /^(да|ага|угу|давай|конечно|верно|точно|подтверждаю|отправ|запуска|удаля|сохраня|yes|yeah|yep|sure|ok|okay|окей|send|go)/;
const HP_NO = /^(нет|не надо|не нужно|отмен|стоп|не отправ|не запуска|не удаля|no|nope|cancel|stop)/;

// Ответ на открытое окно подтверждения. true: ответ понят.
function hpVoiceAnswer(text) {
  const t = hpNorm(text).replace(/^(помощник|эй|ну)\s+/, '');
  if (HP_NO.test(t)) {
    $('modal-cancel').click();
    return true;
  }
  if (HP_YES.test(t)) {
    $('modal-ok').click();
    return true;
  }
  return false;
}

// ---------- чаты вслух ----------

// Сообщение для чтения вслух: без ссылок, кодов эмодзи и разметки.
function hpMsgText(m) {
  let t = m.text || '';
  t = t.replace(/https?:\/\/\S+/g, tr('ссылка')).replace(/:[a-z0-9_-]{2,30}:/gi, '').replace(/[*_`>#]+/g, '').replace(/\s+/g, ' ').trim();
  if (m.sticker) t = t || tr('стикер');
  if (m.voice) t = m.voice.text ? tr('голосовое: ') + m.voice.text : tr('голосовое сообщение');
  if (!t && m.images && m.images.length) t = tr('картинка');
  return t.length > 300 ? t.slice(0, 300) + '...' : t;
}

// Фразы подряд: у каждой своя точка, вопрос остаётся вопросом.
const hpJoin = (lines) => lines.map((x) => x.trim()).filter(Boolean).map((x) => (/[.!?]$/.test(x) ? x : x + '.')).join(' ');

const hpWho = (id) => (S.users.get(id) || {}).name || tr('кто-то');

function hpRoomName(r) {
  if (r.kind === 'dm') return hpWho(r.peer);
  return r.kind === 'public' ? tr(r.title || '') : r.title || '';
}

// Последние сообщения комнаты: из памяти, если они свежие, иначе с сервера.
async function hpRoomMsgs(id) {
  let list = S.msgs.get(id);
  if (!list || S.stale.has(id)) {
    try {
      const r = await call(studio.api.messages(id));
      list = new Map(r.messages.map((m) => [m.id, m]));
    } catch {
      /* нет связи: что есть в памяти */
    }
  }
  return [...(list || new Map()).values()].sort((a, b) => a.id - b.id);
}

function hpMarkRead(r, msgs) {
  if (!msgs.length) return;
  r.unread = 0;
  r.mentions = 0;
  studio.chat.send({ t: 'read', room: r.id, id: msgs[msgs.length - 1].id });
  if (typeof renderSide === 'function') renderSide();
}

// "Что нового": непрочитанное по чатам, сначала личные. Прочитанное вслух отмечается прочитанным.
async function hpWhatsNew(chat) {
  let rooms = [...S.rooms.values()].filter((r) => r.unread > 0);
  if (chat) {
    const f = hpFindChat(chat);
    if (!f.one) return hpChatMiss(chat, f);
    rooms = rooms.filter((r) => r.id === f.one.id);
    if (!rooms.length) return { ok: true, say: tr('{0}: нового нет.', f.one.name) };
  }
  if (!rooms.length) return { ok: true, say: tr('Новых сообщений нет.') };
  rooms.sort((a, b) => (b.kind === 'dm') - (a.kind === 'dm') || b.unread - a.unread);
  const parts = [];
  let budget = 900; // столько знаков читаем за раз, остальное только числом
  const rest = [];
  for (const r of rooms) {
    if (budget <= 0) {
      rest.push(r);
      continue;
    }
    const msgs = (await hpRoomMsgs(r.id)).filter((m) => m.user !== S.me.id).slice(-Math.min(r.unread, 5));
    const lines = msgs.map((m) => (r.kind === 'dm' ? '' : hpWho(m.user) + ': ') + hpMsgText(m)).filter((x) => x.trim());
    const head = r.kind === 'dm' ? tr('{0} в личке', hpRoomName(r)) : tr('Чат {0}', hpRoomName(r));
    const more = r.unread > msgs.length ? tr(' (последние {0} из {1})', msgs.length, r.unread) : '';
    const text = head + more + ': ' + hpJoin(lines);
    parts.push(text);
    budget -= text.length;
    hpMarkRead(r, msgs);
  }
  if (rest.length) parts.push(tr('Ещё есть новое: {0}.', rest.map(hpRoomName).join(', ')));
  return { ok: true, say: parts.join(' ') };
}

// "Что написал Богдан": личный чат с человеком, или его сообщения в комнате, или просто
// последние сообщения комнаты.
async function hpReadChat(chat, person) {
  const f = hpFindChat(chat);
  if (!f.one) return hpChatMiss(chat, f);
  const r = S.rooms.get(f.one.id) || { id: f.one.id, kind: f.one.kind, peer: null };
  let msgs = await hpRoomMsgs(f.one.id);
  let who = null;
  if (person) {
    const p = hpPick(person, [...S.users.values()], (u) => [u.name, u.login || '']);
    if (!p.one) return { ok: false, say: tr('Непонятно, чьи сообщения прочитать.') };
    who = p.one;
    msgs = msgs.filter((m) => m.user === who.id);
  } else if (f.one.kind === 'dm') {
    msgs = msgs.filter((m) => m.user !== S.me.id);
  }
  msgs = msgs.slice(-3);
  if (!msgs.length) return { ok: true, say: who ? tr('{0}, чат {1}: сообщений нет.', who.name, f.one.name) : tr('{0}: сообщений нет.', f.one.name) };
  const lines = msgs.map((m) => (f.one.kind === 'dm' || who ? '' : hpWho(m.user) + ': ') + hpMsgText(m));
  const head = f.one.kind === 'dm' ? tr('{0} пишет', f.one.name) : who ? tr('{0}, чат {1}', who.name, f.one.name) : tr('Чат {0}', f.one.name);
  if (S.rooms.has(r.id) && r.unread) hpMarkRead(r, msgs);
  return { ok: true, say: head + ': ' + hpJoin(lines) };
}

// ---------- память о пользователе ----------

async function hpMemoryTool(action, text) {
  if (!HP.s.helperMemory) return { ok: false, say: tr('Память выключена в настройках нейросетей.') };
  const list = HP.memory || [];
  if (action === 'save') {
    if (text.trim().length < 3) return { ok: false, say: tr('Непонятно, что запомнить.') };
    const r = await call(studio.helper.memoryAdd(text));
    HP.memory = r.list;
    hpSettingsSoon();
    return { ok: true, say: r.replaced ? tr('Обновлено в памяти.') : tr('Запомню.') };
  }
  if (action !== 'forget') return { ok: false, say: tr('Непонятно, что сделать с памятью.') };
  if (!list.length) return { ok: true, say: tr('В памяти пока ничего нет.') };
  if (/^(all|все|всё|всю|вся|все заметки|всю память)$/i.test(text.trim())) {
    const go = await hpConfirm({ title: tr('Очистить память помощника?'), body: tr('Удалятся все заметки ({0}).', list.length), ok: tr('Очистить'), danger: true }, tr('Очистить память помощника?'));
    if (!go) return { ok: true, say: tr('Отменено.') };
    HP.memory = await call(studio.helper.memoryClear());
    hpSettingsSoon();
    return { ok: true, say: tr('Память очищена.') };
  }
  // Ищем заметку по словам: хватает совпадения одного слова из сказанного.
  const words = hpNorm(text).split(' ').filter((w) => w.length >= 3).map((w) => w.slice(0, Math.max(3, w.length - 2)));
  const scored = list.map((n) => {
    const t = hpNorm(n.text);
    return { n, s: words.filter((w) => t.includes(w)).length };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  if (!scored.length) return { ok: false, say: tr('Такой заметки в памяти нет.') };
  if (scored.length > 1 && scored[1].s === scored[0].s) return { ok: false, say: tr('Подходит несколько заметок: {0}. Какую забыть?', scored.slice(0, 3).map((x) => x.n.text).join('; ')) };
  HP.memory = await call(studio.helper.memoryRemove(scored[0].n.id));
  hpSettingsSoon();
  return { ok: true, say: tr('Забыто: {0}.', scored[0].n.text.replace(/[.!?]+$/, '')) };
}

// Настройки перерисовываются, если открыты: там список заметок.
function hpSettingsSoon() {
  if (hpDrawTimer) return;
  hpDrawTimer = setTimeout(() => {
    hpDrawTimer = 0;
    hpSettings();
  }, 250);
}

// ---------- сводки ----------

// Сколько текста отдать модели за раз: у 2B контекст меньше. Инструменты в этот вызов
// не идут, поэтому места больше, чем в обычном разговоре.
const hpSumBudget = () => (hpWriter() ? 11000 : 8000);

// Отдельный вызов модели без инструментов: пересказать текст по заданию.
async function hpSummarize(task, text, tokens = 350) {
  HP.state = 'think';
  hpDraw();
  const sys = LANG === 'en'
    ? 'You write short summaries that are read aloud. Plain sentences, no lists, no markup, no headings. Keep people\'s names as written. Do not invent anything that is not in the text.'
    : 'Ты пишешь короткие пересказы, их читают вслух. Обычные предложения, без списков, разметки и заголовков. Имена людей пиши как в тексте. Не придумывай того, чего в тексте нет.';
  const r = await call(studio.helper.complete([{ role: 'system', content: sys }, { role: 'user', content: task + '\n\n' + text }], [], tokens));
  HP.state = 'act';
  hpDraw();
  return hpClean(r.content, 1500);
}

// Строки переписки для модели: с конца, пока помещаются.
function hpChatLines(items, budget) {
  const out = [];
  let left = budget;
  for (let i = items.length - 1; i >= 0 && left > 0; i--) {
    const line = items[i];
    if (!line) continue;
    out.unshift(line);
    left -= line.length + 1;
  }
  return { text: out.join('\n'), cut: out.length < items.filter(Boolean).length };
}

function hpDay0() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const hpClock = (ts) => new Date(ts).toLocaleTimeString(LANG === 'en' ? 'en-GB' : 'ru-RU', { hour: '2-digit', minute: '2-digit' });

// "Что нового за сегодня": сводка всей сегодняшней переписки. Прочитанным ничего не отмечается:
// это пересказ, а не сами сообщения.
async function hpDaySummary(chat) {
  const day0 = hpDay0();
  let rooms = [...S.rooms.values()];
  if (chat) {
    const f = hpFindChat(chat);
    if (!f.one) return hpChatMiss(chat, f);
    rooms = [S.rooms.get(f.one.id) || { id: f.one.id, kind: f.one.kind, title: f.one.name }];
  } else {
    const lastTs = (r) => (r.last && r.last.ts) || 0;
    rooms = rooms.filter((r) => lastTs(r) >= day0 || r.unread > 0 || S.msgs.has(r.id)).sort((a, b) => lastTs(b) - lastTs(a)).slice(0, 12);
  }
  const lines = [];
  const active = [];
  for (const r of rooms) {
    const msgs = (await hpRoomMsgs(r.id)).filter((m) => m.ts >= day0 && !m.deleted);
    if (!msgs.length) continue;
    const name = hpRoomName(r);
    active.push(name);
    lines.push(...msgs.map((m) => {
      const t = hpMsgText(m);
      return t ? `[${name}, ${hpClock(m.ts)}] ${m.user === S.me.id ? tr('Я') : hpWho(m.user)}: ${t}` : '';
    }));
  }
  const proj = hpProjToday(day0);
  if (!lines.length) {
    const quiet = chat ? tr('{0}: сегодня сообщений нет.', hpRoomName(rooms[0]) || chat) : tr('Сегодня в чатах тихо.');
    return { ok: true, say: proj ? quiet + ' ' + proj : quiet };
  }
  const part = hpChatLines(lines, hpSumBudget());
  const me = (S.users.get(S.me.id) || {}).name || '';
  const task = (LANG === 'en'
    ? `Summarize today's team chat in 3-6 sentences: who wrote about what, what was decided, what is asked of the user${me ? ' (' + me + ', shown as "Я")' : ''}. Mention the chat names. Answer in English.`
    : `Сделай сводку сегодняшней переписки команды в 3-6 предложениях: кто о чём писал, что решили, что просят у пользователя${me ? ' (' + me + ', в тексте "Я")' : ''}. Называй чаты.`) +
    (part.cut ? (LANG === 'en' ? ' Only the latest messages are given.' : ' Даны только последние сообщения.') : '');
  const sum = await hpSummarize(task, part.text);
  return { ok: true, say: [sum || tr('Не получилось пересказать.'), proj].filter(Boolean).join(' ') };
}

// Проекты, которые менялись сегодня: только названия, без модели.
function hpProjToday(day0) {
  if (typeof PJ === 'undefined' || !PJ.loaded || !Array.isArray(PJ.list)) return '';
  const ms = (v) => (typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v || '') || 0);
  const list = PJ.list.filter((x) => x.kind !== 'drafts' && ms(x.updated) >= day0).map((x) => x.title).slice(0, 5);
  return list.length ? tr('Сегодня менялись проекты: {0}.', list.join(', ')) : '';
}

// "О чём говорили в рабочей зоне": пересказ последних сообщений чата.
async function hpChatSummary(chat, person) {
  const f = hpFindChat(chat);
  if (!f.one) return hpChatMiss(chat, f);
  let msgs = (await hpRoomMsgs(f.one.id)).filter((m) => !m.deleted);
  let who = null;
  if (person) {
    const p = hpPick(person, [...S.users.values()], (u) => [u.name, u.login || '']);
    if (!p.one) return { ok: false, say: tr('Непонятно, чьи сообщения пересказать.') };
    who = p.one;
    msgs = msgs.filter((m) => m.user === who.id);
  }
  msgs = msgs.slice(-80);
  if (!msgs.length) return { ok: true, say: tr('{0}: сообщений нет.', f.one.name) };
  const day0 = hpDay0();
  const lines = msgs.map((m) => {
    const t = hpMsgText(m);
    const when = m.ts >= day0 ? hpClock(m.ts) : new Date(m.ts).toLocaleDateString(LANG === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'short' }) + ' ' + hpClock(m.ts);
    return t ? `[${when}] ${m.user === S.me.id ? tr('Я') : hpWho(m.user)}: ${t}` : '';
  });
  const part = hpChatLines(lines, hpSumBudget());
  const task = LANG === 'en'
    ? `Retell this ${f.one.kind === 'dm' ? 'private chat with ' + f.one.name : 'chat "' + f.one.name + '"'}${who ? ' (only messages by ' + who.name + ')' : ''} in 2-5 sentences: what it is about, what was decided, what is still open. Answer in English.`
    : `Перескажи ${f.one.kind === 'dm' ? 'личную переписку с ' + f.one.name : 'чат "' + f.one.name + '"'}${who ? ' (здесь только сообщения, автор: ' + who.name + ')' : ''} в 2-5 предложениях: о чём речь, что решили, что осталось открытым.`;
  const sum = await hpSummarize(task, part.text);
  return { ok: true, say: sum || tr('Не получилось пересказать.') };
}

// Пересказ длинного файла из доверенной папки (только 4B): по частям, потом общий итог.
// До 40 000 знаков, это около пяти частей и минуты-двух работы на процессоре.
async function hpFileSummary(name) {
  const r = await hpF(studio.hfiles.read(name, 40000));
  const size = hpSumBudget();
  const en = LANG === 'en';
  if (r.text.length <= size) {
    const sum = await hpSummarize(en ? `Retell the file ${r.rel} in 3-6 sentences: what it is and the main points. Answer in English.` : `Перескажи файл ${r.rel} в 3-6 предложениях: что это и главное в нём.`, r.text, 450);
    return { ok: true, say: sum || tr('Не получилось пересказать.') };
  }
  // Режем по абзацам, чтобы части не обрывались на середине фразы.
  const parts = [];
  let rest = r.text;
  while (rest.length) {
    let end = Math.min(rest.length, size);
    if (end < rest.length) {
      const br = rest.lastIndexOf('\n', end);
      if (br > size * 0.6) end = br + 1;
    }
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  const notes = [];
  const p = HP.pop;
  for (let i = 0; i < parts.length; i++) {
    if (p) p.meta.textContent = tr('Читаю часть {0} из {1}...', i + 1, parts.length);
    const note = await hpSummarize(en ? `Part ${i + 1} of ${parts.length} of the file ${r.rel}. Write down its main points in 2-4 sentences. Answer in English.` : `Часть ${i + 1} из ${parts.length} файла ${r.rel}. Запиши главное из неё в 2-4 предложениях.`, parts[i], 250);
    if (note) notes.push(note);
  }
  if (p) p.meta.textContent = '';
  if (!notes.length) return { ok: true, say: tr('Не получилось пересказать.') };
  const sum = await hpSummarize(en ? `These are notes on the parts of the file ${r.rel}, in order. Retell the whole file in 4-7 sentences.${r.cut ? ' The file is longer, only its beginning was read.' : ''} Answer in English.` : `Это заметки по частям файла ${r.rel} по порядку. Перескажи весь файл в 4-7 предложениях.${r.cut ? ' Файл длиннее, прочитано только начало.' : ''}`, notes.join('\n\n'), 500);
  const tail = r.cut ? ' ' + tr('Это пересказ начала: файл длиннее 40 тысяч знаков.') : '';
  return { ok: true, say: (sum || notes.join(' ')) + tail };
}

// ---------- проекты: поиск, правка, отмена ----------

// Открытый в разделе проект (не снимок).
function hpProjCur() {
  return typeof PJ !== 'undefined' && PJ.cur && !PJ.cur.snap ? PJ.cur : null;
}

// Проект по названию, пустое название: открытый. Ответ { full } или { ok: false, say }.
async function hpProj(name) {
  if (!PJ.loaded) await pjLoadList();
  let id = 0;
  if (!String(name || '').trim()) {
    const cur = hpProjCur();
    if (!cur) return { ok: false, say: tr('Какой проект? Скажите название.') };
    id = cur.id;
  } else {
    const f = hpPick(name, PJ.list, (x) => [x.title]);
    if (f.many) return { ok: false, say: tr('Подходит несколько: {0}. Какой?', f.many.map((x) => x.title).join(', ')) };
    if (!f.one) return { ok: false, say: tr('Проекта "{0}" нет.', name) };
    id = f.one.id;
  }
  // Свежая версия, если проект открыт и в нём есть несохранённый текст.
  if (hpProjCur() && hpProjCur().id === id) await flushDraft();
  return { full: hpProjCur() && hpProjCur().id === id ? hpProjCur() : await pjFull(id, true) };
}

// Файл проекта: по имени (с расширением и без), иначе выбранный, иначе index.html или единственный.
function hpProjFile(p, name) {
  const list = p.fileList || [];
  if (String(name || '').trim()) {
    const want = String(name).trim().toLowerCase();
    const exact = list.find((f) => f.path.toLowerCase() === want || f.path.toLowerCase().split('/').pop() === want);
    if (exact) return exact;
    const r = hpPick(name, list, (f) => [f.path, f.path.replace(/\.[a-z0-9]+$/i, ''), f.path.split('/').pop().replace(/\.[a-z0-9]+$/i, '')]);
    return r.one || null;
  }
  if (hpProjCur() && hpProjCur().id === p.id) {
    const sel = list.find((f) => f.id === PJ.sel);
    if (sel) return sel;
  }
  return list.find((f) => /(^|\/)index\.html$/i.test(f.path)) || (list.length === 1 ? list[0] : null);
}

// Кусок кода для маленькой модели: файл целиком или окрестность того, о чём спросили
// (имя функции или переменной из вопроса).
function hpCodePart(body, question, max) {
  if (body.length <= max) return { text: body, cut: false };
  const words = (question.match(/[A-Za-z_$][\w$]{2,}/g) || []).filter((w) => body.includes(w));
  let at = 0;
  for (const w of words) {
    const re = new RegExp('(function\\s+|const\\s+|let\\s+|var\\s+|class\\s+|def\\s+|id=["\']|\\.)' + w.replace(/[$]/g, '\\$&') + '\\b');
    const m = re.exec(body);
    at = m ? m.index : body.indexOf(w);
    if (at >= 0) break;
  }
  const from = Math.max(0, body.lastIndexOf('\n', Math.max(0, at - Math.floor(max / 4))) + 1);
  return { text: body.slice(from, from + max), cut: true };
}

// Построчная разница для окна подтверждения: [['=', строка], ['+', строка], ['-', строка]].
function hpDiff(a, b) {
  const A = a.split('\n');
  const B = b.split('\n');
  // Общее начало и конец отрезаем, середину сравниваем LCS (файлы до 8000 знаков, это быстро).
  let s0 = 0;
  while (s0 < A.length && s0 < B.length && A[s0] === B[s0]) s0++;
  let e0 = 0;
  while (e0 < A.length - s0 && e0 < B.length - s0 && A[A.length - 1 - e0] === B[B.length - 1 - e0]) e0++;
  const a2 = A.slice(s0, A.length - e0);
  const b2 = B.slice(s0, B.length - e0);
  const n = a2.length;
  const m = b2.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a2[i] === b2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = A.slice(0, s0).map((x) => ['=', x]);
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a2[i] === b2[j]) {
      out.push(['=', a2[i++]]);
      j++;
    } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) out.push(['+', b2[j++]]);
    else out.push(['-', a2[i++]]);
  }
  return out.concat(A.slice(A.length - e0).map((x) => ['=', x]));
}

// Изменения с тремя строками вокруг, остальное свёрнуто.
function hpDiffView(d) {
  const box = h('div', { class: 'hp-diff' });
  const near = d.map((x, k) => x[0] !== '=' || d.slice(Math.max(0, k - 3), k + 4).some((y) => y[0] !== '='));
  let gap = false;
  d.forEach((x, k) => {
    if (!near[k]) {
      if (!gap) box.append(h('div', { class: 'hp-diff-gap', text: '...' }));
      gap = true;
      return;
    }
    gap = false;
    box.append(h('div', { class: 'hp-diff-line' + (x[0] === '+' ? ' is-add' : x[0] === '-' ? ' is-del' : ''), text: (x[0] === '=' ? '  ' : x[0] + ' ') + x[1] }));
  });
  return box;
}

async function hpEditProjectFile(a) {
  const pr = await hpProj(a.project);
  if (pr.say) return pr;
  const p = pr.full;
  if (p.kind === 'snap' || p.snap) return { ok: false, say: tr('Снимок проекта менять нельзя.') };
  const f = hpProjFile(p, a.file);
  if (!f) return { ok: false, say: tr('Непонятно, какой файл поправить.') };
  const instruction = String(a.instruction || '').trim();
  if (!instruction) return { ok: false, say: tr('Непонятно, что поменять.') };
  const old = f.body || '';
  if (old.length > 8000) return { ok: false, say: tr('{0} слишком большой для правки здесь. Скажите "спроси Ассистента", он справится с большими файлами.', f.path) };
  const en = LANG === 'en';
  const sys = en
    ? 'You edit code and text files. You get a file and an instruction. Output the complete new text of the file with the change made. Change only what the instruction asks, keep everything else exactly, including formatting. No explanations, no ``` around it.'
    : 'Ты правишь файлы с кодом и текстом. Тебе дают файл и указание. Выведи полный новый текст файла с внесённой правкой. Меняй только то, что просят, остальное оставь в точности, включая отступы. Без пояснений и без ``` вокруг.';
  const r = await call(studio.helper.complete([
    { role: 'system', content: sys },
    { role: 'user', content: (en ? 'Instruction: ' : 'Указание: ') + instruction.slice(0, 1000) + '\n\n' + (en ? 'File ' : 'Файл ') + f.path + ':\n' + old },
  ], [], 3000));
  let out = String(r.content || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const fence = out.match(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/);
  if (fence) out = fence[1];
  out = out.replace(/^\n+/, '');
  if (!out.trim()) return { ok: false, say: tr('Модель не прислала новый текст. Попробуйте сказать по-другому.') };
  if (old.endsWith('\n') && !out.endsWith('\n')) out += '\n';
  if (out === old) return { ok: true, say: tr('В {0} ничего не поменялось.', f.path) };
  const d = hpDiff(old, out);
  const plus = d.filter((x) => x[0] === '+').length;
  const minus = d.filter((x) => x[0] === '-').length;
  const go = await hpConfirm({
    title: tr('Изменить {0}?', f.path),
    body: h('div', { class: 'col gap-s' },
      h('p', { class: 'muted small', text: tr('Проект {0}. Строк добавлено: {1}, убрано: {2}. Правку сделала модель 4B, проверьте.', p.title, plus, minus) }),
      hpDiffView(d)),
    ok: tr('Сохранить'),
    wide: true,
  }, tr('Сохранить правку в {0}? Изменения на экране.', f.path));
  if (!go) return { ok: false, say: tr('Правку не сохраняю.') };
  await pjOverwrite(p.id, f, out);
  pjSyncListEntry(p);
  HP.projUndo.push({ projectId: p.id, fileId: f.id, path: f.path, body: old });
  if (HP.projUndo.length > 20) HP.projUndo.shift();
  HP.lastChange = 'proj';
  hpProjToast(tr('Изменён {0}', f.path));
  return { ok: true, say: tr('Готово, {0} изменён.', f.path) };
}

async function hpProjUndo() {
  const u = HP.projUndo.pop();
  if (!u) return { ok: false, say: hpErr('helper_nothing_undo') };
  if (!HP.projUndo.length) HP.lastChange = '';
  const p = await pjFull(u.projectId, true);
  const f = p.fileList.find((x) => x.id === u.fileId);
  if (!f) return { ok: false, say: tr('Файла {0} в проекте уже нет.', u.path) };
  await pjOverwrite(p.id, f, u.body);
  if (hpProjCur() && hpProjCur().id === p.id) await selectProject(p.id, f.id);
  return { ok: true, say: tr('Отменено: {0} снова в прежнем виде.', u.path) };
}

function hpProjToast(text) {
  const el = h('div', { class: 'toast' },
    h('span', { text: text + ' ' }),
    h('button', { class: 'b-link', type: 'button', text: tr('Отменить'), onclick: async () => {
      el.remove();
      try {
        toast((await hpProjUndo()).say);
      } catch (err) {
        toast(hpErrOf(err));
      }
    } }));
  $('toasts').append(el);
  setTimeout(() => el.classList.add('out'), 8000);
  setTimeout(() => el.remove(), 8500);
}

// Найденные файлы: кнопки "открыть".
function hpFilesToast(list) {
  const el = h('div', { class: 'toast hp-files' });
  for (const x of list) el.append(h('button', { class: 'b-link', type: 'button', text: x.rel + (x.dir ? '/' : ''), onclick: () => studio.hfiles.open(x.rel) }));
  $('toasts').append(el);
  setTimeout(() => el.classList.add('out'), 10000);
  setTimeout(() => el.remove(), 10500);
}

// Сделанное в доверенной папке: кнопка "Отменить".
function hpUndoToast(text) {
  const el = h('div', { class: 'toast' },
    h('span', { text: text + ' ' }),
    h('button', { class: 'b-link', type: 'button', text: tr('Отменить'), onclick: async () => {
      el.remove();
      try {
        await hpF(studio.hfiles.undo());
        toast(tr('Отменено.'));
      } catch (err) {
        toast(hpErrOf(err));
      }
    } }));
  $('toasts').append(el);
  setTimeout(() => el.classList.add('out'), 8000);
  setTimeout(() => el.remove(), 8500);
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
  heard: '', // последнее услышанное, для настроек
  fails: 0, // неудачные запуски подряд; с трёх перестаём пробовать до переключения галочки
  confirm: false, // открыто окно подтверждения от помощника: ждём "да" или "нет"
};
const WK_RATE = 16000;

function wkWanted() {
  const s = HP.s;
  return !!(S.me && s && s.helperWake && WK.list && WK.list.installed && HP.list && HP.list.current && (!(WK.hidden || document.hidden) || s.helperWakeBg) && WK.fails < 3);
}

function wkBusy() {
  // Ждём ответа "да" или "нет" в окне подтверждения: слушаем, пока не говорит сам помощник.
  if (WK.confirm) return (typeof SAY !== 'undefined' && !!SAY.current) || (typeof TTS !== 'undefined' && !!TTS.playing) || (!!window.speechSynthesis && speechSynthesis.speaking);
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
  const out = wkDown(d, ratio);
  for (let i = 0; i < out.length; i += WK_RATE) studio.listen.audio(out.subarray(i, i + WK_RATE).slice());
}

// Звук в 16 кГц. Среднее по окну: заодно срезает высокие частоты, которые иначе дали бы искажения.
function wkDown(d, ratio) {
  if (ratio <= 1.001) return new Float32Array(d);
  const n = Math.floor(d.length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(d.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = a; j < b; j++) sum += d[j];
    out[i] = sum / Math.max(1, b - a);
  }
  return out;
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
  if (WK.confirm && !$('modal').hidden) {
    hpVoiceAnswer(d.text);
    return;
  }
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
    toast(tr('Распознавание имени не запустилось. Удалите его в настройках нейросетей и скачайте заново.'));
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
  if (!(await modal({ title: tr('Удалить распознавание имени?'), body: tr('Помощник перестанет отзываться на имя. Без связи с сервером речь будет распознавать только whisper, если он скачан. Скачать можно снова.'), ok: tr('Удалить'), danger: true }))) return;
  wkStop();
  try {
    WK.list = await call(studio.listen.remove());
  } catch (err) {
    toast(hpErr(err.code));
  }
  hpSettings();
}

async function hpPickRoot() {
  try {
    const p = await call(studio.helper.pickRoot());
    HP.s = { ...HP.s, helperRoot: p };
  } catch (err) {
    toast(hpErr(err.code));
  }
  hpSettings();
}

// Окно с установленными программами: галочки, поиск, "выбрать все".
async function hpPickApps() {
  let list;
  try {
    toast(tr('Ищу установленные программы...'));
    list = await call(studio.helper.scanApps());
  } catch (err) {
    toast(hpErr(err.code));
    return;
  }
  if (!list.length) {
    toast(tr('Не получилось получить список программ из меню Пуск. Добавьте нужные файлом.'));
    return;
  }
  const boxes = [];
  const rows = h('div', { class: 'col hp-pick' });
  for (const a of list) {
    const cb = h('input', { type: 'checkbox' });
    cb.checked = a.picked;
    const row = h('label', { class: 'row gap-s hp-pick-row' }, cb, h('span', { text: a.name }));
    boxes.push({ a, cb, row });
    rows.append(row);
  }
  const search = h('input', { type: 'search', placeholder: tr('Поиск') });
  search.addEventListener('input', () => {
    const q = hpNorm(search.value);
    for (const b of boxes) b.row.hidden = !!q && !hpNorm(b.a.name).includes(q);
  });
  const setAll = (v) => {
    for (const b of boxes) if (!b.row.hidden) b.cb.checked = v;
  };
  const body = h('div', { class: 'col gap-s' },
    h('div', { class: 'row gap-s' }, search,
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Выбрать все'), onclick: () => setAll(true) }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Снять все'), onclick: () => setAll(false) })),
    rows);
  if (!(await modal({ title: tr('Какие программы может запускать помощник'), body, ok: tr('Сохранить'), wide: true }))) return;
  try {
    HP.apps = await call(studio.helper.setApps(boxes.filter((b) => b.cb.checked).map((b) => b.a.id)));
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
  box.append(h('p', { class: 'muted small', text: tr('Помощник слушает микрофон, пока студия открыта, и откликается на своё имя: "Помощник, открой рабочую зону". Звук разбирается на этом компьютере и никуда не уходит. На сервер попадает только просьба после паузы, и то если связь есть и не включено распознавание на компьютере.') }));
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
    h('p', { class: 'muted small', text: tr('Пока это включено, на вопросы помощника ("Отправить?", "Удалить?") можно отвечать голосом: "да" или "нет".') }),
    h('p', { class: 'muted small' }, tr('Последнее услышанное: '), h('span', { id: 'wk-heard', text: WK.heard || tr('пока ничего') })),
    h('p', { class: 'muted small', text: tr('Распознаёт отдельный процесс с низким приоритетом: в тишине почти не нагружает процессор, памяти занимает около 200 МБ. Пока окно свёрнуто или закрыто игрой, он выгружается, если не включено слушать и в этом случае.') }),
    h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить распознавание имени'), onclick: wkRemove })));
  return box;
}

// ---------- Настройки, Нейросети: голосовой помощник ----------

async function hpLoad() {
  try {
    [HP.list, HP.apps, HP.s, WK.list, WH.list] = await Promise.all([call(studio.helper.list()), call(studio.helper.apps()), call(studio.settings.get()), call(studio.listen.list()), call(studio.whisper.list()).catch(() => null)]);
    HP.memory = await call(studio.helper.memory()).catch(() => []);
    IM.list = await call(studio.images.list()).catch(() => null);
  } catch {
    return;
  }
  const b = $('rail-helper');
  if (b) b.hidden = !HP.list.current;
  const pb = $('rail-pictures');
  if (pb) pb.hidden = !(IM.list && IM.list.installed);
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
  box.append(h('p', { class: 'muted small', text: tr('Говорите, что сделать: открыть чат, написать сообщение, запустить игру, создать папку, найти в интернете. Модель работает на этом компьютере и скачивается по желанию. Речь в текст переводит сервер студии, как кнопка микрофона в чате, а без связи этот компьютер (ниже).') }));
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
    perm('apps', tr('Запускать программы и игры из списка ниже')),
    perm('folders', tr('Создавать папки на Рабочем столе, в Документах и Загрузках')),
    perm('web', tr('Искать в интернете и открывать сайты во встроенном браузере')),
    h('p', { class: 'muted small', text: tr('Файлы помощник не создаёт, не правит, не переименовывает и не удаляет: ни в доверенной папке, ни где-то ещё.') })));
  box.append(hpMemorySettings(s));
  box.append(imSettings(s));

  // Программы: добавленные файлом можно переименовать, отмеченные в меню Пуск выбираются окном с галочками.
  const apps = h('div', { class: 'col gap-s' });
  const own = HP.apps.filter((a) => !a.all);
  for (const a of own.filter((x) => !x.start)) {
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
  const picked = own.filter((x) => x.start).length;
  box.append(h('div', { class: 'field' }, h('span', { text: tr('Программы и игры') }),
    checkOf(tr('Все установленные программы, и новые тоже'), s.helperAppsAll, (v) => hpSave({ helperAppsAll: v }).then(hpLoad)),
    s.helperAppsAll ? null : h('p', { class: 'small', text: picked ? tr('Отмечено из установленных: {0}.', picked) : tr('Из установленных пока ничего не отмечено.') }),
    apps,
    h('div', { class: 'row gap-s' },
      s.helperAppsAll ? null : h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Выбрать из установленных'), onclick: hpPickApps }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Добавить файл программы'), onclick: async () => {
        try {
          HP.apps = await call(studio.helper.addApp());
        } catch (err) {
          toast(hpErr(err.code));
        }
        hpSettings();
      } })),
    checkOf(tr('Спрашивать перед каждым запуском'), s.helperAppsAsk, (v) => hpSave({ helperAppsAsk: v })),
    h('p', { class: 'muted small', text: tr('Установленные программы берутся из меню Пуск: обычные программы, приложения Microsoft Store и игры Steam, у которых есть ярлык. Если чего-то нет, добавьте .exe или ярлык файлом. Имя добавленной файлом программы можно поменять: так помощник поймёт, что запускать.') })));

  // Доверенная папка
  const writer = hpWriter();
  const has4b = L.models.some((m) => m.writer && m.installed);
  const rootBox = h('div', { class: 'field' }, h('span', { text: tr('Доверенная папка') }));
  if (s.helperRoot) {
    rootBox.append(h('div', { class: 'row gap-s hp-app' },
      h('span', { class: 'grow small hp-root', text: s.helperRoot, title: s.helperRoot }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Открыть'), onclick: () => studio.hfiles.open('') }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Сменить'), onclick: hpPickRoot }),
      h('button', { class: 'btn btn-s btn-danger-ghost', type: 'button', text: tr('Убрать'), onclick: async () => {
        HP.s = { ...HP.s, helperRoot: await call(studio.helper.clearRoot()) };
        hpSettings();
      } })));
  } else {
    rootBox.append(h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Выбрать папку'), onclick: hpPickRoot })));
  }
  rootBox.append(
    h('p', { class: 'muted small', text: tr('Папка с вашими файлами. С моделью 2B помощник находит и открывает в ней файлы. С 4B ещё читает и пересказывает текстовые файлы. Создавать, править, переименовывать и удалять файлы помощник не умеет. Эту же папку читает Аналитик (карточка ниже).') }),
    h('p', { class: 'muted small', text: writer ? tr('Сейчас выбрана 4B: найти, открыть и прочитать.') : has4b ? tr('Сейчас выбрана 2B: только найти и открыть. Чтобы помощник читал файлы, выберите 4B выше.') : tr('Сейчас только найти и открыть. Чтобы помощник читал файлы, скачайте 4B выше.') }),
    h('p', { class: 'muted small', text: tr('Лучше завести для него отдельную папку, а не отдавать Документы целиком. Диск целиком, папку пользователя и системные папки выбрать нельзя. Содержимое файлов никуда не отправляется, его читает только модель на этом компьютере.') }));
  box.append(rootBox);

  // Клавиша и голос
  box.append(h('div', { class: 'field' }, h('span', { text: tr('Как позвать') }),
    h('p', { class: 'small', text: tr('{0} или кнопка "Помощник" слева. Скажите фразу и замолчите: конец фразы помощник поймёт сам.', HP_KEY_TEXT) }),
    checkOf(tr('{0} работает, даже когда окно студии свёрнуто (например, в игре)', HP_KEY_TEXT), s.helperGlobal, (v) => hpSave({ helperGlobal: v })),
    checkOf(tr('Читать ответы помощника вслух'), s.helperSpeak, (v) => hpSave({ helperSpeak: v }))));
  box.append(wkSettings(s));
  box.append(whSettings(s));
}

// ---------- картинки (4B) ----------

// quiet: рисуют из раздела "Картинки", окошко помощника не открываем.
async function imStart(prompt, shape, opts = {}) {
  IM.job = { prompt, state: 'loading', step: 0, total: 0, started: Date.now(), quiet: !!opts.quiet };
  if (!opts.quiet) IM.last = null;
  imDraw();
  try {
    const r = await call(studio.images.draw(prompt, shape));
    IM.job = null;
    if (!opts.quiet) {
      const url = await call(studio.images.preview(r.id));
      IM.last = { ...r, url };
      hpShow();
      imDraw();
      hpSay(tr('Картинка готова. Она здесь и в разделе "Картинки" слева.'));
    } else imDraw();
    if (typeof pcDone === 'function') pcDone(r, null);
  } catch (err) {
    IM.job = null;
    imDraw();
    if (typeof pcDone === 'function') pcDone(null, err);
    if (err.code !== 'cancelled' && !opts.quiet) hpSay(hpErrOf(err));
  }
}

// Под ответом помощника: ход рисования или готовая картинка с кнопками.
function imDraw() {
  if (typeof pcJob === 'function') pcJob();
  const box = HP.pop && HP.pop.media;
  if (!box) return;
  box.innerHTML = '';
  const j = IM.job && !IM.job.quiet ? IM.job : null;
  if (j) {
    const sec = Math.round((Date.now() - j.started) / 1000);
    const text = j.state === 'steps' && j.total ? tr('Рисую: шаг {0} из {1}', j.step, j.total) : j.state === 'decode' ? tr('Почти готово...') : tr('Загружаю модель для картинок...');
    const pct = j.state === 'steps' && j.total ? Math.round((j.step / j.total) * 100) : 0;
    box.append(h('div', { class: 'col gap-s' },
      h('div', { class: 'muted small', text: text + ' (' + tr('{0} с', sec) + ')' }),
      h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })),
      h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s', type: 'button', text: tr('Остановить'), onclick: () => studio.images.stop() }))));
    return;
  }
  const l = IM.last;
  if (!l) {
    // Прошлые картинки: в разделе "Картинки".
    if (IM.list && IM.list.installed) {
      box.append(h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s', type: 'button', text: tr('Все картинки'), onclick: () => {
        hpClose();
        setView('pictures');
      } })));
    }
    return;
  }
  const img = h('img', { class: 'hp-img', src: l.url, alt: l.prompt, title: l.prompt });
  img.addEventListener('click', () => studio.images.open(l.id));
  box.append(img, h('div', { class: 'row gap-s' },
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Открыть'), onclick: () => call(studio.images.open(l.id)).catch((err) => toast(hpErrOf(err))) }),
    h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Сохранить как'), onclick: async () => {
      try {
        await call(studio.images.saveAs(l.id, l.prompt.split(/\s+/).slice(0, 6).join(' ')));
      } catch (err) {
        toast(hpErrOf(err));
      }
    } }),
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Все картинки'), onclick: () => {
      hpClose();
      setView('pictures');
    } }),
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Убрать'), onclick: () => {
      IM.last = null;
      imDraw();
    } })),
    h('div', { class: 'muted small', text: tr('{0}x{1}, нарисовано за {2} с', l.width, l.height, l.seconds) }));
}

studio.images.onState((d) => {
  if (!IM.job || !d) return;
  IM.job.state = d.state;
  if (d.state === 'steps') {
    IM.job.step = d.step;
    IM.job.total = d.total;
  }
  imDraw();
});
setInterval(() => IM.job && imDraw(), 1000);

function imSettings(s) {
  const L = IM.list;
  const box = h('div', { class: 'field' }, h('span', { text: tr('Картинки') }));
  if (!L || !L.supported) return box;
  box.append(h('p', { class: 'muted small', text: tr('Модель 4B может рисовать картинки: скажите "нарисуй кота-космонавта в стиле комикса", помощник сам напишет подробное описание, а отдельная модель нарисует. Скачивается отдельно, около {0}. Нужно от 16 ГБ оперативной памяти. С видеокартой от 4 ГБ картинка рисуется примерно за 10-60 секунд, на процессоре несколько минут. Картинки остаются в студии (последние 40), сохраняете их вы сами кнопкой "Сохранить как".', hpGb(L.total)) }));
  const pr = HP.progress.get('images');
  const row = h('div', { class: 'row gap-s tts-actions' });
  if (pr || L.busy) {
    let text = tr('подготовка...');
    if (pr && pr.phase === 'engine') text = tr('движок: {0} из {1}', hpMb(pr.got || 0), hpMb(pr.size || 0));
    else if (pr && pr.phase === 'check') text = tr('проверяю скачанное...');
    else if (pr && pr.phase === 'unpack') text = tr('распаковка...');
    else if (pr && pr.all) text = tr('{0} из {1}', hpGb(pr.done || 0), hpGb(pr.all));
    else if (pr && pr.size) text = tr('{0} из {1}', hpGb(pr.got || 0), hpGb(pr.size));
    const pct = pr && pr.phase === 'download' ? Math.min(100, Math.round(pr.all ? ((pr.done || 0) / pr.all) * 100 : pr.size ? ((pr.got || 0) / pr.size) * 100 : 0)) : 0;
    row.append(h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'muted small', text }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Пауза'), title: tr('Скачанное сохранится, потом можно продолжить'), onclick: () => studio.images.cancel() }));
  } else if (!L.installed) {
    row.append(h('button', { class: 'btn btn-s btn-accent', type: 'button', text: L.size < L.total ? tr('Докачать модель для картинок (ещё {0})', hpGb(L.size)) : tr('Скачать модель для картинок ({0})', hpGb(L.size)), onclick: imInstall }));
  } else {
    row.append(h('span', { class: 'tag', text: tr('скачана') }), h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить'), onclick: imRemove }));
  }
  box.append(row);
  if (L.installed) {
    box.append(checkOf(tr('Рисовать на видеокарте (на процессоре картинка меньше и рисуется в разы дольше)'), s.imagesGpu !== false, (v) => hpSave({ imagesGpu: v })));
    if (!HP.list.models.some((m) => m.writer && m.installed)) box.append(h('p', { class: 'small', text: tr('Рисует только модель 4B: скачайте и выберите её выше.') }));
  }
  return box;
}

async function imInstall() {
  const L = IM.list;
  if (L.ramGb && L.ramGb < 14.5) {
    const go = await modal({ title: tr('Памяти может не хватить'), body: tr('На этом компьютере {0} ГБ оперативной памяти, а для картинок нужно от 16 ГБ. Скачать всё равно?', String(L.ramGb).replace('.', ',')), ok: tr('Скачать') });
    if (!go) return;
  }
  HP.progress.set('images', { phase: 'download', got: 0, size: L.size });
  hpSettings();
  try {
    IM.list = await call(studio.images.install());
    toast(tr('Модель для картинок скачана. Скажите помощнику 4B: "нарисуй..."'));
  } catch (err) {
    if (err.code !== 'cancelled') toast(hpErr(err.code));
    else toast(tr('Скачивание на паузе. Нажмите "Докачать", когда будет удобно.'));
  } finally {
    HP.progress.delete('images');
  }
  hpLoad();
}

async function imRemove() {
  if (!(await modal({ title: tr('Удалить модель для картинок?'), body: tr('Удалится около {0}. Уже нарисованные картинки останутся в студии. Скачать модель можно снова.', hpGb(IM.list.total)), ok: tr('Удалить'), danger: true }))) return;
  try {
    IM.list = await call(studio.images.remove());
  } catch (err) {
    toast(hpErr(err.code));
  }
  hpLoad();
}

// ---------- Настройки, Нейросети: память ----------

function hpMemorySettings(s) {
  const box = h('div', { class: 'field' }, h('span', { text: tr('Память') }),
    checkOf(tr('Помощник запоминает заметки обо мне'), s.helperMemory, (v) => hpSave({ helperMemory: v })),
    h('p', { class: 'muted small', text: tr('Когда вы говорите о себе что-то надолго ("меня зовут Саша", "по вечерам я играю") или просите "запомни, что...", помощник записывает короткую заметку и учитывает её потом. Заметки хранятся только на этом компьютере, до 30 штук. "Забудь, что..." удаляет заметку.') }));
  const list = HP.memory || [];
  if (list.length) {
    const rows = h('div', { class: 'col gap-s hp-mem' });
    for (const n of list.slice().reverse()) {
      rows.append(h('div', { class: 'row gap-s hp-mem-row' }, h('span', { class: 'grow small', text: n.text }),
        h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить'), onclick: async () => {
          try {
            HP.memory = await call(studio.helper.memoryRemove(n.id));
          } catch (err) {
            toast(errText(err.code));
          }
          hpSettings();
        } })));
    }
    box.append(rows, h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s', type: 'button', text: tr('Очистить память'), onclick: async () => {
      if (!(await modal({ title: tr('Очистить память помощника?'), body: tr('Удалятся все заметки ({0}).', list.length), ok: tr('Очистить'), danger: true }))) return;
      try {
        HP.memory = await call(studio.helper.memoryClear());
      } catch (err) {
        toast(errText(err.code));
      }
      hpSettings();
    } })));
  } else if (s.helperMemory) {
    box.append(h('p', { class: 'muted small', text: tr('Пока заметок нет.') }));
  }
  return box;
}

// ---------- Настройки, Нейросети: распознавание речи на компьютере ----------

function whSettings(s) {
  const L = WH.list;
  const box = h('div', { class: 'field' }, h('span', { text: tr('Распознавание речи без сервера') }));
  if (!L || !L.supported) return box;
  box.append(h('p', { class: 'muted small', text: tr('Обычно речь в текст переводит сервер студии. Без связи помощник распознаёт сам: моделью имени (если она скачана выше) или whisper. Whisper точнее и понимает длинные фразы, но тяжелее: на ноутбуке 2-4 секунды на фразу, памяти около 500 МБ, только пока распознаёт.') }));
  const pr = HP.progress.get('whisper');
  const row = h('div', { class: 'row gap-s tts-actions' });
  if (pr || L.busy) {
    let text = tr('подготовка...');
    if (pr && pr.phase === 'engine') text = tr('движок: {0} из {1}', hpMb(pr.got || 0), hpMb(pr.size || 0));
    else if (pr && pr.phase === 'check') text = tr('проверяю скачанное...');
    else if (pr && pr.phase === 'unpack') text = tr('распаковка...');
    else if (pr && pr.size) text = tr('{0} из {1}', hpMb(pr.got || 0), hpMb(pr.size));
    const pct = pr && pr.size && pr.phase === 'download' ? Math.min(100, Math.round(((pr.got || 0) / pr.size) * 100)) : 0;
    row.append(h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'muted small', text }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Отмена'), onclick: () => studio.whisper.cancel() }));
  } else if (!L.installed) {
    row.append(h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Скачать whisper ({0})', hpMb(L.size)), onclick: whInstall }));
  } else {
    row.append(h('span', { class: 'tag', text: tr('whisper скачан') }), h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить whisper'), onclick: whRemove }));
  }
  box.append(row);
  if (hpSttReady()) {
    box.append(
      checkOf(tr('Распознавать просьбы на этом компьютере, а не на сервере'), s.helperSttLocal, (v) => hpSave({ helperSttLocal: v })),
      h('p', { class: 'muted small', text: tr('Без галочки компьютер распознаёт сам, только когда нет связи с сервером.') }));
  }
  return box;
}

async function whInstall() {
  HP.progress.set('whisper', { phase: 'download', got: 0, size: WH.list.size });
  hpSettings();
  try {
    WH.list = await call(studio.whisper.install());
    toast(tr('Whisper скачан: помощник поймёт речь и без сервера.'));
  } catch (err) {
    if (err.code !== 'cancelled') toast(hpErr(err.code));
  } finally {
    HP.progress.delete('whisper');
  }
  hpLoad();
}

async function whRemove() {
  if (!(await modal({ title: tr('Удалить whisper?'), body: tr('Без связи с сервером помощник будет распознавать речь моделью имени, если она скачана. Скачать whisper можно снова.'), ok: tr('Удалить'), danger: true }))) return;
  try {
    WH.list = await call(studio.whisper.remove());
  } catch (err) {
    toast(hpErr(err.code));
  }
  hpLoad();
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
