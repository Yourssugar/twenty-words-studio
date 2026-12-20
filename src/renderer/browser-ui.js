'use strict';
// Панель встроенного браузера: вкладки, адресная строка, закладки.
// Сами сайты показывает главный процесс поверх этой страницы (src/main/browser.js).

const $ = (id) => document.getElementById(id);

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const ICO = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  reload: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  pen: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  muted: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4zM16 9l5 6M21 9l-5 6"/></svg>',
  // луковица Tor: кольца сверху и росток
  onion: '<svg viewBox="0 0 24 24"><circle cx="12" cy="14" r="7.5"/><circle cx="12" cy="14" r="4.5"/><circle cx="12" cy="14" r="1.5"/><path d="M12 6.5V3M12 4.5l2.5-1.5"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24"><path d="M4 7h4l8 10h4M4 17h4l2-2.5M14 9.5L16 7h4M17 4l3 3-3 3M17 14l3 3-3 3"/></svg>',
};
const svg = (name) => {
  const s = h('span', { class: 'b-svg' });
  s.innerHTML = ICO[name];
  return s.firstChild;
};
const setIco = (el, name) => {
  el.innerHTML = ICO[name];
};

const B = { state: null, editing: null, adding: false, drag: null };
const cmd = (a) => window.twb.cmd(a).then((r) => {
  if (r && !r.ok && r.error === 'too_many') toast(tr('Закладок слишком много, удалите лишние.'));
  if (r && !r.ok && r.error === 'bad_url') toast(tr('Адрес не подходит: нужен сайт на http или https.'));
  if (r && !r.ok && /^(tor_|bad_package|network|download_failed|busy)/.test(r.error || '')) toast(torErr(r.error));
  return r;
});

// ---------- Tor ----------

const TOR_ERRORS = {
  tor_unsupported: tr('Tor для этой системы студия не скачивает.'),
  tor_no_mirror: tr('Ни сайт Tor Project, ни зеркала не открылись. Скачайте архив Tor другим путём и укажите его в Настройках, карточка Tor.'),
  tor_hash_mismatch: tr('Зеркала дали разные контрольные суммы. Tor не установлен, попробуйте позже.'),
  bad_package: tr('Скачанный архив не совпал с контрольной суммой Tor Project. Попробуйте ещё раз.'),
  tor_unpack: tr('Не удалось распаковать Tor.'),
  tor_not_installed: tr('Tor ещё не скачан.'),
  tor_no_bridges: tr('Нет мостов: в архиве Tor не нашлось snowflake, а webtunnel получить не удалось. Добавьте свои мосты в Настройках.'),
  tor_no_own_bridges: tr('Выбран режим "только свои мосты", а список пуст. Добавьте мосты в Настройках.'),
  tor_exited: tr('Tor неожиданно закрылся.'),
  tor_failed: tr('Tor не запустился.'),
  tor_not_ready: tr('Tor ещё подключается.'),
  network: tr('Нет связи с сайтом Tor Project и зеркалами.'),
  download_failed: tr('Скачать не получилось. Попробуйте ещё раз.'),
  busy: tr('Tor уже скачивается.'),
};
const torErr = (code) => TOR_ERRORS[code] || tr('Ошибка Tor: ') + code;
const mb = (n) => (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + tr(' МБ');

// Состояние Tor и кнопки. Одинаково на стартовой странице вкладки Tor и на экране ожидания.
function torBox(tor) {
  const box = h('div', { class: 'b-torbox-in' });
  const line = (text, cls) => box.append(h('p', { class: cls || '', text }));
  const row = h('div', { class: 'b-row' });
  const btn = (text, a, accent) => row.append(h('button', { class: 'b-btn' + (accent ? ' b-btn-accent' : ''), type: 'button', text, onclick: () => cmd(a) }));
  if (!tor || !tor.supported) {
    line(TOR_ERRORS.tor_unsupported);
    return box;
  }
  if (tor.job) {
    if (tor.job.phase === 'download') line(tor.job.total ? tr('Скачиваю Tor: {0} из {1}', mb(tor.job.got), mb(tor.job.total)) : tr('Ищу свежую версию Tor и зеркало...'));
    else line(tr('Распаковываю Tor...'));
    btn(tr('Отмена'), { cmd: 'torCancel' });
  } else if (!tor.installed) {
    line(tr('Tor не скачан. Это около 25 МБ с сайта Tor Project или его зеркал, один раз. Без него Tor-браузер ничего не откроет.'));
    btn(tr('Скачать Tor'), { cmd: 'torInstall' }, true);
    btn(tr('Настройки Tor'), { cmd: 'torSettings' });
  } else if (tor.phase === 'starting') {
    const fill = h('span');
    fill.style.width = Math.max(3, tor.boot) + '%'; // через CSSOM: style="" в разметке запрещает CSP
    box.append(h('div', { class: 'b-progress' }, fill));
    line(tr('Подключаюсь к Tor: {0}%', tor.boot) + (tor.bootText ? '. ' + tor.bootText : ''), 'b-muted');
    line(tr('Через мосты первое подключение занимает от 30 секунд до пары минут.'), 'b-muted');
  } else if (tor.phase === 'ready') {
    line(tr('Tor подключён. Сайты в Tor-браузере видят адрес выхода Tor, а не ваш.'));
  } else if (tor.phase === 'error') {
    line(torErr(tor.error));
    if (tor.warns && tor.warns.length) line(tor.warns[tor.warns.length - 1], 'b-muted b-small');
    btn(tr('Подключить снова'), { cmd: 'torStart' }, true);
    btn(tr('Мосты и настройки'), { cmd: 'torSettings' });
  } else {
    line(tr('Tor выключен.'));
    btn(tr('Подключить'), { cmd: 'torStart' }, true);
  }
  if (row.children.length) box.append(row);
  return box;
}

function letter(text, cls) {
  return h('span', { class: cls, text: (String(text || '?').replace(/^www\./, '').trim()[0] || '?').toUpperCase() });
}

// ---------- тема ----------

function applyBrowserTheme(t) {
  for (const x of t.extra || []) if (!THEMES.some((y) => y.id === x.id)) THEMES.push(x);
  applyTheme(t.theme, t.appTheme);
  // Кнопки окна рисует Windows: красим их под полосу вкладок.
  requestAnimationFrame(() => {
    const cs = getComputedStyle($('b-tabs'));
    const color = cssHex(cs.backgroundColor);
    const symbol = cssHex(getComputedStyle(document.body).color);
    if (color && symbol) cmd({ cmd: 'titlebar', color, symbol });
  });
}

function cssHex(v) {
  const n = (v.match(/[\d.]+/g) || []).map(Number);
  if (n.length < 3) return '';
  const k = /^color\(/.test(v) ? 255 : 1;
  return '#' + n.slice(0, 3).map((x) => Math.round(Math.min(255, x * k)).toString(16).padStart(2, '0')).join('');
}

// ---------- вкладки ----------

function renderTabs() {
  const s = B.state;
  const list = $('b-tab-list');
  list.innerHTML = '';
  const narrow = s.tabs.length > 9;
  s.tabs.forEach((t, i) => {
    const ico = h('span', { class: 'b-tab-ico' });
    if (t.loading) ico.append(h('span', { class: 'b-spin' }));
    else if (t.icon) ico.append(h('img', { src: t.icon, alt: '' }));
    else ico.append(letter(t.start ? '+' : t.title, 'b-letter'));
    const sound = t.audible || t.muted
      ? h('button', { class: 'b-tab-sound' + (t.muted ? ' is-muted' : ''), type: 'button', title: t.muted ? tr('Включить звук') : tr('Выключить звук'), onclick: (e) => {
        e.stopPropagation();
        cmd({ cmd: 'mute', id: t.id });
      } }, svg(t.muted ? 'muted' : 'sound'))
      : null;
    const el = h('div', {
      class: 'b-tab' + (t.id === s.active ? ' is-on' : '') + (narrow ? ' narrow' : '') + (t.tor ? ' is-tor' : ''),
      title: t.title + (t.url ? '\n' + t.url : ''),
      draggable: 'true',
      onmousedown: (e) => {
        if (e.button === 0) cmd({ cmd: 'activate', id: t.id });
      },
      onauxclick: (e) => {
        if (e.button === 1) cmd({ cmd: 'close', id: t.id });
      },
      ondragstart: (e) => {
        B.drag = t.id;
        e.dataTransfer.effectAllowed = 'move';
      },
      ondragover: (e) => {
        if (B.drag === null) return;
        e.preventDefault();
        el.classList.add('drag-over');
      },
      ondragleave: () => el.classList.remove('drag-over'),
      ondrop: (e) => {
        e.preventDefault();
        el.classList.remove('drag-over');
        if (B.drag !== null && B.drag !== t.id) cmd({ cmd: 'move', id: B.drag, to: i });
        B.drag = null;
      },
      ondragend: () => {
        B.drag = null;
      },
    },
    ico,
    t.tor ? h('span', { class: 'b-tab-tor' }, svg('onion')) : null,
    h('span', { class: 'b-tab-title', text: t.title }),
    sound,
    h('button', { class: 'b-tab-x', type: 'button', title: tr('Закрыть (Ctrl+W)'), onmousedown: (e) => e.stopPropagation(), onclick: () => cmd({ cmd: 'close', id: t.id }) }, svg('x')));
    list.append(el);
  });
}

// ---------- панель адреса ----------

function renderBar() {
  const s = B.state;
  const t = s.tabs.find((x) => x.id === s.active) || {};
  $('b-back').disabled = !(s.canBack || s.backToPage);
  $('b-fwd').disabled = !s.canFwd;
  setIco($('b-reload'), t.loading ? 'stop' : 'reload');
  $('b-reload').title = t.loading ? tr('Остановить') : tr('Обновить (F5)');
  $('b-reload').disabled = !!t.start;
  $('b-home').classList.toggle('is-on', !!t.start);
  const addr = $('b-addr');
  if (document.activeElement !== addr) addr.value = t.start ? '' : t.url || '';
  $('b-mark').disabled = !!t.start;
  $('b-mark').classList.toggle('is-on', s.marked);
  $('b-mark').title = s.marked ? tr('Убрать из закладок (Ctrl+D)') : tr('Добавить в закладки (Ctrl+D)');
  $('b-zoom').hidden = s.zoom === 100 || !!t.start;
  $('b-zoom').textContent = s.zoom + '%';
  $('b-start').hidden = !t.start;
  $('b-error').hidden = !(t.error && !t.start && !t.waitTor);
  if (t.error && !t.start) {
    $('b-error-title').textContent = t.error.code === 'crash' ? tr('Страница упала') : tr('Страница не открылась');
    $('b-error-text').textContent = (t.error.code === 'crash' ? '' : t.error.desc + '\n') + (t.error.url || '');
  }
  renderTor(s, t);
  const name = s.torOnly ? tr('Tor-браузер') : tr('Браузер');
  document.title = t.start ? name : (t.title || name) + ' · ' + name;
}

function renderTor(s, t) {
  const tor = s.tor;
  // Обычный браузер: луковица открывает страницу в Tor-браузере. Tor-браузер: состояние Tor
  // (щелчок ведёт в настройки Tor), а глобус открывает страницу в обычном браузере.
  const btn = $('b-tor');
  btn.hidden = !tor || !tor.supported;
  btn.classList.toggle('is-on', !!s.torOnly);
  btn.innerHTML = '';
  btn.append(svg('onion'));
  if (s.torOnly) {
    let label = tr('Tor подключён');
    if (!tor.installed && !tor.job) label = tr('Tor не скачан');
    else if (tor.job) label = tr('Tor: скачивание');
    else if (tor.phase === 'starting') label = tr('Tor {0}%', tor.boot);
    else if (tor.phase === 'error') label = tr('Tor: ошибка');
    else if (tor.phase === 'off') label = tr('Tor выключен');
    btn.append(h('span', { text: label }));
    btn.title = tr('Состояние Tor. Нажмите, чтобы открыть мосты и настройки Tor');
  } else btn.title = tr('Открыть эту страницу в Tor-браузере (Ctrl+Shift+N: новая вкладка Tor-браузера)');
  $('b-other').hidden = !s.torOnly;
  $('b-newtab').title = s.torOnly ? tr('Новая вкладка (Ctrl+T)') : tr('Новая вкладка (Ctrl+T). Правой кнопкой: Tor-браузер (Ctrl+Shift+N)');
  document.body.classList.toggle('tor-browser', !!s.torOnly);
  $('b-tor-new').hidden = !(t.tor && tor && tor.phase === 'ready' && !t.start);
  document.body.classList.toggle('tor-tab', !!t.tor);
  $('b-error-tor').hidden = !t.tor;
  $('b-error-newnym').hidden = !(t.tor && tor && tor.phase === 'ready');
  const ph = t.tor ? tr('Поиск в DuckDuckGo или адрес сайта') : tr('Поиск в Google или адрес сайта');
  $('b-search').placeholder = ph;
  $('b-addr').placeholder = ph;
  const startBox = $('b-torbox');
  startBox.hidden = !(t.tor && t.start);
  if (!startBox.hidden) {
    startBox.innerHTML = '';
    startBox.append(h('h2', { text: tr('Tor-браузер') }), torBox(tor),
      h('p', { class: 'b-muted b-small', text: tr('Поиск здесь в DuckDuckGo: Google почти всегда просит у Tor капчу. Видео идёт медленнее обычного, обычно 360-480p. Вкладки Tor ничего не запоминают после закрытия студии.') }));
  }
  const wait = $('b-torwait');
  wait.hidden = !t.waitTor;
  if (t.waitTor) {
    $('b-torwait-url').textContent = t.url || '';
    const box = $('b-torwait-box');
    box.innerHTML = '';
    box.append(torBox(tor));
  }
}

// ---------- закладки ----------

// Большие плитки студии: сайт и канал. Не удаляются, задаются в data/config.json.
function renderStudio() {
  const box = $('b-studio');
  box.innerHTML = '';
  for (const x of B.state.studio || []) {
    const ico = h('span', { class: 'b-studio-ico' });
    ico.append(x.icon ? h('img', { src: x.icon, alt: '' }) : letter(x.name, 'b-big-letter'));
    box.append(h('div', {
      class: 'b-studio-card',
      title: x.host,
      tabindex: '0',
      onclick: (e) => cmd({ cmd: 'openStudio', id: x.id, newTab: e.ctrlKey || e.metaKey, background: e.ctrlKey || e.metaKey }),
      onauxclick: (e) => {
        if (e.button === 1) cmd({ cmd: 'openStudio', id: x.id, newTab: true, background: true });
      },
      onkeydown: (e) => {
        if (e.key === 'Enter') cmd({ cmd: 'openStudio', id: x.id });
      },
    }, ico, h('span', { class: 'b-studio-text' }, h('span', { class: 'b-studio-name', text: x.name }), h('span', { class: 'b-mark-host', text: x.sub || x.host }))));
  }
  box.hidden = !box.children.length;
}

function renderMarks() {
  const s = B.state;
  const box = $('b-marks');
  box.innerHTML = '';
  for (const m of s.marks) {
    if (B.editing === m.id) {
      box.append(markForm({ name: m.name, url: m.url, id: m.id }));
      continue;
    }
    const ico = h('span', { class: 'b-mark-ico' });
    ico.append(m.icon ? h('img', { src: m.icon, alt: '' }) : letter(m.name, 'b-big-letter'));
    box.append(h('div', {
      class: 'b-mark',
      title: m.url,
      tabindex: '0',
      onclick: (e) => cmd({ cmd: 'openMark', id: m.id, newTab: e.ctrlKey || e.metaKey, background: e.ctrlKey || e.metaKey }),
      onauxclick: (e) => {
        if (e.button === 1) cmd({ cmd: 'openMark', id: m.id, newTab: true, background: true });
      },
      onkeydown: (e) => {
        if (e.key === 'Enter') cmd({ cmd: 'openMark', id: m.id });
      },
    },
    ico,
    h('span', { class: 'b-mark-name', text: m.name }),
    h('span', { class: 'b-mark-host', text: m.host }),
    h('span', { class: 'b-mark-tools' },
      h('button', { type: 'button', title: tr('Переименовать'), onclick: (e) => {
        e.stopPropagation();
        B.editing = m.id;
        B.adding = false;
        renderMarks();
      } }, svg('pen')),
      h('button', { type: 'button', title: tr('Удалить закладку'), onclick: (e) => {
        e.stopPropagation();
        cmd({ cmd: 'delMark', id: m.id });
      } }, svg('x')))));
  }
  if (B.adding) box.append(markForm({ name: '', url: '' }));
  else {
    box.append(h('div', { class: 'b-mark b-mark-add', tabindex: '0', onclick: () => {
      B.adding = true;
      B.editing = null;
      renderMarks();
    } }, h('span', { class: 'b-mark-ico' }, svg('plus')), h('span', { class: 'b-mark-name', text: tr('Добавить') })));
  }
  $('b-reset').hidden = !s.missingDefaults;
}

function markForm({ id, name, url }) {
  const nameIn = h('input', { placeholder: tr('Название'), maxlength: '40', value: name });
  const urlIn = id ? null : h('input', { placeholder: tr('Адрес, например tiktok.com'), spellcheck: 'false', value: url });
  const done = () => {
    B.editing = null;
    B.adding = false;
    renderMarks();
  };
  const save = async () => {
    if (id) await cmd({ cmd: 'renameMark', id, name: nameIn.value });
    else {
      if (!urlIn.value.trim()) return urlIn.focus();
      const r = await cmd({ cmd: 'addMark', name: nameIn.value, url: urlIn.value });
      if (!r.ok) return;
    }
    done();
  };
  const onKey = (e) => {
    if (e.key === 'Enter') save();
    if (e.key === 'Escape') done();
  };
  nameIn.addEventListener('keydown', onKey);
  if (urlIn) urlIn.addEventListener('keydown', onKey);
  const form = h('div', { class: 'b-mark b-mark-form' },
    nameIn,
    urlIn,
    h('div', { class: 'b-row' },
      h('button', { class: 'b-btn', type: 'button', text: tr('Отмена'), onclick: done }),
      h('button', { class: 'b-btn b-btn-accent', type: 'button', text: tr('Сохранить'), onclick: save })));
  setTimeout(() => (urlIn && !id ? urlIn : nameIn).focus(), 0);
  return form;
}

// ---------- уведомления ----------

function toast(text, file) {
  const el = h('div', { class: 'b-toast' }, h('span', { text }));
  if (file) el.append(h('button', { class: 'b-link', type: 'button', text: tr('Показать в папке'), onclick: () => cmd({ cmd: 'showFile', file }) }));
  const box = $('b-toasts');
  box.prepend(el);
  while (box.children.length > 2) box.lastChild.remove();
  setTimeout(() => el.remove(), 6000);
}

// ---------- события ----------

function render(s) {
  B.state = s;
  renderTabs();
  renderBar();
  renderStudio();
  renderMarks();
}

for (const [id, ico] of [['b-back', 'back'], ['b-fwd', 'fwd'], ['b-reload', 'reload'], ['b-home', 'home'], ['b-mark', 'star'], ['b-newtab', 'plus'], ['b-tor-new', 'shuffle'], ['b-other', 'globe']]) setIco($(id), ico);

$('b-back').addEventListener('click', () => cmd({ cmd: 'back' }));
$('b-fwd').addEventListener('click', () => cmd({ cmd: 'fwd' }));
$('b-reload').addEventListener('click', () => {
  const t = B.state && B.state.tabs.find((x) => x.id === B.state.active);
  cmd({ cmd: t && t.loading ? 'stop' : 'reload' });
});
$('b-home').addEventListener('click', () => cmd({ cmd: 'home' }));
$('b-mark').addEventListener('click', () => cmd({ cmd: 'mark' }));
$('b-newtab').addEventListener('click', () => cmd({ cmd: 'new' }));
$('b-newtab').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!(B.state && B.state.torOnly)) cmd({ cmd: 'torNew' });
});
$('b-zoom').addEventListener('click', () => cmd({ cmd: 'zoom', dir: 0 }));
$('b-reset').addEventListener('click', () => cmd({ cmd: 'resetMarks' }));
$('b-error-retry').addEventListener('click', () => cmd({ cmd: 'reload' }));
$('b-error-newnym').addEventListener('click', () => cmd({ cmd: 'torNewnym' }));
$('b-tor-new').addEventListener('click', () => cmd({ cmd: 'torNewnym' }));
$('b-tor').addEventListener('click', () => cmd({ cmd: B.state && B.state.torOnly ? 'torSettings' : 'other' }));
$('b-other').addEventListener('click', () => cmd({ cmd: 'other' }));
$('b-tabs').addEventListener('dblclick', (e) => {
  if (e.target === $('b-tabs') || e.target === $('b-tab-list')) cmd({ cmd: 'new' });
});

const go = (input, e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  cmd({ cmd: 'go', text });
  input.blur();
};
$('b-addr-form').addEventListener('submit', (e) => go($('b-addr'), e));
$('b-search-form').addEventListener('submit', (e) => {
  go($('b-search'), e);
  $('b-search').value = '';
});
$('b-addr').addEventListener('focus', () => $('b-addr').select());
$('b-addr').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    renderBar();
    $('b-addr').blur();
  }
});

// Горячие клавиши (Ctrl+T, Ctrl+W, F5 и другие) ловит главный процесс до страницы: см. key() в browser.js.

window.twb.onState(render);
window.twb.onToast((t) => toast(t.text, t.file));
window.twb.onTheme(applyBrowserTheme);
// Состояние новой вкладки приходит чуть позже просьбы о фокусе (его копит таймер 30 мс в browser.js),
// поэтому ждём его, иначе фокус ушёл бы в адрес прошлой вкладки.
window.twb.onFocus(() => setTimeout(() => {
  const t = B.state && B.state.tabs.find((x) => x.id === B.state.active);
  const input = t && t.start ? $('b-search') : $('b-addr');
  if (t && t.start) $('b-addr').value = '';
  input.focus();
  input.select();
}, 60));

window.twb.init().then((r) => {
  if (!r.ok) return;
  applyBrowserTheme(r.data);
  render(r.data.state);
  const t = r.data.state.tabs.find((x) => x.id === r.data.state.active);
  if (t && t.start) $('b-search').focus();
});
