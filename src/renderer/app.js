'use strict';
// Интерфейс Twenty Words Studio. Работает в песочнице, с сервером общается
// только через window.studio (см. preload.js).

// window.studio создаёт preload.js, здесь он доступен как глобальная переменная studio.
const $ = (id) => document.getElementById(id);

// ---------- помощники ----------

// append(x, null) печатает слово "null". Пустые части (null, undefined, false) пропускаем
// во всём интерфейсе: так удобнее писать условия прямо в списке.
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const k of ['append', 'prepend']) {
    const orig = proto[k];
    proto[k] = function (...items) {
      return orig.apply(this, items.filter((x) => x !== null && x !== undefined && x !== false));
    };
  }
}

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v; // через CSSOM: атрибут style запрещён политикой CSP
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const ERRORS = {
  bad_credentials: tr('Неверный логин или пароль.'),
  too_many_attempts: tr('Слишком много попыток. Подождите 15 минут.'),
  bad_code: tr('Код не подходит: опечатка, уже использован или истёк.'),
  login_taken: tr('Такой логин уже занят.'),
  bad_login: tr('Логин: латиница, цифры, точка, дефис или _, от 3 до 24 символов.'),
  bad_name: tr('Имя должно быть от 2 до 32 символов.'),
  weak_password: tr('Пароль должен быть от 10 до 128 символов.'),
  blocked: tr('Аккаунт заблокирован. Обратитесь к админу.'),
  network: tr('Сервер не отвечает. Проверьте адрес сервера и интернет.'),
  stalled: tr('Связь пропала посреди ответа.'),
  no_answer: tr('Ответ не пришёл. Попробуйте ещё раз.'),
  voice_unavailable: tr('Голосовой ввод на сервере выключен.'),
  voice_timeout: tr('Сервер слишком долго распознавал запись. Попробуйте покороче.'),
  voice_failed: tr('Не удалось распознать запись.'),
  bad_audio: tr('Запись не подошла. Попробуйте ещё раз.'),
  timeout: tr('Сервер не ответил вовремя.'),
  bad_server_url: tr('Адрес сервера должен начинаться с https://. http можно только для 127.0.0.1.'),
  admin_only: tr('Нет прав.'),
  forbidden: tr('Нет прав.'),
  not_on_self: tr('Это действие нельзя применить к себе.'),
  last_admin: tr('Нельзя убрать последнего админа.'),
  unauthorized: tr('Нужно войти заново.'),
  not_found: tr('Не найдено. Возможно, уже удалено.'),
  bad_avatar: tr('Не удалось сохранить аватар.'),
  quota_exceeded: tr('Лимит ассистента на сегодня исчерпан. Он обновится в полночь, а после 18:00 можно взять из общего остатка, если он есть.'),
  pool_exceeded: tr('Общая квота команды на сегодня закончилась. Она обновится в полночь.'),
  disabled: tr('Ассистент для вас выключен. Обратитесь к админу.'),
  no_model: tr('Админ ещё не назначил модель ассистента.'),
  no_provider: tr('На сервере не подключён провайдер ассистента.'),
  provider_auth: tr('Ключ API на сервере не подходит. Сообщите админу.'),
  provider_model_unavailable: tr('Эта модель недоступна в тарифе провайдера. Выберите другую модель в шапке чата.'),
  provider_rate_limited: tr('Провайдер просит подождать. Попробуйте через минуту.'),
  provider_unreachable: tr('Сервер не может связаться с провайдером ассистента.'),
  provider_bad_request: tr('Провайдер не принял запрос. Возможно, модель недоступна.'),
  provider_error: tr('Провайдер ответил ошибкой.'),
  busy: tr('Подождите, предыдущий ответ ещё пишется.'),
  cancelled: tr('Ответ остановлен.'),
  bad_limit: tr('Лимит должен быть числом от 1 000 до 50 000 000.'),
  bad_model: tr('Эта модель недоступна.'),
  model_disabled: tr('Эта модель для вас закрыта. Выберите другую в шапке чата.'),
  bad_pool: tr('Такого котла нет на сервере.'),
  no_images: tr('В общих комнатах только текст. Картинки можно в подчатах, личных сообщениях и обсуждениях.'),
  bad_image: tr('Картинка не подошла. Нужен png, jpg, webp или gif.'),
  too_many: tr('Слишком много за сутки. Попробуйте завтра или удалите лишнее.'),
  ticket_closed: tr('По тикету уже есть решение, менять его может только основатель.'),
  month_closed: tr('Этот месяц в учёте уже закрыт.'),
  bad_input: tr('Проверьте, что всё заполнено правильно.'),
  too_many_reactions: tr('На этом сообщении уже слишком много разных реакций.'),
  queue_full: tr('Без связи накопилось слишком много неотправленного. Подождите, пока оно уйдёт.'),
  too_long: tr('Запись слишком длинная.'),
  muted: tr('Модератор запретил вам писать в чат.'),
  already_reported: tr('Вы уже жаловались на это сообщение.'),
  already_resolved: tr('По этой жалобе уже приняли решение.'),
  founder_only: tr('Это может сделать только основатель.'),
  founder_protected: tr('С основателем так нельзя.'),
};
const errText = (code) =>
  code === 'muted' && typeof mutedText === 'function' ? mutedText() : ERRORS[code] || (code ? tr('Ошибка: ') + code : tr('Не получилось. Попробуйте ещё раз.'));

async function call(promise) {
  const res = await promise;
  if (!res.ok) {
    const e = new Error(res.error);
    e.code = res.error;
    if (Number.isInteger(res.item)) e.item = res.item;
    throw e;
  }
  return res.data;
}

function toast(text, kind = '') {
  const el = h('div', { class: 'toast ' + kind, text });
  $('toasts').append(el);
  setTimeout(() => el.classList.add('out'), 3800);
  setTimeout(() => el.remove(), 4300);
}

function modal({ title, body, ok = tr('Да'), danger = false, wide = false, single = false }) {
  return new Promise((resolve) => {
    $('modal-title').textContent = title;
    $('modal-cancel').hidden = single; // single: одна кнопка, просто закрыть
    $('modal').querySelector('.modal-card').classList.toggle('is-wide', wide);
    const box = $('modal-body');
    box.innerHTML = '';
    if (typeof body === 'string') box.append(h('p', { text: body }));
    else if (body) box.append(body);
    const okBtn = $('modal-ok');
    okBtn.textContent = ok;
    okBtn.className = 'btn ' + (danger ? 'btn-danger' : 'btn-accent');
    $('modal').hidden = false;
    okBtn.focus();
    const done = (v) => {
      $('modal').hidden = true;
      okBtn.onclick = $('modal-cancel').onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.fullscreenElement) done(false); // Esc в полноэкранном видео только выходит из полного экрана
    };
    document.addEventListener('keydown', onKey);
    okBtn.onclick = () => done(true);
    $('modal-cancel').onclick = () => done(false);
  });
}

const ICONS = {
  home: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.6"/><circle cx="5" cy="6" r="1.6"/><circle cx="19" cy="6" r="1.6"/><circle cx="5" cy="18" r="1.6"/><circle cx="19" cy="18" r="1.6"/><path d="M6.3 7l3.7 3.4M17.7 7L14 10.4M6.3 17l3.7-3.4M17.7 17L14 13.6"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  tools: '<svg viewBox="0 0 24 24"><path d="M4 20l7-7M14 4l6 6-4 4-6-6zM3 21l2-2"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/></svg>',
  video: '<svg viewBox="0 0 24 24"><path d="M3 6h13v12H3zM16 10l5-3v10l-5-3"/></svg>',
  audio: '<svg viewBox="0 0 24 24"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/></svg>',
  image: '<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6"/></svg>',
  forge: '<svg viewBox="0 0 24 24"><path d="M4 9h11l4 3H8v5H4zM8 17l-2 3M12 17l2 3"/></svg>',
  chart: '<svg viewBox="0 0 24 24"><path d="M4 20h16M7 17v-5M12 17V7M17 17v-8"/></svg>',
  files: '<svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>',
  box: '<svg viewBox="0 0 24 24"><path d="M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10"/></svg>',
  bug: '<svg viewBox="0 0 24 24"><path d="M8 8a4 4 0 0 1 8 0M7 9h10v5a5 5 0 0 1-10 0zM12 9v10M3 12h4M17 12h4M4 7l3 2M20 7l-3 2M4 18l3-2M20 18l-3-2"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.9 1.9M16.6 16.6l1.9 1.9M5.5 18.5l1.9-1.9M16.6 7.4l1.9-1.9"/><circle cx="12" cy="12" r="6.4"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.2-4 4.3-6 8-6s6.8 2 8 6"/></svg>',
  chip: '<svg viewBox="0 0 24 24"><path d="M7 7h10v10H7zM10 10h4v4h-4zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>',
};
function icons(root = document) {
  for (const el of root.querySelectorAll('[data-ico]')) el.innerHTML = ICONS[el.dataset.ico] || '';
}

const COLORS = ['#e9a23b', '#e5534b', '#3fb68b', '#4fa3ff', '#a371f7', '#ff7eb6', '#2ec4b6', '#c9d1d9'];
// Готовые аватарки: список приходит из assets/avatars/avatars.json при запуске.
let PRESETS = ['robot', 'cat', 'fox', 'owl', 'ghost', 'astronaut', 'wizard', 'knight', 'dragon', 'alien', 'panda', 'frog', 'octopus', 'bunny', 'pumpkin', 'snowman'];
let AV_LIST = PRESETS.map((id) => ({ id, group: 'base' }));
let AV_GROUPS = [{ id: 'base', name: tr('Основные') }];
studio.app.avatars().then((r) => {
  if (!r.ok || !r.data || !r.data.list.length) return;
  AV_LIST = r.data.list;
  PRESETS = AV_LIST.map((a) => a.id);
  const known = new Set(r.data.groups.map((g) => g.id));
  AV_GROUPS = r.data.groups.concat([...new Set(AV_LIST.map((a) => a.group))].filter((g) => !known.has(g)).map((g) => ({ id: g, name: g })));
}, () => {});

function avatar(user, size = 32) {
  const a = (user && user.avatar) || {};
  const color = /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#3a3d46';
  const el = h('span', { class: 'avatar', style: `--size:${size}px;--c:${color}` });
  if (a.type === 'preset' && PRESETS.includes(a.id)) {
    el.append(h('img', { src: `../assets/avatars/${a.id}.webp`, alt: '' }));
  } else {
    el.textContent = ((user && user.name) || '?').trim().charAt(0).toUpperCase();
  }
  return el;
}

const pad = (n) => String(n).padStart(2, '0');
const timeOf = (ts) => {
  const d = new Date(ts);
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
};
function dayLabel(ts) {
  const d = new Date(ts);
  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return tr('Сегодня');
  if (d.toDateString() === y.toDateString()) return tr('Вчера');
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}
function seenLabel(u) {
  if (u.online) return tr('в сети');
  if (!u.lastSeen) return tr('ещё не заходил');
  const d = new Date(u.lastSeen);
  return tr('был ') + (new Date().toDateString() === d.toDateString() ? tr('сегодня в ') + timeOf(u.lastSeen) : d.toLocaleDateString('ru-RU') + ' ' + timeOf(u.lastSeen));
}

const URL_RE = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;
function linkify(text) {
  const out = [];
  let last = 0;
  // Свои эмодзи и @упоминания (chatplus.js) рисуются только вне ссылок.
  const rich = (t) => (typeof richBits === 'function' ? richBits(t) : [t]);
  for (const m of text.matchAll(URL_RE)) {
    if (m.index > last) out.push(...rich(text.slice(last, m.index)));
    out.push(h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer', text: m[0] }));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...rich(text.slice(last)));
  return out;
}

const dmId = (a, b) => (a < b ? `dm:${a}:${b}` : `dm:${b}:${a}`);
function peerOf(room) {
  const [, a, b] = room.split(':').map(Number);
  return a === S.me.id ? b : a;
}

// ---------- состояние ----------

const S = {
  me: null,
  users: new Map(),
  rooms: new Map(),
  view: 'home',
  room: 'work',
  msgs: new Map(), // room -> Map(id -> message)
  more: new Map(), // room -> есть ли более старые
  stale: new Set(), // комнаты, чья история из кэша или до переподключения: перечитать при открытии
  loading: false,
  status: 'offline',
  typing: new Map(), // room -> { user, until }
  editing: 0,
};

// ---------- вход ----------

let authMode = 'login';

function setAuthMode(mode) {
  authMode = mode;
  for (const b of document.querySelectorAll('.seg-btn')) b.classList.toggle('is-on', b.dataset.mode === mode);
  for (const el of document.querySelectorAll('[data-only="register"]')) el.hidden = mode !== 'register';
  $('auth-go').textContent = mode === 'login' ? tr('Войти') : tr('Продолжить');
  $('auth-forgot').hidden = mode !== 'login';
  $('f-pass').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('auth-error').textContent = '';
}

async function showAuth() {
  $('app').hidden = true;
  $('tb-today').hidden = true;
  $('tb-focus').hidden = true;
  if (typeof closeYuna === 'function') closeYuna();
  if (typeof CR !== 'undefined') {
    if (CR.mem) coreSave();
    CR.mem = null;
    hideCoreCard(true);
  }
  if (typeof FO !== 'undefined' && FO.on) stopFocus();
  if (typeof closeToday === 'function') closeToday();
  $('auth').hidden = false;
  const s = await call(studio.settings.get());
  $('auth-server-url').textContent = s.serverUrl;
  $('f-server').value = s.serverUrl;
  setAuthMode(authMode);
  $(authMode === 'login' ? 'f-login' : 'f-code').focus();
}

for (const b of document.querySelectorAll('.seg-btn')) b.addEventListener('click', () => setAuthMode(b.dataset.mode));

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('auth-go');
  btn.disabled = true;
  $('auth-error').textContent = '';
  try {
    if (authMode === 'login') {
      await call(studio.auth.login($('f-login').value.trim(), $('f-pass').value));
    } else {
      await call(studio.auth.register($('f-code').value.trim(), $('f-login').value.trim(), $('f-name').value.trim(), $('f-pass').value));
    }
    $('f-pass').value = '';
    $('f-code').value = '';
    enterApp();
  } catch (err) {
    $('auth-error').textContent = errText(err.code);
  } finally {
    btn.disabled = false;
  }
});

// ---------- конфиденциальность и лицензии ----------

async function openLegal(tab = 'privacy') {
  const body = h('div', { class: 'legal' });
  const content = h('div', { class: 'legal-body' });
  const show = async (t) => {
    content.innerHTML = '';
    for (const b of tabs.children) b.classList.toggle('is-on', b.dataset.t === t);
    try {
      content.append(renderRulesText(await call(studio.app.legal(t))));
      if (t === 'licenses') {
        const pre = h('pre', { class: 'legal-pre' });
        pre.textContent = await call(studio.app.legal('ofl'));
        content.append(h('details', { class: 'legal-ofl' }, h('summary', { text: tr('Полный текст SIL Open Font License 1.1') }), pre));
      }
    } catch (err) {
      content.append(h('p', { class: 'muted', text: errText(err.code) }));
    }
    content.scrollTop = 0;
  };
  const tabs = h('div', { class: 'seg seg-inline' },
    h('button', { class: 'seg-btn', type: 'button', text: tr('Конфиденциальность'), dataset: { t: 'privacy' }, onclick: () => show('privacy') }),
    h('button', { class: 'seg-btn', type: 'button', text: tr('Лицензии'), dataset: { t: 'licenses' }, onclick: () => show('licenses') }));
  body.append(tabs, content);
  show(tab);
  await modal({ title: tr('Данные и лицензии'), body, ok: tr('Закрыть'), wide: true, single: true });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-legal]');
  if (b) openLegal(b.dataset.legal);
});

$('auth-server-save').addEventListener('click', async () => {
  try {
    const s = await call(studio.settings.set({ serverUrl: $('f-server').value }));
    $('auth-server-url').textContent = s.serverUrl;
    toast(tr('Сервер сохранён'));
  } catch (err) {
    $('auth-error').textContent = errText(err.code);
  }
});

// ---------- приложение ----------

async function enterApp() {
  $('auth').hidden = true;
  $('app').hidden = false;
  // Пока правила не приняты, сервер закрывает всё остальное: сначала экран правил.
  if (typeof checkRules === 'function' && (await checkRules())) return;
  afterRules();
}

// После согласия с правилами (или если принимать нечего).
async function afterRules() {
  setView(S.view);
  // Без сети: сразу показать сохранённую переписку и неотправленное.
  if (typeof loadChatCache === 'function') await loadChatCache();
  if (typeof loadPendingFromDisk === 'function') loadPendingFromDisk();
  setStatus(await call(studio.chat.connect()));
  // Напоминание о скриншотах, когда уже известно, кто вошёл (основателю ещё очередь проверки).
  setTimeout(() => typeof contribRemind === 'function' && contribRemind(), 2500);
  $('tb-today').hidden = false;
  if (typeof drawFocusButton === 'function') drawFocusButton();
  if (typeof bugsStart === 'function') bugsStart();
  checkServerVersion();
  if (typeof coreStart === 'function') coreStart();
  if (typeof maybeShowToday === 'function') maybeShowToday();
  setTimeout(() => typeof checkMilestones === 'function' && checkMilestones(), 4000);
}

$('tb-focus').addEventListener('click', (e) => toggleFocusPanel(e.currentTarget));
$('rail-browser').addEventListener('click', () => call(studio.browser.open()).catch(() => {}));

$('tb-today').addEventListener('click', () => {
  if (S.me && typeof showToday === 'function') (TD.open ? closeToday() : showToday());
});

function setView(view) {
  if (view === 'admin' && (!S.me || S.me.role !== 'admin')) view = 'home';
  if (S.view === 'home' && view !== 'home' && typeof leaveHome === 'function') leaveHome();
  if (S.view === 'projects' && view !== 'projects' && typeof flushDraft === 'function') flushDraft();
  S.view = view;
  setTitleSection(view);
  for (const b of document.querySelectorAll('.rail-btn')) b.classList.toggle('is-on', b.dataset.view === view && setRailOn(b));
  for (const p of document.querySelectorAll('[data-view-pane]')) {
    const was = p.hidden;
    p.hidden = p.dataset.viewPane !== view;
    if (was && !p.hidden && typeof fadeIn === 'function') fadeIn(p);
  }
  if (view === 'home' && typeof openHome === 'function') openHome();
  if (typeof drawHubBack === 'function') drawHubBack();
  if (typeof coreOnView === 'function') coreOnView();
  if (typeof questHit === 'function') {
    questHit('view:' + view);
    questDraw();
  }
  if (view === 'tools' && typeof openTools === 'function') openTools();
  if (view === 'admin') loadAdmin();
  if (view === 'profile') renderProfile();
  if (typeof paintViewMark === 'function') paintViewMark();
  if (view === 'assistant' && typeof openAssistant === 'function') openAssistant();
  if (view === 'projects' && typeof openProjects === 'function') openProjects();
  if (view === 'contrib' && typeof openContrib === 'function') openContrib();
  if (view === 'bugs' && typeof openBugs === 'function') openBugs();
  if (view === 'materials' && typeof openMaterials === 'function') openMaterials();
  if (view === 'chat') {
    // Переписку рисовали, пока раздел был скрыт: прокрутка тогда не срабатывает.
    if ($('log').scrollTop === 0) renderLog({ stick: true });
    markRead();
    $('composer-text').focus();
  }
}
for (const b of document.querySelectorAll('.rail-btn[data-view]')) {
  b.addEventListener('click', () => {
    if (b.dataset.stab) return openSettings(b.dataset.stab === 'app' && SET.tab === 'ai' ? 'ai' : b.dataset.stab);
    setView(b.dataset.view);
  });
}

function setStatus(status) {
  S.status = status;
  const el = $('conn');
  el.dataset.state = status;
  el.querySelector('span').textContent = { online: tr('в сети'), connecting: tr('подключение...'), reconnecting: tr('нет связи, переподключаюсь...'), offline: tr('нет связи') }[status] || status;
  // S.serverVia ставит tor.js: сервер напрямую недоступен, связь идёт через Tor.
  if (S.serverVia === 'tor' && status === 'online') el.querySelector('span').textContent = tr('в сети через Tor');
  el.title = S.serverVia === 'tor' ? tr('Cloudflare сейчас недоступен, чат и файлы идут через Tor. Подробнее: Настройки, Приложение, Tor-браузер.') : '';
}

// Система сообщила, что сеть вернулась: не ждём паузы переподключения.
window.addEventListener('online', () => S.me && studio.chat.connect());

studio.chat.onStatus(setStatus);
studio.auth.onSignedOut(() => {
  if (typeof callsSignedOut === 'function') callsSignedOut();
  S.me = null;
  S.msgs.clear();
  S.stale.clear();
  CHAT_PENDING.clear();
  toast(tr('Сеанс закончился. Войдите снова.'));
  showAuth();
});
studio.chat.onOpenRoom((room) => {
  if (S.rooms.has(room) || room.startsWith('dm:')) {
    setView('chat');
    openRoom(room);
  }
});

// ---------- события сервера ----------

// Обсуждения карточек (комнаты card:<id>) ведёт главная, в home.js, обсуждения тикетов bugs.js.
const isTopicEvent = (ev) => ((ev.m && ev.m.room) || ev.room || '').startsWith('card:');
const isTicketEvent = (ev) => ((ev.m && ev.m.room) || ev.room || '').startsWith('ticket:');

studio.chat.onEvent((ev) => {
  if (isTopicEvent(ev)) return;
  if (isTicketEvent(ev)) {
    if (typeof onTicketChat === 'function') onTicketChat(ev);
    return;
  }
  switch (ev.t) {
    case 'ready':
      S.me = ev.me;
      S.users = new Map(ev.users.map((u) => [u.id, u]));
      S.rooms = new Map(ev.rooms.map((r) => [r.id, roomLocal(r)]));
      // После переподключения история могла устареть: открытую комнату перечитываем сразу,
      // остальные при открытии. До тех пор видно то, что было (и что сохранено на диске).
      for (const k of S.msgs.keys()) S.stale.add(k);
      $('rail-admin').hidden = S.me.role !== 'admin';
      if (typeof callsReady === 'function') callsReady(ev);
      renderMeBadge();
      if (typeof coreStart === 'function') coreStart(); // Юна ждала, пока станет известно, кто вошёл
      if (!S.rooms.has(S.room) && !S.room.startsWith('dm:')) S.room = 'work';
      openRoom(S.room);
      if (typeof ticketsReconnected === 'function') ticketsReconnected();
      if (S.view === 'admin') loadAdmin();
      break;

    case 'msg': {
      const m = ev.m;
      if (!S.rooms.has(m.room)) {
        if (!m.room.startsWith('dm:')) break;
        S.rooms.set(m.room, { id: m.room, kind: 'dm', peer: peerOf(m.room), unread: 0 });
      }
      const r = S.rooms.get(m.room);
      r.last = m;
      const list = S.msgs.get(m.room);
      if (list) list.set(m.id, m);
      const t = S.typing.get(m.room);
      if (t && t.user === m.user) S.typing.delete(m.room);
      const visible = m.room === S.room && S.view === 'chat' && document.hasFocus();
      if (m.user !== S.me.id) {
        if (visible) studio.chat.send({ t: 'read', room: m.room, id: m.id });
        else r.unread = (r.unread || 0) + 1;
        if (!visible && document.hasFocus() && typeof uiSound === 'function') uiSound('message');
      }
      if (m.room === S.room) renderLog({ stick: m.user === S.me.id });
      renderSide();
      renderTyping();
      break;
    }

    case 'edit': {
      const list = S.msgs.get(ev.m.room);
      if (list && list.has(ev.m.id)) {
        list.set(ev.m.id, ev.m);
        // Цитаты этого сообщения в ответах тоже меняются.
        for (const m of list.values()) if (m.reply && m.reply.id === ev.m.id) m.reply = { ...m.reply, text: ev.m.text.length > 140 ? ev.m.text.slice(0, 140) + '...' : ev.m.text };
        if (ev.m.room === S.room) renderLog();
      }
      break;
    }

    case 'delete': {
      const list = S.msgs.get(ev.room);
      if (list) for (const m of list.values()) if (m.reply && m.reply.id === ev.id) m.reply = { id: ev.id, user: m.reply.user, gone: true };
      if (list && list.delete(ev.id) && ev.room === S.room) renderLog();
      if (typeof CP !== 'undefined' && CP.reply && CP.reply.id === ev.id) cancelReply();
      break;
    }

    case 'read': {
      const r = S.rooms.get(ev.room);
      if (r) {
        r.unread = 0;
        renderSide();
      }
      break;
    }

    case 'call':
      if (typeof onCallEvent === 'function') onCallEvent(ev);
      break;

    case 'rules':
      if (typeof checkRules === 'function') checkRules();
      break;
    case 'feed':
      if (typeof feedSoon === 'function' && S.view === 'home') feedSoon();
      if (typeof milestonesSoon === 'function') milestonesSoon();
      break;
    case 'reports':
      if (typeof onReportsEvent === 'function') onReportsEvent(ev);
      break;
    case 'tickets':
      if (typeof onTicketsEvent === 'function') onTicketsEvent(ev);
      break;
    case 'subroom':
      onSubroomEvent(ev);
      break;
    case 'materials':
      if (typeof onMaterialsEvent === 'function') onMaterialsEvent(ev);
      break;
    case 'kb':
      if (typeof onKBEvent === 'function') onKBEvent();
      break;
    case 'presence': {
      const u = S.users.get(ev.user);
      if (u) {
        u.online = ev.online;
        if (!ev.online) u.lastSeen = Date.now();
        renderSide();
        renderHeader();
      }
      break;
    }

    case 'user': {
      const old = S.users.get(ev.u.id) || {};
      S.users.set(ev.u.id, { ...old, ...ev.u, online: old.online || ev.u.online });
      if (S.me && ev.u.id === S.me.id) {
        S.me = { ...S.me, ...ev.u };
        renderMeBadge();
      }
      renderSide();
      renderLog();
      if (S.view === 'admin') loadAdmin();
      break;
    }

    case 'userGone': {
      S.users.delete(ev.user);
      for (const id of [...S.rooms.keys()]) {
        if (id.startsWith('dm:') && peerOf(id) === ev.user) {
          S.rooms.delete(id);
          if (ev.deleted) S.msgs.delete(id);
        }
      }
      if (ev.deleted) {
        for (const list of S.msgs.values()) for (const [id, m] of list) if (m.user === ev.user) list.delete(id);
      }
      if (S.room.startsWith('dm:') && !S.rooms.has(S.room)) openRoom('work');
      renderSide();
      renderLog();
      if (S.view === 'admin') loadAdmin();
      break;
    }

    case 'typing':
      S.typing.set(ev.room, { user: ev.user, until: Date.now() + 4000 });
      renderTyping();
      setTimeout(renderTyping, 4100);
      break;

    case 'error':
      if (ev.code === 'rate_limited') toast(tr('Слишком часто. Подождите пару секунд.'));
      else if (ev.code === 'no_access') toast(tr('Нет доступа к этой переписке.'));
      else if (ev.code !== 'empty') toast(errText(ev.code));
      break;
  }
});

// ---------- боковая панель ----------

// Названия общих комнат приходят с сервера по-русски: по-английски показываем перевод.
const roomLocal = (r) => (r.kind === 'public' && r.title ? { ...r, title: tr(r.title) } : r);

function roomTitle(id) {
  const r = S.rooms.get(id);
  if (r && (r.kind === 'public' || r.kind === 'sub')) return r.title;
  if (id.startsWith('dm:')) {
    const u = S.users.get(peerOf(id));
    return u ? u.name : tr('Личная переписка');
  }
  return id;
}

function renderSide() {
  if (!S.me) return;
  const rooms = $('room-list');
  rooms.innerHTML = '';
  let total = 0;
  const all = [...S.rooms.values()];
  for (const r of all) total += r.unread || 0;
  for (const r of all) {
    if (r.kind !== 'public') continue;
    rooms.append(
      h('div', { class: 'item-row' },
        h('button', { class: 'item' + (r.id === S.room ? ' is-on' : ''), onclick: () => openRoom(r.id) },
          h('span', { class: 'hash', text: '#' }),
          h('span', { class: 'item-name', text: r.title }),
          r.mentions ? h('span', { class: 'badge badge-at', title: tr('Вас упомянули'), text: '@' }) : null,
          r.unread ? h('span', { class: 'badge', text: r.unread > 99 ? '99+' : r.unread }) : null,
        ),
        h('button', { class: 'item-add', type: 'button', title: tr('Новый подчат в "') + r.title + '"', text: '+', onclick: () => addSubroom(r.id) }),
      ),
    );
    // Подчаты этой комнаты, по алфавиту.
    for (const sr of all.filter((x) => x.kind === 'sub' && x.parent === r.id).sort((a, b) => a.title.localeCompare(b.title, 'ru'))) {
      rooms.append(
        h('button', { class: 'item item-sub' + (sr.id === S.room ? ' is-on' : ''), onclick: () => openRoom(sr.id) },
          h('span', { class: 'hash', text: '-' }),
          h('span', { class: 'item-name', text: sr.title }),
          sr.mentions ? h('span', { class: 'badge badge-at', title: tr('Вас упомянули'), text: '@' }) : null,
          sr.unread ? h('span', { class: 'badge', text: sr.unread > 99 ? '99+' : sr.unread }) : null,
        ),
      );
    }
  }
  const people = $('people-list');
  people.innerHTML = '';
  const others = [...S.users.values()].filter((u) => u.id !== S.me.id).sort((a, b) => b.online - a.online || a.name.localeCompare(b.name, 'ru'));
  if (!others.length) people.append(h('div', { class: 'side-empty', text: tr('Пока никого. Пригласите команду в разделе Админ.') }));
  for (const u of others) {
    const id = dmId(S.me.id, u.id);
    const r = S.rooms.get(id);
    people.append(
      h('button', { class: 'item' + (id === S.room ? ' is-on' : ''), onclick: () => openRoom(id) },
        h('span', { class: 'presence' + (u.online ? ' on' : '') }, avatar(u, 26)),
        h('span', { class: 'item-name', text: u.name }),
        u.role === 'admin' ? h('span', { class: 'tag', text: tr('админ') }) : null,
        r && r.unread ? h('span', { class: 'badge', text: r.unread }) : null,
      ),
    );
  }
  const badge = $('badge-chat');
  badge.hidden = !total;
  badge.textContent = total > 99 ? '99+' : total;
}

function renderMeBadge() {
  const box = $('rail-avatar');
  box.innerHTML = '';
  box.append(avatar(S.me, 30));
}

function renderHeader() {
  if (!S.me) return;
  $('chat-title').textContent = (S.room.startsWith('dm:') ? '' : '# ') + roomTitle(S.room);
  let sub = '';
  const r = S.rooms.get(S.room);
  const tools = $('chat-tools');
  tools.innerHTML = '';
  if (S.room === 'work') sub = tr('задачи, решения; только текст, картинки в подчатах');
  else if (S.room === 'free') sub = tr('всё остальное; только текст, картинки в подчатах');
  else if (r && r.kind === 'sub') {
    const parent = S.rooms.get(r.parent);
    sub = tr('подчат в "') + (parent ? parent.title : r.parent) + '"';
    if (S.me.founder || r.by === S.me.id) tools.append(h('button', { class: 'btn btn-s', type: 'button', text: tr('Переименовать'), onclick: () => renameSubroom(r) }));
    if (S.me.founder) tools.append(h('button', { class: 'btn btn-s btn-danger', type: 'button', text: tr('Удалить подчат'), onclick: () => deleteSubroom(r) }));
  } else {
    const u = S.users.get(peerOf(S.room));
    sub = u ? seenLabel(u) : '';
    const callBtn = u && typeof callButton === 'function' ? callButton(u) : null;
    if (callBtn) tools.append(callBtn);
  }
  $('chat-sub').textContent = sub;
  $('composer-text').placeholder = tr('Сообщение: ') + roomTitle(S.room);
  const imgOk = imagesAllowedIn(S.room);
  $('composer-img').hidden = !imgOk;
  if (!imgOk && chatAttach.count) chatAttach.clear();
}

// Сервер старее, чем нужно этой версии: новые разделы будут отвечать 404. Говорим сразу.
async function checkServerVersion() {
  try {
    const r = await call(studio.app.server());
    if (r.old || (!r.version && !r.unknown)) {
      const el = h('div', { class: 'toast toast-warn' }, h('span', { text: tr('Сервер версии ') + (r.version || tr('старше 0.9.0')) + tr(', а приложению нужен ') + r.need + tr('. Ответы, реакции, голосовые, поиск и упоминания не заработают, пока сервер не обновят (ПАМЯТКА, "Обновить сервер").') }));
      $('toasts').append(el);
      setTimeout(() => el.remove(), 20000);
    }
  } catch {
    /* без проверки */
  }
}

// ---------- подчаты ----------

function onSubroomEvent(ev) {
  if (ev.op === 'delete') {
    S.rooms.delete(ev.room);
    S.msgs.delete(ev.room);
    if (S.room === ev.room) {
      toast(tr('Подчат удалён.'));
      openRoom('work');
    }
  } else if (ev.s) {
    const id = 'sub:' + ev.s.id;
    const old = S.rooms.get(id) || { unread: 0 };
    S.rooms.set(id, { ...old, id, kind: 'sub', title: ev.s.title, parent: ev.s.parent, by: ev.s.by });
    if (S.room === id) renderHeader();
  }
  renderSide();
}

function subroomForm(title, value) {
  const input = h('input', { maxlength: '60', placeholder: tr('Например: Монтаж ролика про игру'), value: value || '' });
  setTimeout(() => input.focus(), 30);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('modal-ok').click();
  });
  return { input, body: h('div', { class: 'col gap-s' }, h('p', { class: 'muted small', text: title }), input) };
}

async function addSubroom(parent) {
  const pr = S.rooms.get(parent);
  const f = subroomForm(tr('Подчат в "') + (pr ? pr.title : parent) + tr('". В нём можно отправлять картинки. Создать может любой, удалить только основатель.'));
  if (!(await modal({ title: tr('Новый подчат'), body: f.body, ok: tr('Создать') })) || !f.input.value.trim()) return;
  try {
    const sr = await call(studio.subrooms.add(parent, f.input.value.trim()));
    onSubroomEvent({ op: 'add', s: sr });
    setView('chat');
    openRoom('sub:' + sr.id);
  } catch (err) {
    toast(errText(err.code));
  }
}

async function renameSubroom(r) {
  const f = subroomForm(tr('Новое название подчата.'), r.title);
  if (!(await modal({ title: tr('Переименовать подчат'), body: f.body, ok: tr('Сохранить') })) || !f.input.value.trim()) return;
  try {
    onSubroomEvent({ op: 'edit', s: await call(studio.subrooms.rename(Number(r.id.slice(4)), f.input.value.trim())) });
  } catch (err) {
    toast(errText(err.code));
  }
}

async function deleteSubroom(r) {
  if (!(await modal({ title: tr('Удалить подчат "') + r.title + '"?', body: tr('Удалятся все сообщения и картинки в нём. Вернуть не получится.'), ok: tr('Удалить'), danger: true }))) return;
  try {
    await call(studio.subrooms.remove(Number(r.id.slice(4))));
    onSubroomEvent({ op: 'delete', room: r.id });
  } catch (err) {
    toast(errText(err.code));
  }
}

function renderTyping() {
  const t = S.typing.get(S.room);
  const el = $('typing');
  if (t && t.until > Date.now() && t.user !== S.me.id) {
    const u = S.users.get(t.user);
    el.textContent = (u ? u.name : tr('Кто-то')) + tr(' печатает...');
  } else {
    el.textContent = '';
  }
}

// ---------- сообщения ----------

async function openRoom(id) {
  if (S.room !== id && typeof CP !== 'undefined' && CP.reply) cancelReply();
  S.room = id;
  S.editing = 0;
  if (!S.rooms.has(id) && id.startsWith('dm:')) S.rooms.set(id, { id, kind: 'dm', peer: peerOf(id), unread: 0 });
  renderSide();
  renderHeader();
  renderTyping();
  if (!S.msgs.has(id)) {
    $('log').innerHTML = '';
    await loadHistory(id);
  } else if (S.stale.has(id)) {
    renderLog({ stick: true });
    await refreshRoom(id);
    if (S.room !== id) return;
  }
  renderLog({ stick: true });
  markRead();
}

// Перечитать последнюю страницу комнаты поверх того, что уже показано.
async function refreshRoom(room) {
  try {
    const r = await call(studio.api.messages(room));
    mergeFresh(room, r.messages);
    S.stale.delete(room);
    if (r.messages.length < 50) S.more.set(room, false);
    else if (!S.more.has(room)) S.more.set(room, true);
    saveCacheSoon();
  } catch {
    /* нет связи: остаётся сохранённое */
  }
}

async function loadHistory(room, before) {
  if (S.loading) return;
  S.loading = true;
  try {
    const r = await call(studio.api.messages(room, before));
    const list = S.msgs.get(room) || new Map();
    for (const m of r.messages) list.set(m.id, m);
    S.msgs.set(room, list);
    S.more.set(room, r.messages.length === 50);
    if (!before) S.stale.delete(room);
    saveCacheSoon();
  } catch (err) {
    if (err.code === 'network' || err.code === 'timeout') {
      if (!before) toast(tr('Нет связи: переписка загрузится, когда сеть вернётся.'));
    } else toast(errText(err.code));
  } finally {
    S.loading = false;
  }
}

function markRead() {
  const r = S.rooms.get(S.room);
  const list = S.msgs.get(S.room);
  if (!r || !list || !list.size) return;
  const last = Math.max(...list.keys());
  if (r.unread || r.mentions) {
    r.unread = 0;
    r.mentions = 0;
    renderSide();
  }
  studio.chat.send({ t: 'read', room: S.room, id: last });
}
window.addEventListener('focus', () => S.view === 'chat' && markRead());

function renderLog({ stick = false } = {}) {
  if (!S.me) return;
  const log = $('log');
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const list = [...(S.msgs.get(S.room) || new Map()).values()].sort((a, b) => a.id - b.id);
  log.innerHTML = '';

  if (S.more.get(S.room)) log.append(h('div', { class: 'log-more', text: tr('Прокрутите вверх, чтобы загрузить раньше') }));
  if (!list.length) {
    log.append(h('div', { class: 'log-empty' }, h('div', { text: tr('Здесь пока тихо.') }), h('div', { class: 'muted', text: tr('Напишите первое сообщение.') })));
  }

  let prev = null;
  for (const m of list) {
    const day = dayLabel(m.ts);
    if (!prev || dayLabel(prev.ts) !== day) log.append(h('div', { class: 'day', text: day }));
    const compact = prev && prev.user === m.user && m.ts - prev.ts < 5 * 60 * 1000 && dayLabel(prev.ts) === day;
    log.append(renderMessage(m, compact));
    prev = m;
  }
  log.append(...pendingRows(S.room));
  if (stick || nearBottom) log.scrollTop = log.scrollHeight;
}

function renderMessage(m, compact) {
  const u = S.users.get(m.user) || { name: tr('Удалённый пользователь') };
  const mine = m.user === S.me.id;
  const canDelete = mine || S.me.role === 'admin';
  const canEdit = mine && !m.sticker && !m.voice;
  const mention = !mine && typeof mentionsMe === 'function' && mentionsMe(m.text);
  // Ответ всегда с шапкой: иначе цитата прилипает к предыдущему сообщению.
  if (m.reply) compact = false;
  const row = h('div', { class: 'msg' + (compact ? ' compact' : '') + (mine ? ' mine' : '') + (mention ? ' is-mention' : ''), dataset: { id: m.id } });
  row.append(compact ? h('span', { class: 'msg-time-side', text: timeOf(m.ts) }) : avatar(u, 36));
  const body = h('div', { class: 'msg-body' });
  if (!compact) {
    body.append(h('div', { class: 'msg-head' }, h('span', { class: 'msg-name', text: u.name }), h('span', { class: 'msg-time', text: timeOf(m.ts) })));
  }
  if (typeof replyQuote === 'function') body.append(replyQuote(m));
  if (S.editing === m.id) {
    const ta = h('textarea', { class: 'edit-box', rows: 2 });
    ta.value = m.text;
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const text = ta.value.trim();
        if (text && text !== m.text) studio.chat.send({ t: 'edit', id: m.id, text });
        S.editing = 0;
        renderLog();
        $('composer-text').focus();
      } else if (e.key === 'Escape') {
        S.editing = 0;
        renderLog();
        $('composer-text').focus();
      }
    });
    body.append(ta, h('div', { class: 'muted small', text: tr('Enter сохранить, Esc отмена') }));
    setTimeout(() => {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  } else {
    if (m.sticker) body.append(stickerView(m.sticker));
    const big = typeof emojiOnly === 'function' && emojiOnly(m.text);
    if (m.text || m.edited) body.append(h('div', { class: 'msg-text' + (big ? ' is-big' : '') }, linkify(m.text), m.edited ? h('span', { class: 'edited', text: tr(' (изменено)') }) : null));
    if (m.voice) body.append(...voiceView(m));
    const imgs = msgImages(m);
    if (imgs) body.append(imgs);
    if (m.snap && typeof snapCard === 'function') body.append(snapCard(m.snap));
    body.append(reactionsRow(m));
  }
  row.append(body);
  const sayText = m.text || (m.voice && m.voice.text) || '';
  const say = !mine && sayText && typeof sayButton === 'function';
  if (say) sayWatch(row, 'm' + m.id);
  if (S.editing !== m.id) {
    row.append(
      h('div', { class: 'msg-actions' },
        h('button', { class: 'mini', title: tr('Реакция'), text: tr('реакция'), onclick: (e) => openReactPicker(m, e.currentTarget) }),
        h('button', { class: 'mini', title: tr('Ответить на это сообщение'), text: tr('ответить'), onclick: () => startReply(m) }),
        say ? sayButton('m' + m.id, (S.users.get(m.user) ? S.users.get(m.user).name + ': ' : '') + sayText) : null,
        canEdit ? h('button', { class: 'mini', title: tr('Изменить'), text: tr('изменить'), onclick: () => { S.editing = m.id; renderLog(); } }) : null,
        canDelete ? h('button', { class: 'mini', title: tr('Удалить'), text: tr('удалить'), onclick: () => deleteMessage(m) }) : null,
        !mine && typeof complainMessage === 'function' ? h('button', { class: 'mini', title: tr('Пожаловаться админам'), text: tr('пожаловаться'), onclick: () => complainMessage(m) }) : null,
      ),
    );
  }
  // Двойной щелчок по сообщению: ответить.
  row.addEventListener('dblclick', (e) => {
    if (S.editing || e.target.closest('button, a, textarea, .msg-images, .vm')) return;
    window.getSelection().removeAllRanges();
    startReply(m);
  });
  return row;
}

async function deleteMessage(m) {
  const pics = m.images && m.images.length ? tr('Картинок: ') + m.images.length + tr(', они тоже удалятся.') : '';
  const what = m.sticker ? tr('Стикер.') : m.voice ? tr('Голосовое сообщение ') + clipDur(m.voice.dur) + '.' : '';
  const text = what + (m.text.length > 200 ? m.text.slice(0, 200) + '...' : m.text) + (m.text && pics ? '\n\n' : '') + pics;
  const yes = await modal({ title: tr('Удалить сообщение?'), body: text, ok: tr('Удалить'), danger: true });
  if (yes && !(await call(studio.chat.send({ t: 'delete', id: m.id })))) toast(tr('Нет связи с сервером.'));
}

$('log').addEventListener('scroll', async () => {
  const log = $('log');
  if (log.scrollTop > 60 || !S.more.get(S.room) || S.loading) return;
  const list = S.msgs.get(S.room);
  if (!list || !list.size) return;
  const before = Math.min(...list.keys());
  const room = S.room;
  const oldHeight = log.scrollHeight;
  await loadHistory(room, before);
  if (room !== S.room) return;
  renderLog();
  log.scrollTop = log.scrollHeight - oldHeight;
});

// ---------- ввод ----------

const composer = $('composer-text');
let lastTyping = 0;

function autosize() {
  composer.style.height = 'auto';
  composer.style.height = Math.min(composer.scrollHeight, 200) + 'px';
}
composer.addEventListener('input', () => {
  autosize();
  if (composer.value && Date.now() - lastTyping > 2500) {
    lastTyping = Date.now();
    studio.chat.send({ t: 'typing', room: S.room });
  }
});
composer.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});
const chatAttach = new Attacher($('composer-att'));
bindAttach({ input: composer, dropZone: $('composer'), button: $('composer-img'), attacher: chatAttach, allowed: () => imagesAllowedIn(S.room) });
$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = composer.value.trim();
  if (!text && !chatAttach.count) return;
  const reply = CP.reply && CP.reply.room === S.room ? CP.reply.id : 0;
  if (!(await sendWithImages(S.room, text, chatAttach, { reply }))) return;
  if (reply) cancelReply();
  composer.value = '';
  lastTyping = 0;
  autosize();
});

// ---------- админ ----------

async function loadAdmin() {
  if (!S.me || S.me.role !== 'admin') return;
  try {
    const [users, invites] = await Promise.all([call(studio.admin.users()), call(studio.admin.invites())]);
    renderAdminUsers(users);
    renderAdminInvites(invites);
    if (typeof loadAdminAI === 'function') loadAdminAI();
    if (typeof loadAdminRules === 'function') loadAdminRules();
    if (typeof loadComplaints === 'function') loadComplaints();
    if (S.me.founder) loadStorage();
  } catch (err) {
    toast(errText(err.code));
  }
}

// Место на сервере: картинки чатов, скриншоты, история исправлений, база, диск.
function fmtBytes(n) {
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(1).replace('.', ',') + tr(' ГБ');
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1).replace('.', ',') + tr(' МБ');
  return Math.round(n / 1024) + tr(' КБ');
}

async function loadStorage() {
  const card = $('storage-card');
  card.hidden = false;
  const box = $('storage-body');
  try {
    const s = await call(studio.tickets.storage());
    const g = (x) => x || { files: 0, bytes: 0 };
    const rows = [
      [tr('Картинки в подчатах'), g(s.chat.sub), tr('живут, пока жив подчат')],
      [tr('Картинки в личных сообщениях'), g(s.chat.dm), tr('удаляются вместе с сообщением')],
      [tr('Картинки в обсуждениях карточек'), g(s.chat.card), tr('удаляются вместе с карточкой')],
      [tr('Скриншоты тикетов'), g(s.chat.ticket), s.rejected ? tr('отклонённых тикетов со скриншотами: ') + s.rejected + tr(', уедут через 7 дней после решения') : ''],
      [tr('Загружены, но не отправлены'), g(s.chat.loose), tr('стираются через сутки')],
      [tr('Голосовые сообщения'), g(s.voice), tr('удаляются вместе с сообщением, около 4 КБ на секунду')],
      [tr('Скриншоты отчётов'), s.shots, tr('копия в R2, shots/')],
      [tr('История исправлений'), s.fixes, tr('копия в R2, fixes/; на сервере ссылки на те же файлы, место почти не занимают')],
      [tr('Ждут отправки в R2 и удаления'), s.trash, tr('уйдут ночью в studio/deleted-tickets/')],
    ];
    const chatTotal = Object.values(s.chat).reduce((a, x) => a + x.bytes, 0);
    box.innerHTML = '';
    box.append(
      h('div', { class: 'tiles storage-tiles' },
        h('div', { class: 'tile' }, h('div', { class: 'muted small', text: tr('Картинки чатов') }), h('div', { class: 'tile-num', text: fmtBytes(chatTotal) })),
        h('div', { class: 'tile' }, h('div', { class: 'muted small', text: tr('База') }), h('div', { class: 'tile-num', text: fmtBytes(s.db) })),
        s.total ? h('div', { class: 'tile' }, h('div', { class: 'muted small', text: tr('Свободно на диске') }), h('div', { class: 'tile-num', text: fmtBytes(s.free) }), h('div', { class: 'muted small', text: tr('из ') + fmtBytes(s.total) })) : null),
      h('table', { class: 'table storage-table' },
        h('tbody', {}, ...rows.map(([name, x, note]) => h('tr', {},
          h('td', {}, h('div', { text: name }), note ? h('div', { class: 'muted small', text: note }) : null),
          h('td', { class: 'num', text: String(x.files) }),
          h('td', { class: 'num', text: fmtBytes(x.bytes) }))))),
    );
  } catch (err) {
    box.textContent = errText(err.code);
  }
}
$('storage-refresh').addEventListener('click', loadStorage);


function showCode(label, code) {
  $('code-label').textContent = label;
  $('code-value').textContent = code;
  $('code-box').hidden = false;
  $('code-box').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
$('code-copy').addEventListener('click', async () => {
  await call(studio.app.copy($('code-value').textContent));
  toast(tr('Код скопирован'));
});

$('invite-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await call(studio.admin.createInvite($('inv-name').value.trim(), $('inv-role').value, Number($('inv-days').value)));
    showCode(tr('Приглашение: {0} ({1}), {2} дн.', r.name, r.role === 'admin' ? tr('админ') : tr('участник'), r.days), r.code);
    $('inv-name').value = '';
    loadAdmin();
  } catch (err) {
    toast(errText(err.code));
  }
});

async function adminAction(u, action) {
  const labels = {
    block: [tr('Блокировка: {0}', u.name), tr('Человек сразу выйдет из чата и не сможет войти, пока вы не снимете блокировку. Сообщения останутся.'), tr('Заблокировать'), true],
    unblock: [tr('Снять блокировку: {0}', u.name), tr('Человек снова сможет войти со своим паролем.'), tr('Разблокировать'), false],
    reset: [tr('Сброс пароля: {0}', u.name), tr('Будет создан код сброса на 2 дня. Старый пароль работает, пока код не использован.'), tr('Создать код'), false],
    makeAdmin: [tr('Права админа: {0}', u.name), tr('Админ может приглашать, блокировать и удалять людей.'), tr('Сделать админом'), false],
    makeMember: [tr('Снять права админа: {0}', u.name), tr('Человек останется в команде как обычный участник.'), tr('Снять права'), false],
  };
  const [title, body, ok, danger] = labels[action];
  if (!(await modal({ title, body, ok, danger }))) return;
  try {
    if (action === 'makeAdmin' || action === 'makeMember') {
      await call(studio.admin.userAction(u.id, 'role', action === 'makeAdmin' ? 'admin' : 'member'));
    } else {
      const r = await call(studio.admin.userAction(u.id, action));
      if (action === 'reset') showCode(tr('Код сброса пароля: {0} ({1}), 2 дн.', u.name, u.login), r.code);
    }
    loadAdmin();
  } catch (err) {
    toast(errText(err.code));
  }
}

async function adminDelete(u) {
  const input = h('input', { placeholder: u.login, spellcheck: 'false' });
  const body = h('div', {},
    h('p', { text: tr('Сотрутся все сообщения этого человека и все личные переписки с ним. Вернуть их будет нельзя.') }),
    h('p', { class: 'muted', text: tr('Если нужно просто закрыть доступ, лучше заблокировать.') }),
    h('label', { class: 'field' }, h('span', { text: tr('Для подтверждения введите логин: {0}', u.login) }), input),
  );
  setTimeout(() => input.focus());
  if (!(await modal({ title: tr('Удаление: {0}', u.name), body, ok: tr('Удалить навсегда'), danger: true }))) return;
  if (input.value.trim().toLowerCase() !== u.login) {
    toast(tr('Логин не совпал, удаление отменено.'));
    return;
  }
  try {
    await call(studio.admin.deleteUser(u.id));
    toast(tr('{0} удалён', u.name));
    loadAdmin();
  } catch (err) {
    toast(errText(err.code));
  }
}

function renderAdminUsers(users) {
  const tb = $('admin-users');
  tb.innerHTML = '';
  const founder = !!S.me.founder;
  // Основатель меняет роли и работает с админами. Обычный админ только с участниками.
  $('inv-role').querySelector('option[value="admin"]').hidden = !founder;
  if (!founder) $('inv-role').value = 'member';
  for (const u of users) {
    const self = u.id === S.me.id;
    const status = u.blocked
      ? h('span', { class: 'tag tag-danger', text: tr('заблокирован') })
      : h('span', {}, h('span', { class: u.online ? 'ok' : 'muted', text: seenLabel(u) }),
        u.muted && typeof untilShort === 'function' ? h('div', {}, h('span', { class: 'tag tag-warn', text: tr('запрет ') + untilShort(u.muted) })) : null);
    let actions;
    if (self) actions = h('span', { class: 'muted small', text: tr('это вы') });
    else if (u.founder) actions = h('span', { class: 'muted small', text: tr('основатель') });
    else if (u.role === 'admin' && !founder) actions = h('span', { class: 'muted small', text: tr('админа меняет основатель') });
    else {
      actions = h('div', { class: 'row end gap-s wrap' },
        h('button', { class: 'btn btn-s', text: tr('Сброс пароля'), onclick: () => adminAction(u, 'reset') }),
        founder ? h('button', { class: 'btn btn-s', text: u.role === 'admin' ? tr('Снять админа') : tr('Сделать админом'), onclick: () => adminAction(u, u.role === 'admin' ? 'makeMember' : 'makeAdmin') }) : null,
        u.blocked || typeof modUserButtons !== 'function' ? null : modUserButtons(u),
        h('button', { class: 'btn btn-s', text: u.blocked ? tr('Разблокировать') : tr('Заблокировать'), onclick: () => adminAction(u, u.blocked ? 'unblock' : 'block') }),
        h('button', { class: 'btn btn-s btn-danger-ghost', text: tr('Удалить'), onclick: () => adminDelete(u) }),
      );
    }
    tb.append(h('tr', { class: u.blocked ? 'is-blocked' : '' },
      h('td', {}, avatar(u, 28)),
      h('td', { text: u.name }),
      h('td', { class: 'mono', text: u.login }),
      h('td', { text: u.founder ? tr('основатель') : u.role === 'admin' ? tr('админ') : tr('участник') }),
      h('td', {}, matAccessCell(u, founder)),
      h('td', {}, status),
      h('td', {}, actions),
    ));
  }
}

// Проекты студии в Материалах: участнику открывает основатель, админы и основатели видят всегда.
function matAccessCell(u, founder) {
  if (u.founder || u.role === 'admin') return h('span', { class: 'muted small', text: tr('всегда') });
  const box = h('input', { type: 'checkbox', title: tr('Видит проекты студии и может скачивать их файлы') });
  box.checked = !!u.matProjects;
  box.disabled = !founder;
  const lbl = h('span', { class: 'small', text: box.checked ? tr('видит') : tr('нет') });
  box.addEventListener('change', async () => {
    try {
      await call(studio.admin.matAccess(u.id, box.checked));
      u.matProjects = box.checked;
      lbl.textContent = box.checked ? tr('видит') : tr('нет');
      toast(u.name + tr(': проекты студии ') + (box.checked ? tr('открыты') : tr('закрыты, видна только общая папка')) + '.');
    } catch (err) {
      box.checked = !box.checked;
      toast(errText(err.code));
    }
  });
  return h('label', { class: 'check check-s' }, box, lbl);
}

function renderAdminInvites(invites) {
  const tb = $('admin-invites');
  tb.innerHTML = '';
  if (!invites.length) {
    tb.append(h('tr', {}, h('td', { colspan: 5, class: 'muted', text: tr('Нет действующих кодов.') })));
    return;
  }
  for (const inv of invites) {
    tb.append(h('tr', {},
      h('td', { text: inv.kind === 'reset' ? `${inv.name} (${inv.login})` : inv.name }),
      h('td', { text: inv.kind === 'reset' ? tr('сброс пароля') : tr('приглашение') }),
      h('td', { text: inv.role === 'admin' ? tr('админ') : tr('участник') }),
      h('td', { text: new Date(inv.expires).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) }),
      h('td', {}, h('button', { class: 'btn btn-s btn-danger-ghost', text: tr('Отозвать'), onclick: async () => {
        if (!(await modal({ title: tr('Отозвать код?'), body: tr('Код перестанет работать.'), ok: tr('Отозвать'), danger: true }))) return;
        try {
          await call(studio.admin.revokeInvite(inv.id));
          loadAdmin();
        } catch (err) {
          toast(errText(err.code));
        }
      } })),
    ));
  }
}

// ---------- настройки: Профиль, Приложение, Нейросети ----------

// Последняя открытая вкладка запоминается: кнопка "Настройки" слева открывает её снова.
const SET = { tab: ['profile', 'app', 'ai'].includes(localStorage.getItem('setTab')) ? localStorage.getItem('setTab') : 'app' };
const SET_TABS = { profile: tr('Профиль'), app: tr('Приложение'), ai: tr('Нейросети') };

// Кнопка "Профиль" (аватар) горит на своей вкладке, "Настройки" на двух других.
function setRailOn(b) {
  if (!b.dataset.stab) return true;
  return b.dataset.stab === 'profile' ? SET.tab === 'profile' : SET.tab !== 'profile';
}

function setTab(tab) {
  if (!SET_TABS[tab]) tab = 'app';
  SET.tab = tab;
  localStorage.setItem('setTab', tab);
  for (const b of document.querySelectorAll('.set-tab')) {
    b.classList.toggle('is-on', b.dataset.stab === tab);
    b.setAttribute('aria-selected', String(b.dataset.stab === tab));
  }
  for (const p of document.querySelectorAll('[data-spane]')) {
    const was = p.hidden;
    p.hidden = p.dataset.spane !== tab;
    if (was && !p.hidden && typeof fadeIn === 'function') fadeIn(p);
  }
  if (S.view === 'profile') {
    for (const b of document.querySelectorAll('.rail-btn[data-stab]')) b.classList.toggle('is-on', setRailOn(b));
    const sec = $('tb-section');
    if (sec) sec.textContent = SET_TABS[tab];
  }
  if (tab === 'ai' && typeof anLoad === 'function') anLoad();
  if (typeof paintViewMark === 'function') paintViewMark();
}

// Открыть нужную вкладку настроек и, если надо, прокрутить к карточке.
function openSettings(tab, cardId) {
  SET.tab = SET_TABS[tab] ? tab : 'app';
  if (S.view !== 'profile') setView('profile');
  else setTab(SET.tab);
  if (cardId) {
    const card = $(cardId);
    if (card) setTimeout(() => card.scrollIntoView({ behavior: motionLevel() === 'off' ? 'auto' : 'smooth', block: 'start' }), 60);
  }
}
for (const b of document.querySelectorAll('.set-tab')) b.addEventListener('click', () => setTab(b.dataset.stab));

let draftAvatar = null;

async function renderProfile() {
  setTab(SET.tab);
  if (!S.me) return;
  draftAvatar = { ...(S.me.avatar || { type: 'letter', color: COLORS[0] }) };
  $('prof-name').value = S.me.name;
  $('prof-login').textContent = tr('Логин: ') + S.me.login + (S.me.role === 'admin' ? tr(' · админ') : '');
  if (typeof renderMailCard === 'function') renderMailCard();
  renderAvatarPicker();
  const s = await call(studio.settings.get());
  renderThemes(s.theme);
  renderAppThemes(s.appTheme);
  renderLookSettings(s);
  if (typeof renderCoreSettings === 'function') renderCoreSettings();
  if (typeof renderCallSettings === 'function') renderCallSettings(s);
  $('set-notify').checked = s.notifications;
  $('set-notify-only').checked = s.notifyOnly;
  $('set-lang').value = s.lang || 'ru';
  $('set-server').value = s.serverUrl;
  const info = await call(studio.app.info());
  $('app-version').textContent = tr('Версия ') + info.version;
}

function renderAvatarPicker() {
  const preview = $('prof-avatar');
  preview.innerHTML = '';
  preview.append(avatar({ name: $('prof-name').value || S.me.name, avatar: draftAvatar }, 72));
  const colors = $('prof-colors');
  colors.innerHTML = '';
  for (const c of COLORS) {
    colors.append(h('button', { class: 'swatch' + (draftAvatar.color === c ? ' is-on' : ''), style: `--c:${c}`, title: c, onclick: () => { draftAvatar.color = c; renderAvatarPicker(); } }));
  }
  const presets = $('prof-presets');
  presets.innerHTML = '';
  presets.append(h('button', { class: 'preset' + (draftAvatar.type === 'letter' ? ' is-on' : ''), title: tr('Буква'), onclick: () => { draftAvatar = { type: 'letter', color: draftAvatar.color }; renderAvatarPicker(); } }, avatar({ name: $('prof-name').value || S.me.name, avatar: { type: 'letter', color: draftAvatar.color } }, 40)));
  // В профиле видна первая группа; выбранная из полного списка картинка встаёт следом за ней.
  const first = AV_LIST.filter((a) => a.group === (AV_GROUPS[0] || {}).id).map((a) => a.id);
  const shown = draftAvatar.type === 'preset' && PRESETS.includes(draftAvatar.id) && !first.includes(draftAvatar.id) ? first.concat(draftAvatar.id) : first;
  for (const id of shown) presets.append(presetBtn(id, draftAvatar, () => renderAvatarPicker()));
  if (AV_LIST.length > first.length) {
    presets.append(h('button', { class: 'preset preset-all', type: 'button', title: tr('Все аватары'), onclick: openAvatarList },
      gridIco(),
      h('span', { class: 'preset-all-n', text: String(AV_LIST.length) })));
  }
}

function gridIco() {
  const el = h('span', { class: 'preset-all-ico' });
  el.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/></svg>';
  return el;
}

function presetBtn(id, target, after) {
  return h('button', { class: 'preset' + (target.type === 'preset' && target.id === id ? ' is-on' : ''), type: 'button', title: id, onclick: () => {
    Object.assign(target, { type: 'preset', id });
    after();
  } }, avatar({ avatar: { type: 'preset', id, color: target.color } }, 40));
}

async function openAvatarList() {
  const pick = { ...draftAvatar };
  const box = h('div', { class: 'av-all' });
  const draw = () => {
    box.innerHTML = '';
    for (const g of AV_GROUPS) {
      const ids = AV_LIST.filter((a) => a.group === g.id).map((a) => a.id);
      if (!ids.length) continue;
      box.append(h('div', { class: 'av-group' },
        h('div', { class: 'av-group-name muted small', text: g.name + ' · ' + ids.length }),
        h('div', { class: 'presets' }, ...ids.map((id) => presetBtn(id, pick, draw)))));
    }
  };
  draw();
  if (await modal({ title: tr('Все аватары'), body: box, ok: tr('Выбрать'), wide: true }) && pick.type === 'preset') {
    draftAvatar = { type: 'preset', id: pick.id, color: draftAvatar.color };
    renderAvatarPicker();
  }
}
$('prof-name').addEventListener('input', renderAvatarPicker);

$('prof-save').addEventListener('click', async () => {
  try {
    const u = await call(studio.api.updateMe({ name: $('prof-name').value.trim(), avatar: draftAvatar }));
    S.me = { ...S.me, ...u };
    renderMeBadge();
    toast(tr('Сохранено'));
    if (typeof questHit === 'function') questHit('profile:save');
  } catch (err) {
    toast(errText(err.code));
  }
});

$('pass-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await call(studio.api.changePassword($('pass-old').value, $('pass-new').value));
    $('pass-old').value = $('pass-new').value = '';
    toast(tr('Пароль изменён'));
  } catch (err) {
    toast(errText(err.code === 'bad_credentials' ? 'bad_credentials' : err.code));
  }
});

function renderThemes(current) {
  const box = $('theme-list');
  box.innerHTML = '';
  const opts = [{ id: 'auto', name: tr('По сезону'), sub: resolveTheme('auto').name }, ...THEMES.map((t) => ({ id: t.id, name: t.name }))];
  for (const o of opts) {
    const t = resolveTheme(o.id);
    const tile = h('button', { class: 'theme-tile' + (o.id === current ? ' is-on' : ''), onclick: async () => {
      applyTheme(o.id);
      await call(studio.settings.set({ theme: o.id }));
      renderThemes(o.id);
      renderAppThemes(APP_THEME_ID); // "Под картинку главной" показывает новые цвета
      if (typeof questHit === 'function') questHit('look:theme');
    } },
      h('span', { class: 'theme-thumb', style: `--tb:${t.bg ? `url("../assets/themes/${t.thumb || t.bg}.webp")` : 'none'};--tc:${t.vars['--accent']};--tg:${t.vars['--bg']}` }),
      h('span', { class: 'theme-name', text: o.name }),
      o.sub ? h('span', { class: 'theme-sub', text: tr('сейчас: ') + o.sub }) : null,
    );
    box.append(tile);
  }
}

// Плитки тем приложения: маленький макет окна в цветах темы.
function renderAppThemes(current) {
  const box = $('app-theme-list');
  if (!box) return;
  box.innerHTML = '';
  const pic = resolveTheme(document.documentElement.dataset.theme || 'auto');
  for (const a of APP_THEMES) {
    const v = appThemeVars(a, pic);
    const thumb = a.id === 'match' && pic.bg ? `;--tb:url("../assets/themes/${pic.thumb || pic.bg}.webp")` : '';
    const tile = h('button', { class: 'app-tile' + (a.id === (current || 'match') ? ' is-on' : ''), type: 'button',
      style: `--tg:${v['--bg']};--tp:${v['--panel']};--tp2:${v['--panel-2']};--tl:${v['--line']};--tc:${v['--accent']};--ta:${a.alt || v['--accent']}` + thumb,
      dataset: { deco: a.deco || 'glow', app: a.id },
      onclick: async () => {
        applyTheme(document.documentElement.dataset.theme || 'auto', a.id);
        try {
          await call(studio.settings.set({ appTheme: a.id }));
        } catch {}
        renderAppThemes(a.id);
        if (typeof questHit === 'function') questHit('look:theme');
      } },
      h('span', { class: 'app-mini' },
        h('i', { class: 'am-rail' }),
        h('i', { class: 'am-card' }, h('b'), h('b')),
        h('i', { class: 'am-dot' })),
      h('span', { class: 'theme-name', text: a.name }),
      a.id === 'match' ? h('span', { class: 'theme-sub', text: tr('сейчас: ') + pic.name }) : null);
    box.append(tile);
  }
}

$('set-notify').addEventListener('change', (e) => studio.settings.set({ notifications: e.target.checked }));
$('set-notify-only').addEventListener('change', (e) => studio.settings.set({ notifyOnly: e.target.checked }));

// Язык меняется после перезапуска: строки берутся при загрузке окна и в главном процессе.
$('set-lang').addEventListener('change', async (e) => {
  const lang = e.target.value;
  await call(studio.settings.set({ lang }));
  const next = lang === 'auto' ? (/^(ru|be|uk)/i.test(navigator.language) ? 'ru' : 'en') : lang;
  if (next === LANG) return;
  const en = next === 'en';
  if (await modal({ title: en ? 'Restart the app?' : 'Перезапустить приложение?', body: en ? 'The language will change after a restart.' : 'Язык сменится после перезапуска.', ok: en ? 'Restart' : 'Перезапустить' })) studio.app.relaunch();
});

$('set-server-save').addEventListener('click', async () => {
  if (!(await modal({ title: tr('Сменить сервер?'), body: tr('Вы выйдете из аккаунта и войдёте уже на новом сервере.'), ok: tr('Сменить') }))) return;
  try {
    await call(studio.settings.set({ serverUrl: $('set-server').value }));
    showAuth();
  } catch (err) {
    toast(errText(err.code));
  }
});

$('rules-open').addEventListener('click', () => openRulesView());

$('logout').addEventListener('click', async () => {
  if (!(await modal({ title: tr('Выйти из аккаунта?'), body: tr('Чтобы вернуться, понадобятся логин и пароль.'), ok: tr('Выйти') }))) return;
  await call(studio.auth.logout());
  S.me = null;
  S.msgs.clear();
  S.stale.clear();
  CHAT_PENDING.clear();
  showAuth();
});

// ---------- старт ----------

icons();
// Старт после того, как прочитаны все скрипты страницы (look.js, player.js, разделы):
// иначе ответ главного процесса может прийти раньше, чем они загрузятся.
window.addEventListener('DOMContentLoaded', async () => {
  try {
    await loadExtraThemes();
    const s = await call(studio.settings.get());
    applyTheme(s.theme, s.appTheme);
    initLook(s);
  } catch {
    applyTheme('auto');
  }
  const st = await call(studio.auth.state());
  if (st.signedIn) enterApp();
  else showAuth();
});
