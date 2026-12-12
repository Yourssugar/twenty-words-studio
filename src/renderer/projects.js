'use strict';
// Раздел "Проекты": личные наборы текстовых файлов (html, css, js, json, md...).
// Файлы лежат на сервере. Здесь граф файлов: человек сам расставляет их и
// рисует связи. Связи и описания нужны только человеку, в модель уходят
// выбранный файл и его соседи по связям. Проект запускается целиком в
// отдельном окне (см. main/runner.js), снимок проекта можно отправить в тему.

const PJ = {
  list: [],
  loaded: false,
  cache: new Map(), // id проекта -> полный проект с файлами
  cur: null, // открытый проект или снимок: { id, title, kind, net, fileList, links, snap? }
  sel: 0, // id выбранного файла
  draft: null, // { id, body } несохранённый текст в редакторе
  logs: new Map(), // ключ запуска -> строки консоли
  consoleOpen: false,
  running: new Set(), // ключи открытых окон запуска
  pending: null, // что открыть при входе в раздел: { project, file } или { snap }
  menu: null, // открытое меню "..." в шапке
  helpPop: null, // открытая справка "?" на поле
  linkMode: false, // режим "Связать файлы": щелчок по двум файлам
  saveTimer: 0, // автосохранение после паузы в наборе
  refreshMeta: null, // обновить строку под редактором (размер, "не сохранено")
  wide: false, // редактор во всю ширину, поле скрыто
  viewMode: localStorage.getItem('projView') === 'list' ? 'list' : 'graph', // поле со связями или список файлов
  query: '', // поиск в списке файлов
  listIdx: 0, // выделенная стрелками строка списка
};

const PG = {
  canvas: null,
  ctx: null,
  w: 0,
  h: 0,
  dpr: 1,
  view: { x: 0, y: 0, z: 1 },
  drag: null,
  hover: 0,
  mouse: null,
  boxes: new Map(), // id файла -> {x, y, w, h} на экране
  linkFrom: 0, // в режиме связывания: первый выбранный файл
  needFit: false, // подогнать масштаб, как только станет известен размер поля
};

Object.assign(ERRORS, {
  bad_path: tr('Имя файла: буквы, цифры, точка, дефис и _, папки через /. Без пробелов и без точки в начале.'),
  bad_ext: tr('Можно только файлы html, css, js, json, md, txt, svg.'),
  exists: tr('Файл с таким именем уже есть.'),
  not_text: tr('Это не текстовый файл.'),
  too_big: tr('Слишком большой: файл до 256 КБ, весь проект до 4 МБ.'),
  empty: tr('Пусто.'),
  bad_input: tr('Неверные данные.'),
  rate_limited: tr('Слишком часто. Подождите немного.'),
  no_access: tr('Нет доступа к этой комнате.'),
});

const EXT_COLORS = { html: '#e9a23b', htm: '#e9a23b', css: '#4fa3ff', js: '#f0d54a', mjs: '#f0d54a', json: '#3fb68b', md: '#a371f7', txt: '#8b8e98', svg: '#ff7eb6' };
const extOf = (p) => (p.match(/\.([a-z0-9]+)$/i) || ['', ''])[1].toLowerCase();
const baseOf = (p) => p.split('/').pop();
const approxTokens = (s) => Math.round([...s].length / 3) + 4;
const fmtSize = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1).replace('.', ',') + tr(' МБ') : n >= 1024 ? Math.round(n / 1024) + tr(' КБ') : n + tr(' Б'));
const runKey = () => (PJ.cur ? (PJ.cur.snap ? 's' : 'p') + PJ.cur.id : '');
const isOwn = () => PJ.cur && !PJ.cur.snap;
const fileById = (id) => (PJ.cur ? PJ.cur.fileList.find((f) => f.id === id) : null);
const textBytes = (s) => new TextEncoder().encode(s).length;

// "1 файл", "3 файла", "7 файлов".
function filesWord(n) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return tr('{0} файл', n);
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return tr('{0} файла', n);
  return tr('{0} файлов', n);
}

// С какого файла начнётся запуск. Повторяет pickStart из main/runner.js.
function startPath(p) {
  if (!p || !p.fileList) return '';
  const paths = p.fileList.map((f) => f.path);
  if (paths.includes('index.html')) return 'index.html';
  const html = paths.filter((x) => /\.html?$/i.test(x)).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  return html[0] || '';
}

// Язык блока кода -> расширение файла.
function extForLang(lang) {
  const l = (lang || '').toLowerCase();
  const map = { html: 'html', htm: 'html', xml: 'svg', svg: 'svg', css: 'css', js: 'js', javascript: 'js', mjs: 'js', json: 'json', md: 'md', markdown: 'md' };
  return map[l] || (l ? 'txt' : 'md');
}

// ---------- данные ----------

async function pjLoadList() {
  PJ.list = await call(studio.projects.list());
  PJ.loaded = true;
  return PJ.list;
}

async function pjFull(id, fresh) {
  if (!fresh && PJ.cache.has(id)) return PJ.cache.get(id);
  const p = await call(studio.projects.get(id));
  PJ.cache.set(id, p);
  return p;
}

function pjSyncListEntry(p) {
  const i = PJ.list.findIndex((x) => x.id === p.id);
  const entry = { id: p.id, title: p.title, kind: p.kind, net: p.net, origin: p.origin, files: p.fileList ? p.fileList.length : p.files, size: p.fileList ? p.fileList.reduce((n, f) => n + textBytes(f.body), 0) : p.size, updated: Date.now() };
  if (i >= 0) PJ.list[i] = { ...PJ.list[i], ...entry };
  else PJ.list.unshift(entry);
}

// Время с сервера: секунды, миллисекунды или строка ISO.
const msOf = (v) => (typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v || '') || 0);

const draftsId = () => (PJ.list.find((p) => p.kind === 'drafts') || {}).id;

// Сохранить текст в проект как новый файл. Используется и ассистентом.
async function pjSaveAsFile(projectId, { path, ext, body }) {
  const f = await call(studio.projects.addFile(projectId, { path, ext, body }));
  const full = PJ.cache.get(projectId);
  if (full) full.fileList.push(f);
  const e = PJ.list.find((x) => x.id === projectId);
  if (e) e.files = (e.files || 0) + 1;
  if (PJ.cur && PJ.cur.id === projectId && !PJ.cur.snap) drawGraph();
  return f;
}

async function pjSaveToDrafts(ext, body) {
  if (!PJ.loaded) await pjLoadList();
  const id = draftsId();
  if (!id) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  return pjSaveAsFile(id, { ext, body });
}

// Перезаписать существующий файл (из ассистента, "в проект" с тем же именем).
async function pjOverwrite(projectId, file, body) {
  const f = await call(studio.projects.editFile(file.id, { body }));
  Object.assign(file, f);
  if (PJ.cur && PJ.cur.id === projectId && PJ.sel === file.id) {
    PJ.draft = null;
    renderFilePanel();
  }
  return f;
}

// Соседи файла по связям.
function neighborsOf(p, id) {
  const out = [];
  for (const [a, b] of p.links) {
    if (a === id) out.push(b);
    else if (b === id) out.push(a);
  }
  return out;
}

// ---------- вход в раздел ----------

async function openProjects() {
  const want = PJ.pending;
  PJ.pending = null;
  try {
    if (!PJ.loaded) await pjLoadList();
    if (want && want.snap) await openSnap(want.snap);
    else if (want && want.project) await selectProject(want.project, want.file);
    else if (!PJ.cur && PJ.list.length) await selectProject(PJ.list[0].id);
  } catch (err) {
    toast(errText(err.code));
  }
  renderProjects();
  requestAnimationFrame(() => {
    resizeGraph();
    drawGraph();
  });
}

// Открыть раздел на нужном проекте, файле или снимке (из ассистента и из тем).
function openProjectsView({ project, file, snap } = {}) {
  PJ.pending = { project, file, snap };
  if (S.view === 'projects') openProjects();
  else setView('projects');
}

async function selectProject(id, fileId) {
  await flushDraft();
  const p = await pjFull(id, true);
  PJ.cur = p;
  PJ.linkMode = false;
  PG.linkFrom = 0;
  if (typeof questHit === 'function') questHit('project:open');
  PJ.sel = fileId || 0;
  PJ.draft = null;
  PG.needFit = true;
  renderProjects();
}

async function openSnap(id) {
  await flushDraft();
  const sn = await call(studio.projects.snap(id));
  // В снимке у файлов нет своих id: нумеруем по порядку, связи хранятся номерами.
  const files = sn.files.map((f, i) => ({ id: i + 1, path: f.path, body: f.body, descr: f.descr, x: f.x, y: f.y }));
  PJ.linkMode = false;
  PG.linkFrom = 0;
  PJ.cur = { id: sn.id, snap: true, title: sn.title, owner: sn.owner, created: sn.created, fileList: files, links: sn.links.map(([a, b]) => [a + 1, b + 1]), net: false };
  PJ.sel = 0;
  PJ.draft = null;
  PG.needFit = true;
  renderProjects();
}

// ---------- отрисовка раздела ----------

function renderProjects() {
  renderProjectList();
  renderProjectHead();
  renderFilePanel();
  renderConsole();
  renderStageTools();
  drawGraph();
}

// Справка: одна и та же в пустой правой панели и в окошке "?" на поле.
function helpList() {
  return h('ul', { class: 'muted small' },
    h('li', { text: tr('Двойной щелчок по пустому месту: новый файл.') }),
    h('li', { text: tr('Перетаскивайте файлы, расставляйте как удобно.') }),
    h('li', { text: tr('Связать два файла: кнопка "Связать файлы" и щелчок по обоим. Или Shift + перетащить с файла на файл. Ещё раз: связь убирается.') }),
    h('li', { text: tr('Колесо мыши: масштаб, перетаскивание фона: сдвиг. "Показать всё" возвращает все файлы на экран.') }),
    h('li', { text: tr('Связи и описания видите только вы. В модель уходит выбранный файл и его соседи по связям.') }),
    h('li', { text: tr('Запуск открывает проект в отдельном окне, с index.html.') }),
    h('li', { text: tr('Текст сохраняется сам через пару секунд после того, как вы перестали печатать. Ctrl+S: сразу.') }),
    h('li', { text: tr('Схема и список: Ctrl+P открывает список файлов с поиском, стрелки и Enter открывают файл.') }),
    h('li', { text: tr('Слева у редактора номера строк: по ним удобно сверять ошибки из консоли.') }),
  );
}

// Кнопки и подсказка поверх поля.
function renderStageTools() {
  const p = PJ.cur;
  const has = !!(p && p.fileList.length);
  const graph = PJ.viewMode !== 'list';
  $('proj-stage-tools').hidden = !p;
  $('proj-topleft').hidden = !p;
  for (const b of document.querySelectorAll('[data-pview]')) b.classList.toggle('is-on', b.dataset.pview === PJ.viewMode);
  const linkBtn = $('proj-link-btn');
  linkBtn.hidden = !isOwn() || !p || p.fileList.length < 2 || !graph;
  linkBtn.classList.toggle('is-on', PJ.linkMode);
  linkBtn.textContent = PJ.linkMode ? tr('Готово') : tr('Связать файлы');
  const hint = $('proj-hint');
  hint.hidden = !has;
  if (!has) return;
  if (!graph) {
    hint.classList.remove('is-active');
    hint.textContent = tr('Стрелки: выбрать, Enter: открыть, Esc: очистить');
    return;
  }
  hint.classList.toggle('is-active', PJ.linkMode);
  if (p.snap) hint.textContent = tr('Щёлкните файл, чтобы прочитать его. Колесо мыши: масштаб.');
  else if (PJ.linkMode && !PG.linkFrom) hint.textContent = tr('Связывание: щёлкните первый файл. Esc: выйти.');
  else if (PJ.linkMode) hint.textContent = tr('Теперь второй файл. Если связь уже есть, она уберётся.');
  else hint.textContent = tr('Двойной щелчок: новый файл · Shift + тянуть: связь · Колесо: масштаб');
}

function setLinkMode(on) {
  PJ.linkMode = on && isOwn();
  PG.linkFrom = 0;
  renderStageTools();
  drawGraph();
}

function toggleHelpPop() {
  if (PJ.helpPop) {
    closeHelpPop();
    return;
  }
  const pop = h('div', { class: 'proj-help-pop', role: 'dialog' },
    h('div', { class: 'side-title', text: tr('Как работать') }),
    helpList(),
  );
  $('proj-stage-tools').append(pop);
  PJ.helpPop = pop;
  document.addEventListener('mousedown', onHelpOutside);
}

function closeHelpPop() {
  if (!PJ.helpPop) return;
  PJ.helpPop.remove();
  PJ.helpPop = null;
  document.removeEventListener('mousedown', onHelpOutside);
}

function onHelpOutside(e) {
  if (PJ.helpPop && !$('proj-stage-tools').contains(e.target)) closeHelpPop();
}

// ---------- список файлов ----------

function setViewMode(mode) {
  PJ.viewMode = mode === 'list' ? 'list' : 'graph';
  localStorage.setItem('projView', PJ.viewMode);
  if (PJ.viewMode === 'list') {
    PJ.linkMode = false;
    PG.linkFrom = 0;
    $('proj-tip').hidden = true;
  }
  renderStageTools();
  drawGraph();
}

// Строки списка: папки с файлами деревом, при поиске плоский список совпадений.
function fileRows(p, q) {
  if (q) {
    return p.fileList
      .filter((f) => f.path.toLowerCase().includes(q) || (f.descr || '').toLowerCase().includes(q))
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((f) => ({ f, depth: 0, flat: true }));
  }
  const root = { dirs: new Map(), files: [] };
  for (const f of p.fileList) {
    const parts = f.path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    node.files.push(f);
  }
  const rows = [];
  const walk = (node, depth) => {
    for (const name of [...node.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
      rows.push({ dir: name, depth });
      walk(node.dirs.get(name), depth + 1);
    }
    for (const f of node.files.sort((a, b) => baseOf(a.path).localeCompare(baseOf(b.path)))) rows.push({ f, depth });
  };
  walk(root, 0);
  return rows;
}

function renderTree() {
  const box = $('proj-tree');
  const p = PJ.cur;
  if (!p) return;
  const top = box.scrollTop;
  box.innerHTML = '';
  const q = PJ.query.trim().toLowerCase();
  const rows = fileRows(p, q);
  const files = rows.filter((r) => r.f);
  if (!p.fileList.length) box.append(h('div', { class: 'proj-tree-empty', text: tr('Файлов пока нет.') }));
  else if (!files.length) box.append(h('div', { class: 'proj-tree-empty', text: tr('Ничего не нашлось.') }));
  PJ.listIdx = Math.max(0, Math.min(PJ.listIdx, files.length - 1));
  const start = startPath(p);
  let i = 0;
  for (const r of rows) {
    const pad = 'padding-left:' + (10 + r.depth * 18) + 'px';
    if (r.dir) {
      box.append(h('div', { class: 'proj-folder', style: pad, text: r.dir + '/' }));
      continue;
    }
    const f = r.f;
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '';
    const hl = q && i === PJ.listIdx;
    i++;
    box.append(h('button', { class: 'proj-row' + (f.id === PJ.sel ? ' is-on' : '') + (hl ? ' is-hl' : ''), type: 'button', style: pad, title: f.path, onclick: () => selectFile(f.id) },
      h('span', { class: 'proj-ext', style: '--ext:' + (EXT_COLORS[extOf(f.path)] || '#8b8e98'), text: extOf(f.path) || 'txt' }),
      h('span', { class: 'proj-row-name', text: baseOf(f.path) }),
      r.flat && dir ? h('span', { class: 'proj-row-dir', text: dir }) : null,
      f.path === start ? h('span', { class: 'tag tag-accent', text: tr('старт') }) : null,
      isDirty(f.id) ? h('span', { class: 'proj-dirty', title: tr('Есть несохранённые правки') }) : null,
      h('span', { class: 'proj-row-descr', text: f.descr || '' }),
      h('span', { class: 'proj-row-size', text: fmtSize(textBytes(isDirty(f.id) ? PJ.draft.body : f.body)) }),
    ));
  }
  box.scrollTop = top;
  const hlRow = box.querySelector('.is-hl');
  if (hlRow) hlRow.scrollIntoView({ block: 'nearest' });
}

function listFiles() {
  return PJ.cur ? fileRows(PJ.cur, PJ.query.trim().toLowerCase()).filter((r) => r.f).map((r) => r.f) : [];
}

$('proj-search').addEventListener('input', (e) => {
  PJ.query = e.target.value;
  PJ.listIdx = 0;
  renderTree();
});
$('proj-search').addEventListener('keydown', (e) => {
  const files = listFiles();
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!PJ.query.trim()) {
      // без поиска стрелки ходят по файлам, начиная с открытого
      const cur = files.findIndex((f) => f.id === PJ.sel);
      const next = files[Math.max(0, Math.min(files.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) selectFile(next.id);
      return;
    }
    PJ.listIdx = Math.max(0, Math.min(files.length - 1, PJ.listIdx + (e.key === 'ArrowDown' ? 1 : -1)));
    renderTree();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const f = PJ.query.trim() ? files[PJ.listIdx] : null;
    if (f) selectFile(f.id);
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    if (PJ.query) {
      PJ.query = '';
      e.target.value = '';
      renderTree();
    } else e.target.blur();
  }
});
for (const b of document.querySelectorAll('[data-pview]')) b.addEventListener('click', () => setViewMode(b.dataset.pview));
// Ctrl+P в разделе: список файлов и поиск, как в редакторах кода.
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.code !== 'KeyP' || S.view !== 'projects' || !PJ.cur || !$('modal').hidden) return;
  e.preventDefault();
  if (PJ.wide) {
    PJ.wide = false;
    renderFilePanel();
  }
  setViewMode('list');
  const input = $('proj-search');
  input.focus();
  input.select();
});

$('proj-link-btn').addEventListener('click', () => setLinkMode(!PJ.linkMode));
$('proj-help-btn').addEventListener('click', toggleHelpPop);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || S.view !== 'projects' || !$('modal').hidden) return;
  if (PJ.helpPop) closeHelpPop();
  else if (PJ.linkMode) setLinkMode(false);
});

function renderProjectList() {
  const box = $('proj-list');
  box.innerHTML = '';
  for (const p of PJ.list) {
    const on = PJ.cur && !PJ.cur.snap && PJ.cur.id === p.id;
    const when = msOf(p.updated) ? ' · ' + dayLabel(msOf(p.updated)) : '';
    box.append(h('button', { class: 'item proj-item' + (on ? ' is-on' : ''), onclick: () => selectProject(p.id).catch((e) => toast(errText(e.code))) },
      h('span', { class: 'proj-item-top' },
        h('span', { class: 'item-name', text: p.title }),
        p.kind === 'drafts' ? h('span', { class: 'tag', text: tr('черновики'), title: tr('Сюда попадает всё, что вы сохраняете из ответов ассистента') }) : p.net ? h('span', { class: 'tag', text: tr('интернет'), title: tr('Запущенный проект может ходить в интернет') }) : null,
      ),
      h('span', { class: 'muted small', text: filesWord(p.files || 0) + when }),
    ));
  }
  if (PJ.cur && PJ.cur.snap) {
    box.append(h('div', { class: 'side-group', text: tr('Открыт снимок') }),
      h('button', { class: 'item is-on' }, h('span', { class: 'item-name', text: PJ.cur.title }), h('span', { class: 'tag', text: tr('снимок') })));
  }
}

function renderProjectHead() {
  closeMoreMenu();
  const p = PJ.cur;
  $('proj-title').textContent = p ? p.title : tr('Проекты');
  const sub = $('proj-sub');
  const tools = $('proj-tools');
  tools.innerHTML = '';
  if (!p) {
    sub.textContent = tr('Создайте проект слева.');
    return;
  }
  const size = p.fileList.reduce((n, f) => n + textBytes(f.body), 0);
  const start = startPath(p);
  const startNote = p.fileList.length && (start || p.kind !== 'drafts') ? (start ? tr(' · запуск с {0}', start) : tr(' · нет html-файла, запускать нечего')) : '';
  if (p.snap) {
    const u = S.users.get(p.owner);
    sub.textContent = tr('Снимок от ') + (u ? u.name : tr('участника')) + ', ' + dayLabel(p.created) + ' ' + timeOf(p.created) + ' · ' + filesWord(p.fileList.length) + tr(' · только чтение, запуск без интернета') + startNote;
  } else {
    sub.textContent = filesWord(p.fileList.length) + ' · ' + fmtSize(size) + startNote + (p.kind === 'drafts' ? tr(' · сюда попадает всё, что вы сохраняете из ответов ассистента') : '');
  }
  const running = PJ.running.has(runKey());
  const runBtn = h('button', { class: 'btn btn-accent btn-s', type: 'button', text: running ? tr('Перезапустить') : tr('Запустить'), title: start ? tr('Открыть проект как сайт в отдельном окне. F5 в окне: перезапуск, F12: инструменты разработчика') : tr('Запускать нечего: добавьте index.html'), onclick: runCurrent });
  runBtn.disabled = !start;
  if (p.snap) {
    tools.append(
      runBtn,
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Взять себе'), title: tr('Личная копия: можно править и дорабатывать'), onclick: takeSnap }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Закрыть снимок'), onclick: () => { PJ.cur = null; openProjects(); } }),
    );
    return;
  }
  const net = h('button', { class: 'btn btn-s proj-net' + (p.net ? ' is-on' : ''), type: 'button', 'aria-pressed': p.net ? 'true' : 'false', text: p.net ? tr('Интернет: вкл') : tr('Интернет: выкл'), title: tr('Разрешить запущенному проекту ходить в интернет (CDN, внешние API). Сервер студии закрыт всегда.'), onclick: toggleNet });
  const more = p.kind !== 'drafts'
    ? h('div', { class: 'proj-more' }, h('button', { class: 'btn btn-s', type: 'button', text: '...', title: tr('Переименовать или удалить проект'), 'aria-haspopup': 'menu', onclick: (e) => toggleMoreMenu(e.currentTarget) }))
    : null;
  // append() печатает null как текст: пустые кнопки отсекаем.
  tools.append(...[
    runBtn,
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Новый файл'), onclick: () => newFile() }),
    net,
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Поделиться'), title: tr('Отправить снимок проекта в тему или общую комнату'), onclick: () => shareProject() }),
    more,
  ].filter(Boolean));
}

// Меню "..." в шапке: редкие действия с проектом.
function toggleMoreMenu(anchor) {
  if (PJ.menu) {
    closeMoreMenu();
    return;
  }
  const menu = h('div', { class: 'proj-menu', role: 'menu' },
    h('button', { type: 'button', role: 'menuitem', text: tr('Переименовать проект'), onclick: () => { closeMoreMenu(); renameProject(); } }),
    h('button', { type: 'button', role: 'menuitem', class: 'is-danger', text: tr('Удалить проект'), onclick: () => { closeMoreMenu(); deleteProject(); } }),
  );
  anchor.parentElement.append(menu);
  PJ.menu = menu;
  document.addEventListener('mousedown', onMenuOutside);
  document.addEventListener('keydown', onMenuKey);
}

function closeMoreMenu() {
  if (!PJ.menu) return;
  PJ.menu.remove();
  PJ.menu = null;
  document.removeEventListener('mousedown', onMenuOutside);
  document.removeEventListener('keydown', onMenuKey);
}

function onMenuOutside(e) {
  if (PJ.menu && !PJ.menu.parentElement.contains(e.target)) closeMoreMenu();
}

function onMenuKey(e) {
  if (e.key === 'Escape') closeMoreMenu();
}

// ---------- редактор файла ----------

function renderFilePanel() {
  const box = $('proj-file');
  const p = PJ.cur;
  box.innerHTML = '';
  if (!p) {
    PJ.wide = false;
    applyWide();
    box.append(h('div', { class: 'proj-help muted small', text: tr('Проект: личный набор текстовых файлов. Картинки и звук сюда не входят.') }));
    return;
  }
  const f = fileById(PJ.sel);
  if (!f) PJ.wide = false;
  applyWide();
  if (!f) {
    box.append(h('div', { class: 'proj-help' },
      h('div', { class: 'side-title', text: p.snap ? tr('Снимок проекта') : tr('Как работать') }),
      p.snap
        ? h('p', { class: 'muted small', text: tr('Нажмите на файл, чтобы прочитать. Чтобы править, возьмите копию себе: в ней можно включить интернет и менять что угодно.') })
        : helpList(),
    ));
    return;
  }
  const own = isOwn();
  const body = PJ.draft && PJ.draft.id === f.id ? PJ.draft.body : f.body;
  const path = h('input', { class: 'mono', value: f.path, maxlength: '120', spellcheck: 'false', title: tr('Имя файла. Enter: переименовать, Esc: отменить') });
  path.readOnly = !own;
  const descr = h('input', { value: f.descr || '', maxlength: '300', placeholder: own ? tr('Описание для себя, в модель не уходит') : '' });
  descr.readOnly = !own;
  const ta = h('textarea', { class: 'proj-code', spellcheck: 'false', wrap: 'off' });
  ta.value = body;
  ta.readOnly = !own;
  // номера строк: строки не переносятся, поэтому одна строка текста = одна строка номеров
  const gutter = h('div', { class: 'proj-gutter', 'aria-hidden': 'true' });
  let lineCount = 0;
  const updateGutter = () => {
    const n = ta.value.split('\n').length;
    if (n === lineCount) return;
    lineCount = n;
    gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
    gutter.scrollTop = ta.scrollTop;
  };
  updateGutter();
  ta.addEventListener('scroll', () => {
    gutter.scrollTop = ta.scrollTop;
  });
  const meta = h('div', { class: 'muted small' });
  const dirtyDot = h('span', { class: 'proj-dirty', title: tr('Есть несохранённые правки') });
  const updateMeta = () => {
    const v = ta.value;
    const dirty = isDirty(f.id);
    meta.textContent = fmtSize(textBytes(v)) + (dirty ? tr(' · не сохранено') : '');
    dirtyDot.hidden = !dirty;
  };
  updateMeta();
  PJ.refreshMeta = updateMeta;
  if (own) {
    ta.addEventListener('input', () => {
      const was = isDirty(f.id);
      PJ.draft = { id: f.id, body: ta.value };
      updateMeta();
      if (was !== isDirty(f.id)) drawGraph();
      scheduleAutosave();
      updateGutter();
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        saveFile();
      } else if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
        ta.dispatchEvent(new Event('input'));
      }
    });
    let renaming = false;
    path.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        renaming = true;
        renameFile(f, path.value);
      } else if (e.key === 'Escape') path.value = f.path;
    });
    // Ушли из поля, не нажав Enter: переименовываем только после вопроса.
    path.addEventListener('blur', async () => {
      const next = path.value.trim();
      if (renaming || !next || next === f.path) {
        if (!next) path.value = f.path;
        return;
      }
      const ok = await modal({ title: tr('Переименовать файл?'), body: tr('{0} станет {1}.', f.path, next), ok: tr('Переименовать') });
      if (ok) renameFile(f, next);
      else path.value = f.path;
    });
    descr.addEventListener('change', async () => {
      try {
        Object.assign(f, await call(studio.projects.editFile(f.id, { descr: descr.value })));
        drawGraph();
      } catch (err) {
        toast(errText(err.code));
      }
    });
  }
  const neigh = neighborsOf(p, f.id).map(fileById).filter(Boolean);
  const links = h('div', { class: 'proj-links' },
    h('span', { class: 'muted small', text: neigh.length ? tr('В чат уйдут вместе с этим файлом:') : tr('Связей нет: в чат уйдёт только этот файл') }),
    ...neigh.map((n) => h('span', { class: 'chip' }, h('span', { text: n.path, title: n.descr || '' }),
      own ? h('button', { class: 'chip-x', type: 'button', title: tr('Убрать связь'), text: 'x', onclick: () => toggleLink(f.id, n.id) }) : null)),
  );
  if (own) {
    const others = p.fileList.filter((x) => x.id !== f.id && !neigh.includes(x));
    if (others.length) {
      const sel = h('select', { class: 'proj-link-sel' }, h('option', { value: '', text: tr('связать с...') }), ...others.map((x) => h('option', { value: String(x.id), text: x.path })));
      sel.addEventListener('change', () => sel.value && toggleLink(f.id, Number(sel.value)));
      links.append(sel);
    }
  }
  box.append(
    h('div', { class: 'proj-file-head' },
      h('span', { class: 'proj-ext', style: '--ext:' + (EXT_COLORS[extOf(f.path)] || '#8b8e98'), text: extOf(f.path) || 'txt' }),
      path,
      dirtyDot,
      h('button', { class: 'btn btn-s', type: 'button', text: PJ.wide ? tr('Свернуть') : tr('Развернуть'), title: PJ.wide ? tr('Вернуть поле с файлами') : tr('Редактор во всю ширину'), onclick: () => { PJ.wide = !PJ.wide; renderFilePanel(); } }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Закрыть'), onclick: () => selectFile(0) }),
    ),
    own || f.descr ? descr : null,
    links,
    h('div', { class: 'proj-code-wrap' }, gutter, ta),
    meta,
    h('div', { class: 'row gap-s proj-file-foot' },
      own ? h('button', { class: 'btn btn-s', type: 'button', text: tr('В чат'), title: tr('Приложить к сообщению ассистенту этот файл и его соседей по связям') + tr(', около {0} токенов', fmtTokens([f, ...neigh].reduce((n, x) => n + approxTokens(x.id === f.id ? body : x.body), 0))), onclick: () => sendToChat(f) }) : null,
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Копировать'), onclick: async () => { await call(studio.app.copy(ta.value)); toast(tr('Скопировано')); } }),
      own ? h('button', { class: 'btn btn-s btn-danger-ghost', type: 'button', text: tr('Удалить'), onclick: () => deleteFile(f) }) : null,
      h('div', { class: 'grow' }),
      own ? h('button', { class: 'btn btn-accent btn-s', type: 'button', text: tr('Сохранить'), title: 'Ctrl+S', onclick: saveFile }) : null,
    ),
  );
}

// Редактор во всю ширину: поле и разделитель прячутся.
function applyWide() {
  document.querySelector('.view-proj .proj-body').classList.toggle('is-wide', PJ.wide);
}

const isDirty = (id) => !!(PJ.draft && PJ.draft.id === id && (fileById(id) || {}).body !== PJ.draft.body);

function scheduleAutosave() {
  clearTimeout(PJ.saveTimer);
  PJ.saveTimer = setTimeout(autosave, 1500);
}

// Тихое сохранение после паузы: без всплывающих сообщений, только точка гаснет.
async function autosave() {
  PJ.saveTimer = 0;
  if (!PJ.draft || !isOwn()) return;
  if (await flushDraft()) {
    if (PJ.refreshMeta) PJ.refreshMeta();
    renderProjectHead();
    renderProjectList();
    drawGraph();
  }
}

async function selectFile(id) {
  await flushDraft();
  PJ.sel = id;
  renderFilePanel();
  drawGraph();
}

// Несохранённый текст сохраняем молча при смене файла, проекта и перед запуском.
async function flushDraft() {
  if (!PJ.draft || !isOwn()) return true;
  const d = PJ.draft;
  const f = fileById(d.id);
  if (!f || f.body === d.body) {
    PJ.draft = null;
    return true;
  }
  try {
    Object.assign(f, await call(studio.projects.editFile(f.id, { body: d.body })));
    // Пока шло сохранение, могли допечатать: тогда черновик остаётся.
    if (PJ.draft === d) PJ.draft = null;
    pjSyncListEntry(PJ.cur);
    return true;
  } catch (err) {
    toast(errText(err.code));
    return false;
  }
}

async function saveFile() {
  clearTimeout(PJ.saveTimer);
  if (!PJ.draft) {
    toast(tr('Сохранено'));
    return;
  }
  if (await flushDraft()) {
    toast(tr('Сохранено'));
    if (PJ.refreshMeta) PJ.refreshMeta();
    renderProjectHead();
    drawGraph();
  }
}

async function renameFile(f, value) {
  const next = value.trim();
  if (!next || next === f.path) return;
  try {
    Object.assign(f, await call(studio.projects.editFile(f.id, { path: next })));
    renderFilePanel();
    drawGraph();
  } catch (err) {
    toast(errText(err.code));
    renderFilePanel();
  }
}

async function deleteFile(f) {
  if (!(await modal({ title: tr('Удалить файл?'), body: f.path + tr(' удалится из проекта вместе со связями. Снимки, уже отправленные в темы, не изменятся.'), ok: tr('Удалить'), danger: true }))) return;
  try {
    await call(studio.projects.deleteFile(f.id));
    const p = PJ.cur;
    p.fileList = p.fileList.filter((x) => x.id !== f.id);
    p.links = p.links.filter(([a, b]) => a !== f.id && b !== f.id);
    if (PJ.draft && PJ.draft.id === f.id) PJ.draft = null;
    PJ.sel = 0;
    pjSyncListEntry(p);
    renderProjects();
  } catch (err) {
    toast(errText(err.code));
  }
}

async function newFile(x, y) {
  if (!isOwn()) return;
  const name = h('input', { class: 'mono', placeholder: 'index.html, style.css, js/app.js', maxlength: '120', spellcheck: 'false' });
  const hasIndex = PJ.cur.fileList.some((f) => f.path === 'index.html');
  name.value = hasIndex ? '' : 'index.html';
  const body = h('div', {},
    h('label', { class: 'field' }, h('span', { text: tr('Имя файла') }), name),
    h('p', { class: 'muted small', text: tr('Можно html, css, js, json, md, txt, svg. Папки через /, например css/style.css.') }),
  );
  setTimeout(() => name.select(), 30);
  if (!(await modal({ title: tr('Новый файл'), body, ok: tr('Создать') }))) return;
  if (x === undefined) [x, y] = freeSpot();
  try {
    const f = await call(studio.projects.addFile(PJ.cur.id, { path: name.value, body: '', x, y }));
    PJ.cur.fileList.push(f);
    pjSyncListEntry(PJ.cur);
    await selectFile(f.id);
    renderProjects();
    setTimeout(() => document.querySelector('#proj-file .proj-code')?.focus(), 30);
  } catch (err) {
    toast(errText(err.code));
  }
}

async function toggleLink(a, b) {
  const p = PJ.cur;
  if (!isOwn() || a === b) return;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const i = p.links.findIndex(([x, y]) => x === lo && y === hi);
  try {
    await call(studio.projects.link(p.id, lo, hi, i < 0));
    if (i < 0) p.links.push([lo, hi]);
    else p.links.splice(i, 1);
    renderFilePanel();
    drawGraph();
  } catch (err) {
    toast(errText(err.code));
  }
}

// ---------- проект целиком ----------

// Заготовка "Сайт": три файла, уже связанные, чтобы сразу было видно, как устроен проект.
function siteTemplate(title) {
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const name = esc(title.trim() || tr('Мой сайт'));
  return [
    { path: 'index.html', x: 0, y: 0, body: '<!doctype html>\n<html lang="' + (LANG === 'en' ? 'en' : 'ru') + '">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>' + name + '</title>\n  <link rel="stylesheet" href="style.css">\n</head>\n<body>\n  <h1>' + name + '</h1>\n  <p>' + esc(tr('Правьте файлы справа и нажимайте "Запустить".')) + '</p>\n  <button id="hello">' + esc(tr('Нажми меня')) + '</button>\n  <script src="script.js"></script>\n</body>\n</html>\n' },
    { path: 'style.css', x: -200, y: 110, body: 'body {\n  margin: 0;\n  padding: 40px;\n  font-family: system-ui, sans-serif;\n  background: #15171c;\n  color: #e8e6e1;\n}\n\nbutton {\n  padding: 8px 16px;\n  font-size: 16px;\n  cursor: pointer;\n}\n' },
    { path: 'script.js', x: 200, y: 110, body: "document.getElementById('hello').addEventListener('click', () => {\n  console.log('" + tr('Кнопку нажали').replace(/'/g, "\\'") + "');\n});\n" },
  ];
}

async function newProject() {
  const title = h('input', { maxlength: '60', placeholder: tr('Например: Лендинг мастерской') });
  let kind = 'site';
  const seg = h('div', { class: 'seg proj-kind' });
  const segBtn = (id, label) => h('button', { type: 'button', class: 'seg-btn' + (kind === id ? ' is-on' : ''), text: label, onclick: (e) => {
    kind = id;
    for (const b of seg.children) b.classList.toggle('is-on', b === e.currentTarget);
    note.textContent = kind === 'site' ? tr('Три файла: index.html, style.css и script.js, уже связаны и запускаются.') : tr('Без файлов, начнёте с чистого поля.');
  } });
  seg.append(segBtn('site', tr('Сайт')), segBtn('empty', tr('Пустой')));
  const note = h('p', { class: 'muted small', text: tr('Три файла: index.html, style.css и script.js, уже связаны и запускаются.') });
  setTimeout(() => title.focus(), 30);
  const body = h('div', {}, h('label', { class: 'field' }, h('span', { text: tr('Название') }), title), seg, note);
  if (!(await modal({ title: tr('Новый проект'), body, ok: tr('Создать') }))) return;
  try {
    const p = await call(studio.projects.create(title.value));
    PJ.list.splice(1, 0, p);
    if (kind === 'site') {
      const ids = [];
      for (const f of siteTemplate(p.title || title.value)) ids.push((await call(studio.projects.addFile(p.id, f))).id);
      await call(studio.projects.link(p.id, Math.min(ids[0], ids[1]), Math.max(ids[0], ids[1]), true));
      await call(studio.projects.link(p.id, Math.min(ids[0], ids[2]), Math.max(ids[0], ids[2]), true));
    }
    await selectProject(p.id);
    pjSyncListEntry(PJ.cur);
    renderProjectList();
  } catch (err) {
    toast(errText(err.code));
  }
}

async function renameProject() {
  const title = h('input', { maxlength: '60' });
  title.value = PJ.cur.title;
  setTimeout(() => title.select(), 30);
  if (!(await modal({ title: tr('Название проекта'), body: title, ok: tr('Сохранить') }))) return;
  try {
    const p = await call(studio.projects.update(PJ.cur.id, { title: title.value }));
    PJ.cur.title = p.title;
    pjSyncListEntry(PJ.cur);
    renderProjects();
  } catch (err) {
    toast(errText(err.code));
  }
}

async function deleteProject() {
  const p = PJ.cur;
  if (!(await modal({ title: tr('Удалить проект?'), body: '"' + p.title + tr('" и все его файлы удалятся. Снимки, уже отправленные в темы, останутся.'), ok: tr('Удалить'), danger: true }))) return;
  try {
    await call(studio.projects.remove(p.id));
    PJ.list = PJ.list.filter((x) => x.id !== p.id);
    PJ.cache.delete(p.id);
    PJ.cur = null;
    PJ.draft = null;
    openProjects();
  } catch (err) {
    toast(errText(err.code));
  }
}

async function toggleNet() {
  try {
    const p = await call(studio.projects.update(PJ.cur.id, { net: !PJ.cur.net }));
    PJ.cur.net = p.net;
    pjSyncListEntry(PJ.cur);
    renderProjectList();
    renderProjectHead();
    toast(p.net ? tr('Интернет для запуска включён. Применится при следующем запуске.') : tr('Интернет для запуска выключен.'));
  } catch (err) {
    toast(errText(err.code));
  }
}

async function runCurrent() {
  const p = PJ.cur;
  if (!p) return;
  if (!p.fileList.length) {
    toast(tr('В проекте нет файлов.'));
    return;
  }
  if (!(await flushDraft())) return;
  const key = runKey();
  PJ.logs.set(key, []);
  try {
    const r = await call(p.snap ? studio.projects.runSnap(p.id) : studio.projects.run(p.id));
    PJ.running.add(key);
    if (!r.start) toast(tr('В проекте нет html-файла: добавьте index.html.'));
    renderProjectHead();
    renderConsole();
  } catch (err) {
    toast(errText(err.code));
  }
}

async function takeSnap() {
  try {
    const p = await call(studio.projects.copySnap(PJ.cur.id));
    PJ.list.splice(1, 0, p);
    toast(tr('Копия "') + p.title + tr('" у вас в проектах'));
    await selectProject(p.id);
  } catch (err) {
    toast(errText(err.code));
  }
}

// Куда отправить снимок: темы с главной и общие комнаты.
async function pickRoom() {
  let cards = typeof B !== 'undefined' && B.loaded ? [...B.cards.values()] : null;
  if (!cards) {
    try {
      cards = (await call(studio.board.get())).cards;
    } catch {
      cards = [];
    }
  }
  cards.sort((a, b) => (b.last || b.updated || 0) - (a.last || a.updated || 0));
  const sel = h('select', {},
    ...cards.map((c) => h('option', { value: 'card:' + c.id, text: tr('Тема: ') + c.title })),
    h('option', { value: 'work', text: tr('Рабочая зона') }),
    h('option', { value: 'free', text: tr('Свободные темы') }),
  );
  return sel;
}

async function shareProject(room) {
  if (!(await flushDraft())) return;
  const p = PJ.cur;
  if (!p.fileList.length) {
    toast(tr('В проекте нет файлов.'));
    return;
  }
  const sel = room ? null : await pickRoom();
  const text = h('input', { maxlength: '300', placeholder: tr('Пара слов к снимку (можно пусто)') });
  const body = h('div', {},
    h('p', { class: 'muted small', text: tr('В тему уйдёт снимок: проект как он есть сейчас. Ваши правки после этого в снимке не появятся. Другие смогут открыть его, запустить без сети и взять себе копию.') }),
    sel ? h('label', { class: 'field' }, h('span', { text: tr('Куда') }), sel) : null,
    h('label', { class: 'field' }, h('span', { text: tr('Сообщение') }), text),
  );
  if (!(await modal({ title: tr('Снимок "') + p.title + '"', body, ok: tr('Отправить') }))) return;
  try {
    await call(studio.projects.share(p.id, room || sel.value, text.value));
    toast(tr('Снимок отправлен'));
  } catch (err) {
    toast(errText(err.code));
  }
}

// Из обсуждения темы: выбрать свой проект и отправить снимок сюда.
async function shareProjectTo(room) {
  try {
    if (!PJ.loaded) await pjLoadList();
  } catch (err) {
    toast(errText(err.code));
    return;
  }
  const own = PJ.list.filter((p) => (p.files || 0) > 0);
  if (!own.length) {
    toast(tr('Нет проектов с файлами. Создайте проект в разделе "Проекты".'));
    return;
  }
  const sel = h('select', {}, ...own.map((p) => h('option', { value: String(p.id), text: p.title + ' (' + p.files + ')' })));
  const text = h('input', { maxlength: '300', placeholder: tr('Пара слов к снимку (можно пусто)') });
  const body = h('div', {},
    h('p', { class: 'muted small', text: tr('Уйдёт снимок проекта как он есть сейчас. Остальные смогут открыть, запустить без сети и взять себе копию.') }),
    h('label', { class: 'field' }, h('span', { text: tr('Проект') }), sel),
    h('label', { class: 'field' }, h('span', { text: tr('Сообщение') }), text),
  );
  if (!(await modal({ title: tr('Прикрепить проект'), body, ok: tr('Отправить') }))) return;
  try {
    await call(studio.projects.share(Number(sel.value), room, text.value));
  } catch (err) {
    toast(errText(err.code));
  }
}

// Карточка снимка в сообщении (чат и обсуждения тем).
function snapCard(s) {
  return h('div', { class: 'snap-card' },
    h('span', { class: 'proj-ext', style: '--ext:var(--accent)', text: tr('проект') }),
    h('div', { class: 'grow' }, h('div', { class: 'snap-title', text: s.title }), h('div', { class: 'muted small', text: filesWord(s.files) + tr(', снимок') })),
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Открыть'), onclick: () => openProjectsView({ snap: s.id }) }),
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Запустить'), title: tr('Без интернета, в отдельном окне'), onclick: async () => {
      try {
        await call(studio.projects.runSnap(s.id));
        PJ.running.add('s' + s.id);
      } catch (err) {
        toast(errText(err.code));
      }
    } }),
  );
}

// В ассистент: файл и его соседи по связям.
async function sendToChat(f) {
  if (!(await flushDraft())) return;
  const p = PJ.cur;
  const list = [f, ...neighborsOf(p, f.id).map(fileById).filter(Boolean)];
  if (typeof aiAttachFiles === 'function') aiAttachFiles(list.map((x) => ({ id: x.id, title: p.title + '/' + x.path, body: x.body })));
  setView('assistant');
}

// ---------- консоль запуска ----------

studio.projects.onLog((e) => {
  if (e.clear) {
    PJ.logs.set(e.key, []);
  } else {
    const list = PJ.logs.get(e.key) || [];
    list.push(e);
    if (list.length > 400) list.shift();
    PJ.logs.set(e.key, list);
    if (e.level === 'error' && e.key === runKey()) PJ.consoleOpen = true;
  }
  if (S.view === 'projects' && e.key === runKey()) renderConsole();
});

studio.projects.onClosed((e) => {
  PJ.running.delete(e.key);
  if (S.view === 'projects') renderProjectHead();
});

function renderConsole() {
  const box = $('proj-console');
  const logs = PJ.logs.get(runKey()) || [];
  const errors = logs.filter((l) => l.level === 'error').length;
  const btn = $('proj-console-btn');
  btn.textContent = tr('Консоль') + (logs.length ? ' (' + logs.length + (errors ? tr(', ошибок ') + errors : '') + ')' : '');
  btn.classList.toggle('is-over', errors > 0);
  btn.hidden = !PJ.cur;
  box.hidden = !PJ.consoleOpen || !PJ.cur;
  if (box.hidden) return;
  box.innerHTML = '';
  box.append(h('div', { class: 'proj-console-head' },
    h('b', { text: tr('Консоль запуска') }),
    h('span', { class: 'muted small', text: logs.length ? '' : tr('Пока пусто. Здесь будут console.log, ошибки и заблокированные запросы.') }),
    h('div', { class: 'grow' }),
    isOwn() && logs.length ? h('button', { class: 'btn btn-s', type: 'button', text: tr('Ошибки в чат'), title: tr('Вставить ошибки в сообщение ассистенту'), onclick: errorsToChat }) : null,
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Очистить'), onclick: () => { PJ.logs.set(runKey(), []); renderConsole(); } }),
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Скрыть'), onclick: () => { PJ.consoleOpen = false; renderConsole(); } }),
  ));
  const list = h('div', { class: 'proj-console-log mono' });
  for (const l of logs) {
    list.append(h('div', { class: 'cl cl-' + l.level }, h('span', { class: 'cl-text', text: l.text }), l.source ? h('span', { class: 'cl-src', text: l.source }) : null));
  }
  box.append(list);
  list.scrollTop = list.scrollHeight;
}

function errorsToChat() {
  const logs = (PJ.logs.get(runKey()) || []).filter((l) => l.level !== 'info');
  const lines = (logs.length ? logs : PJ.logs.get(runKey()) || []).slice(-30).map((l) => (l.source ? l.source + ': ' : '') + l.text);
  const f = fileById(PJ.sel);
  const files = f ? [f, ...neighborsOf(PJ.cur, f.id).map(fileById).filter(Boolean)] : [];
  if (typeof aiAttachFiles === 'function' && files.length) aiAttachFiles(files.map((x) => ({ id: x.id, title: PJ.cur.title + '/' + x.path, body: x.body })));
  if (typeof aiPrefill === 'function') aiPrefill(tr('При запуске проекта "') + PJ.cur.title + tr('" в консоли:\n') + lines.join('\n') + tr('\n\nВ чём причина и как исправить?'));
  setView('assistant');
}

$('proj-console-btn').addEventListener('click', () => {
  PJ.consoleOpen = !PJ.consoleOpen;
  renderConsole();
});
$('proj-new').addEventListener('click', newProject);

// ---------- граф ----------

// Свободное место рядом с центром экрана, чтобы новый файл было видно сразу.
function freeSpot() {
  const files = PJ.cur ? PJ.cur.fileList : [];
  const cx = Math.round(PG.view.x);
  const cy = Math.round(PG.view.y);
  for (let ring = 0; ring < 12; ring++) {
    for (let i = -ring; i <= ring; i++) {
      for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]]) {
        const x = cx + dx * 180;
        const y = cy + dy * 80;
        if (!files.some((f) => Math.abs(f.x - x) < 160 && Math.abs(f.y - y) < 64)) return [x, y];
      }
    }
  }
  return [cx, cy];
}

function setupGraph() {
  PG.canvas = $('proj-canvas');
  PG.ctx = PG.canvas.getContext('2d');
  new ResizeObserver(() => {
    resizeGraph();
    drawGraph();
  }).observe(PG.canvas.parentElement);
  PG.canvas.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', pgOnMove);
  window.addEventListener('mouseup', onUp);
  PG.canvas.addEventListener('dblclick', onDbl);
  PG.canvas.addEventListener('wheel', onWheel, { passive: false });
  PG.canvas.addEventListener('mouseleave', () => {
    PG.hover = 0;
    $('proj-tip').hidden = true;
    drawGraph();
  });
}

function resizeGraph() {
  const r = PG.canvas.parentElement.getBoundingClientRect();
  PG.dpr = window.devicePixelRatio || 1;
  PG.w = Math.max(1, r.width);
  PG.h = Math.max(1, r.height);
  PG.canvas.width = Math.round(PG.w * PG.dpr);
  PG.canvas.height = Math.round(PG.h * PG.dpr);
  PG.canvas.style.width = PG.w + 'px';
  PG.canvas.style.height = PG.h + 'px';
}

const toScreen = (x, y) => [(x - PG.view.x) * PG.view.z + PG.w / 2, (y - PG.view.y) * PG.view.z + PG.h / 2];
const toWorld = (sx, sy) => [(sx - PG.w / 2) / PG.view.z + PG.view.x, (sy - PG.h / 2) / PG.view.z + PG.view.y];

function fitView() {
  const files = PJ.cur ? PJ.cur.fileList : [];
  if (!files.length) {
    PG.view = { x: 0, y: 0, z: 1 };
    return;
  }
  const xs = files.map((f) => f.x);
  const ys = files.map((f) => f.y);
  const minX = Math.min(...xs) - 120;
  const maxX = Math.max(...xs) + 120;
  const minY = Math.min(...ys) - 60;
  const maxY = Math.max(...ys) + 60;
  const w = PG.w || 800;
  const hh = PG.h || 500;
  PG.view = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: Math.max(0.4, Math.min(1.2, Math.min(w / (maxX - minX), hh / (maxY - minY)))) };
}

function nodeAt(sx, sy) {
  let hit = 0;
  for (const [id, b] of PG.boxes) {
    if (sx >= b.x && sx <= b.x + b.w && sy >= b.y && sy <= b.y + b.h) hit = id;
  }
  return hit;
}

function localPos(e) {
  const r = PG.canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

function onDown(e) {
  if (!PJ.cur || e.button !== 0) return;
  const [sx, sy] = localPos(e);
  const id = nodeAt(sx, sy);
  $('proj-tip').hidden = true;
  if (PJ.linkMode && isOwn()) {
    if (id) {
      e.preventDefault();
      if (!PG.linkFrom) PG.linkFrom = id;
      else if (PG.linkFrom === id) PG.linkFrom = 0;
      else {
        const a = PG.linkFrom;
        PG.linkFrom = 0;
        toggleLink(a, id);
      }
      renderStageTools();
      drawGraph();
      return;
    }
    PG.linkFrom = 0;
    renderStageTools();
  }
  if (id) {
    const f = fileById(id);
    PG.drag = { kind: e.shiftKey && isOwn() ? 'link' : 'node', id, sx, sy, ox: f.x, oy: f.y, moved: false };
  } else {
    PG.drag = { kind: 'pan', sx, sy, vx: PG.view.x, vy: PG.view.y, moved: false };
  }
  e.preventDefault();
}

function pgOnMove(e) {
  if (S.view !== 'projects' || !PG.canvas || PJ.viewMode === 'list') return;
  const [sx, sy] = localPos(e);
  PG.mouse = [sx, sy];
  const d = PG.drag;
  if (d) {
    const dx = sx - d.sx;
    const dy = sy - d.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    if (d.kind === 'pan') {
      PG.view.x = d.vx - dx / PG.view.z;
      PG.view.y = d.vy - dy / PG.view.z;
    } else if (d.kind === 'node' && isOwn() && d.moved) {
      const f = fileById(d.id);
      f.x = Math.round(d.ox + dx / PG.view.z);
      f.y = Math.round(d.oy + dy / PG.view.z);
    }
    drawGraph();
    return;
  }
  const id = nodeAt(sx, sy);
  if (id !== PG.hover) {
    PG.hover = id;
    PG.canvas.style.cursor = id ? (PJ.linkMode ? 'crosshair' : 'pointer') : 'default';
    drawGraph();
  } else if (PJ.linkMode && PG.linkFrom) drawGraph();
  const tip = $('proj-tip');
  const f = id ? fileById(id) : null;
  if (f && (f.descr || f.body)) {
    tip.hidden = false;
    tip.textContent = (f.descr ? f.descr + '\n' : '') + fmtSize(textBytes(f.body));
    tip.style.left = Math.min(sx + 14, PG.w - 260) + 'px';
    tip.style.top = sy + 16 + 'px';
  } else tip.hidden = true;
}

async function onUp(e) {
  const d = PG.drag;
  PG.drag = null;
  if (!d || S.view !== 'projects') return;
  if (d.kind === 'pan') {
    drawGraph();
    return;
  }
  if (d.kind === 'link') {
    const [sx, sy] = localPos(e);
    const target = nodeAt(sx, sy);
    if (target && target !== d.id) await toggleLink(d.id, target);
    else drawGraph();
    return;
  }
  if (!d.moved) {
    selectFile(d.id);
    return;
  }
  if (isOwn()) {
    const f = fileById(d.id);
    try {
      await call(studio.projects.editFile(f.id, { x: f.x, y: f.y }));
    } catch (err) {
      toast(errText(err.code));
    }
  }
}

function onDbl(e) {
  if (!isOwn()) return;
  const [sx, sy] = localPos(e);
  if (nodeAt(sx, sy)) return;
  const [x, y] = toWorld(sx, sy);
  newFile(Math.round(x), Math.round(y));
}

function onWheel(e) {
  e.preventDefault();
  const [sx, sy] = localPos(e);
  zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, sx, sy);
}

// Масштаб вокруг точки экрана: точка под курсором остаётся на месте.
function zoomAt(k, sx = PG.w / 2, sy = PG.h / 2) {
  const [wx, wy] = toWorld(sx, sy);
  PG.view.z = Math.max(0.3, Math.min(2.2, PG.view.z * k));
  PG.view.x = wx - (sx - PG.w / 2) / PG.view.z;
  PG.view.y = wy - (sy - PG.h / 2) / PG.view.z;
  drawGraph();
}

$('proj-zoom-in').addEventListener('click', () => zoomAt(1.2));
$('proj-zoom-out').addEventListener('click', () => zoomAt(1 / 1.2));
$('proj-zoom-val').addEventListener('click', () => zoomAt(1 / PG.view.z));
$('proj-fit').addEventListener('click', () => {
  fitView();
  drawGraph();
});

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function roundRect(ctx, x, y, w, hh, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + hh, r);
  ctx.arcTo(x + w, y + hh, x, y + hh, r);
  ctx.arcTo(x, y + hh, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawGraph() {
  if (!PG.ctx || S.view !== 'projects') return;
  if (PG.needFit && PG.w > 50 && PG.h > 50) {
    PG.needFit = false;
    fitView();
  }
  const ctx = PG.ctx;
  ctx.setTransform(PG.dpr, 0, 0, PG.dpr, 0, 0);
  ctx.clearRect(0, 0, PG.w, PG.h);
  PG.boxes.clear();
  const p = PJ.cur;
  const empty = $('proj-empty');
  empty.hidden = !!(p && p.fileList.length);
  empty.textContent = !p ? tr('Выберите или создайте проект слева.') : p.snap ? tr('В снимке нет файлов.') : tr('Пусто. Двойной щелчок по полю или "Новый файл" сверху.');
  const list = PJ.viewMode === 'list' && !!p;
  $('proj-zoom').hidden = empty.hidden === false || list;
  $('proj-zoom-val').textContent = Math.round(PG.view.z * 100) + '%';
  $('proj-filelist').hidden = !list;
  PG.canvas.style.visibility = list ? 'hidden' : '';
  if (list) {
    empty.hidden = true;
    renderTree();
    return;
  }
  if (!p) return;
  const z = PG.view.z;
  const accent = cssVar('--accent') || '#e9a23b';
  const line = cssVar('--line') || '#2a2d35';
  const panel = cssVar('--panel-2') || '#1b1d22';
  const text = cssVar('--text') || '#e8e6e1';
  const muted = cssVar('--muted') || '#8b8e98';

  // сетка-точки
  ctx.fillStyle = line;
  const step = 40 * z;
  if (step > 12) {
    const [ox, oy] = toScreen(0, 0);
    for (let x = ((ox % step) + step) % step; x < PG.w; x += step) {
      for (let y = ((oy % step) + step) % step; y < PG.h; y += step) ctx.fillRect(x, y, 1.2, 1.2);
    }
  }

  ctx.font = Math.round(13 * z) + 'px "Segoe UI", system-ui, sans-serif';
  const sizes = new Map();
  for (const f of p.fileList) {
    const w = Math.max(110 * z, ctx.measureText(baseOf(f.path)).width + 54 * z);
    sizes.set(f.id, [w, 40 * z]);
  }
  const neigh = new Set(PJ.sel ? neighborsOf(p, PJ.sel) : []);
  const start = startPath(p);
  const accentInk = cssVar('--accent-ink') || '#1a1206';

  // связи
  for (const [a, b] of p.links) {
    const fa = fileById(a);
    const fb = fileById(b);
    if (!fa || !fb) continue;
    const [x1, y1] = toScreen(fa.x, fa.y);
    const [x2, y2] = toScreen(fb.x, fb.y);
    const hot = PJ.sel && (a === PJ.sel || b === PJ.sel);
    ctx.strokeStyle = hot ? accent : muted;
    ctx.globalAlpha = hot ? 0.9 : 0.55;
    ctx.lineWidth = hot ? 1.6 : 1.2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // связь, которую тянут сейчас
  const d = PG.drag;
  const fromId = d && d.kind === 'link' ? d.id : PJ.linkMode ? PG.linkFrom : 0;
  if (fromId && PG.mouse) {
    const f = fileById(fromId);
    const [x1, y1] = toScreen(f.x, f.y);
    ctx.strokeStyle = accent;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(PG.mouse[0], PG.mouse[1]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // файлы
  for (const f of p.fileList) {
    const [w, hh] = sizes.get(f.id);
    const [cx, cy] = toScreen(f.x, f.y);
    const x = cx - w / 2;
    const y = cy - hh / 2;
    PG.boxes.set(f.id, { x, y, w, h: hh });
    const sel = f.id === PJ.sel || (PJ.linkMode && f.id === PG.linkFrom);
    const nb = neigh.has(f.id);
    roundRect(ctx, x, y, w, hh, 8 * z);
    ctx.fillStyle = panel;
    ctx.fill();
    ctx.lineWidth = sel ? 2 : 1;
    ctx.strokeStyle = sel ? accent : nb ? accent : PG.hover === f.id ? muted : line;
    ctx.globalAlpha = nb && !sel ? 0.6 : 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
    // полоска цвета расширения
    const ec = EXT_COLORS[extOf(f.path)] || muted;
    ctx.fillStyle = ec;
    roundRect(ctx, x + 8 * z, y + hh / 2 - 9 * z, 4 * z, 18 * z, 2 * z);
    ctx.fill();
    ctx.fillStyle = text;
    ctx.textBaseline = 'middle';
    ctx.fillText(baseOf(f.path), x + 20 * z, cy - (f.path.includes('/') ? 6 * z : 0));
    if (f.path.includes('/')) {
      ctx.fillStyle = muted;
      ctx.font = Math.round(10 * z) + 'px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(f.path.slice(0, f.path.lastIndexOf('/') + 1), x + 20 * z, cy + 9 * z);
      ctx.font = Math.round(13 * z) + 'px "Segoe UI", system-ui, sans-serif';
    }
    // точка в углу: цветная, если есть несохранённые правки, серая, если есть описание
    if (isDirty(f.id) || f.descr) {
      const dirty = isDirty(f.id);
      ctx.fillStyle = dirty ? accent : muted;
      ctx.beginPath();
      ctx.arc(x + w - 10 * z, y + 10 * z, (dirty ? 3.5 : 2.5) * z, 0, Math.PI * 2);
      ctx.fill();
    }
    // значок "старт" над файлом, с которого начинается запуск
    if (f.path === start) {
      const label = tr('старт');
      ctx.font = '600 ' + Math.round(10 * z) + 'px "Segoe UI", system-ui, sans-serif';
      const bw = ctx.measureText(label).width + 12 * z;
      const bh = 15 * z;
      const bx = x + 10 * z;
      const by = y - bh / 2 - 1 * z;
      roundRect(ctx, bx, by, bw, bh, 7 * z);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = accentInk;
      ctx.fillText(label, bx + 6 * z, by + bh / 2);
      ctx.font = Math.round(13 * z) + 'px "Segoe UI", system-ui, sans-serif';
    }
  }
}

// Разделитель между полем и редактором: ширина редактора запоминается.
function setupSplit() {
  const split = $('proj-split');
  const panel = $('proj-file');
  const saved = Number(localStorage.getItem('projFileW'));
  if (saved) panel.style.width = saved + 'px';
  split.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = panel.getBoundingClientRect().width;
    const total = panel.parentElement.getBoundingClientRect().width;
    document.body.classList.add('is-col-resize');
    const move = (ev) => {
      panel.style.width = Math.max(320, Math.min(total - 260, startW - (ev.clientX - startX))) + 'px';
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('is-col-resize');
      localStorage.setItem('projFileW', String(Math.round(panel.getBoundingClientRect().width)));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  split.addEventListener('dblclick', () => {
    panel.style.width = '';
    localStorage.removeItem('projFileW');
  });
}

setupGraph();
setupSplit();
