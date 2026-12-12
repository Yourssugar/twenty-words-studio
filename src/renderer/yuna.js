'use strict';
// Юна: подсказки и обучение.
//
// Подсказки: встроенные статьи (yuna-kb.js) и статьи студии с сервера (пишут основатели).
// Открываются кнопкой "Юна" рядом с "Фокусом" на главной или по F1 в любом разделе.
//
// Обучение: двенадцать шагов в самом приложении. Юна подсвечивает, куда нажать, и ждёт,
// пока человек правда это сделает: шаг засчитывают события из других частей
// приложения (questHit). Прогресс лежит в памяти Юны (зашифрованной, на сервере),
// поэтому он один на всех компьютерах человека.

// ---------- подсказки ----------

const YK = { el: null, open: false, tab: 'kb', sec: 'start', q: '', art: null, studio: [], loaded: false, loading: false, timer: 0 };

const kbNorm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
const kbFounder = () => !!(S.me && S.me.founder);
const kbAdmin = () => !!(S.me && (S.me.founder || S.me.role === 'admin'));

async function loadKB() {
  if (YK.loading) return;
  YK.loading = true;
  try {
    const r = await call(studio.kb.list());
    YK.studio = r.articles || [];
    YK.loaded = true;
  } catch {
    /* статьи студии не загрузились: встроенные всё равно есть */
  } finally {
    YK.loading = false;
  }
  if (YK.open) renderYuna();
}

// Основатель поправил статью: перечитать чуть позже, несколько правок подряд дают один запрос.
function onKBEvent() {
  if (!YK.loaded) return;
  clearTimeout(YK.timer);
  YK.timer = setTimeout(loadKB, 500);
}

// Раздел статьи студии: если название совпало со встроенным разделом, кладём туда.
function kbSecOf(name) {
  const n = kbNorm(name).trim();
  const hit = KB_SECTIONS.find(([, title]) => kbNorm(title) === n);
  return hit ? hit[0] : 'x:' + name;
}

function kbArticles() {
  const out = [];
  for (const a of KB_BUILTIN) {
    if (a.who === 'founder' && !kbFounder()) continue;
    if (a.who === 'admin' && !kbAdmin()) continue;
    out.push({ ...a, key: 'b:' + a.id });
  }
  for (const a of YK.studio) {
    out.push({ key: 's:' + a.id, sid: a.id, section: kbSecOf(a.section), secName: a.section, title: a.title, body: a.body, studio: true, by: a.updatedBy || a.createdBy, at: a.updatedAt });
  }
  return out;
}

function kbSections(all) {
  const has = new Set(all.map((a) => a.section));
  const out = KB_SECTIONS.filter(([id]) => has.has(id)).map(([id, title]) => ({ id, title }));
  const extra = [...new Set(all.filter((a) => a.section.startsWith('x:')).map((a) => a.section))].sort((a, b) => a.localeCompare(b, 'ru'));
  for (const id of extra) out.push({ id, title: id.slice(2), studio: true });
  return out;
}

// Грубая основа слова: "пароля", "паролем" и "пароль" находят друг друга.
const kbStem = (w) => (w.length > 4 ? w.replace(/(ами|ями|ого|его|ому|ему|ов|ев|ей|ам|ям|ах|ях|ой|ый|ий|ая|яя|ое|ее|ые|ие|ом|ем|у|ю|а|я|о|е|ы|и|ь|й)$/, '') : w);

// Все слова запроса есть в заголовке или тексте. Заголовок важнее.
function kbSearch(all, q) {
  const words = kbNorm(q).split(/[\s,.!?:;"()]+/).filter((w) => w.length > 1).map(kbStem);
  if (!words.length) return [];
  const res = [];
  for (const a of all) {
    const t = kbNorm(a.title);
    const b = kbNorm(a.body);
    if (!words.every((w) => t.includes(w) || b.includes(w))) continue;
    const score = words.reduce((s, w) => s + (t.includes(w) ? 3 : 0) + (b.includes(w) ? 1 : 0), 0);
    res.push({ a, score, word: words.find((w) => b.includes(w)) });
  }
  return res.sort((x, y) => y.score - x.score || x.a.title.localeCompare(y.a.title, 'ru'));
}

// Кусочек текста вокруг найденного слова, без разметки.
function kbSnippet(body, word) {
  const flat = body.replace(/^## /gm, '').replace(/^- /gm, '').replace(/\s+/g, ' ').trim();
  if (!word) return flat.slice(0, 120) + (flat.length > 120 ? '...' : '');
  const i = kbNorm(flat).indexOf(word);
  const from = Math.max(0, i - 50);
  return (from ? '...' : '') + flat.slice(from, from + 130) + (from + 130 < flat.length ? '...' : '');
}

function yunaPanel() {
  if (YK.el) return YK.el;
  const back = h('div', { class: 'yuna-back', onclick: () => closeYuna() });
  const panel = h('aside', { class: 'yuna-panel', id: 'yuna-panel', role: 'dialog', 'aria-label': tr('Юна: подсказки и обучение') });
  YK.back = back;
  YK.el = panel;
  document.body.append(back, panel);
  return panel;
}

function openYuna(tab, opts = {}) {
  if (!S.me) return;
  yunaPanel();
  if (tab) YK.tab = tab;
  if (opts.article) {
    YK.art = opts.article;
    YK.tab = 'kb';
  }
  YK.open = true;
  YK.el.classList.add('is-open');
  YK.back.classList.add('is-open');
  renderYuna();
  if (!YK.loaded) loadKB();
  questDraw();
  setTimeout(() => {
    const s = YK.el.querySelector('.yp-search');
    if (s && YK.tab === 'kb' && !YK.art) s.focus();
  }, 60);
}

function closeYuna() {
  if (!YK.open) return;
  YK.open = false;
  YK.el.classList.remove('is-open');
  YK.back.classList.remove('is-open');
  questDraw();
}

function toggleYuna() {
  if (YK.open) closeYuna();
  else openYuna();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'F1' && S.me && !$('app').hidden) {
    e.preventDefault();
    toggleYuna();
  } else if (e.key === 'Escape' && YK.open && $('modal').hidden) {
    closeYuna();
  }
});

// Кнопка рядом с "Фокусом" на главной.
function yunaEntry() {
  const q = questState();
  const dot = q && !q.finished && !q.on && CR.mem && CR.mem.me && CR.mem.me.name;
  return h('button', { class: 'feed-yuna js-yuna' + (dot ? ' has-dot' : ''), type: 'button', title: tr('Юна: подсказки по студии и обучение (F1)'), onclick: () => toggleYuna() },
    h('img', { src: yunaPic('smile'), alt: '', draggable: 'false' }),
    h('span', { text: tr('Юна') }));
}

function renderYuna() {
  const p = yunaPanel();
  p.innerHTML = '';
  const mood = YK.tab === 'quest' ? 'proud' : YK.q ? 'thinking' : 'smile';
  p.append(h('header', { class: 'yp-head' },
    h('div', { class: 'yp-pic' }, h('img', { src: yunaPic(mood), alt: '', draggable: 'false' })),
    h('div', { class: 'yp-name' }, h('b', { text: tr('Юна') }), h('span', { class: 'muted small', text: YK.tab === 'quest' ? tr('обучение') : tr('подсказки по студии') })),
    segOf([['kb', tr('Подсказки')], ['quest', tr('Обучение')]], YK.tab, (v) => {
      YK.tab = v;
      renderYuna();
    }),
    h('button', { class: 'yp-x', type: 'button', title: tr('Закрыть (Esc)'), text: 'x', onclick: () => closeYuna() }),
  ));
  p.append(YK.tab === 'quest' ? questPane() : kbPane());
}

function kbPane() {
  const all = kbArticles();
  const secs = kbSections(all);
  if (!secs.some((s) => s.id === YK.sec)) YK.sec = secs.length ? secs[0].id : 'start';
  const search = h('input', { class: 'yp-search', type: 'search', placeholder: tr('Поиск: отчёт, пароль, тема...'), value: YK.q, spellcheck: 'false' });
  search.addEventListener('input', () => {
    YK.q = search.value;
    YK.art = null;
    drawMain();
    if (YK.q.trim().length > 2) questHit('kb:search');
  });
  const side = h('nav', { class: 'yp-secs' }, search);
  for (const s of secs) {
    const n = all.filter((a) => a.section === s.id).length;
    side.append(h('button', { class: 'yp-sec' + (s.id === YK.sec && !YK.q.trim() ? ' is-on' : '') + (s.studio ? ' is-studio' : ''), type: 'button', onclick: () => {
      YK.sec = s.id;
      YK.art = null;
      YK.q = '';
      renderYuna();
    } }, h('span', { text: s.title }), h('i', { text: String(n) })));
  }
  if (kbFounder()) side.append(h('button', { class: 'btn btn-s yp-add', type: 'button', text: tr('+ Статья'), onclick: () => kbEdit(null) }));
  const main = h('div', { class: 'yp-main' });
  const drawMain = () => {
    main.innerHTML = '';
    for (const b of side.querySelectorAll('.yp-sec')) if (YK.q.trim()) b.classList.remove('is-on');
    if (YK.art) {
      const a = all.find((x) => x.key === YK.art);
      if (a) return main.append(kbArticle(a, secs));
      YK.art = null;
    }
    if (YK.q.trim()) {
      const res = kbSearch(all, YK.q);
      main.append(h('div', { class: 'yp-title', text: res.length ? tr('Нашлось: ') + res.length : tr('Ничего не нашлось') }));
      if (!res.length) main.append(h('p', { class: 'muted small', text: tr('Попробуйте другое слово или короче: "отчёт" вместо "как сдать отчёт за неделю". Если ответа нет нигде, спросите основателей в чате.') }));
      for (const r of res) main.append(kbItem(r.a, r.word, secs));
      return;
    }
    const sec = secs.find((s) => s.id === YK.sec);
    main.append(h('div', { class: 'yp-title', text: sec ? sec.title : '' }));
    for (const a of all.filter((x) => x.section === YK.sec)) main.append(kbItem(a, null, null));
    if (!YK.loaded) main.append(h('p', { class: 'muted small', text: tr('Статьи студии загружаются...') }));
  };
  drawMain();
  return h('div', { class: 'yp-kb' }, side, main);
}

function kbItem(a, word, secs) {
  const sec = secs && secs.find((s) => s.id === a.section);
  return h('button', { class: 'yp-item', type: 'button', onclick: () => {
    YK.art = a.key;
    renderYuna();
    questHit('kb:read');
  } },
    h('div', { class: 'yp-item-t' }, h('b', { text: a.title }), a.studio ? h('span', { class: 'yp-tag', text: tr('студия') }) : null, sec ? h('span', { class: 'muted small', text: sec.title }) : null),
    h('div', { class: 'yp-item-s muted small', text: kbSnippet(a.body, word) }));
}

function kbArticle(a, secs) {
  const sec = secs.find((s) => s.id === a.section);
  const meta = [];
  if (sec) meta.push(sec.title);
  if (a.studio) {
    const u = S.users.get(a.by);
    meta.push(tr('статья студии') + (u ? ', ' + u.name : '') + (a.at ? ', ' + fmtDate(a.at) : ''));
  }
  const acts = h('div', { class: 'row gap-s wrap yp-acts' });
  if (a.view && a.view !== S.view) {
    acts.append(h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Открыть: ') + (CORE_VIEWS[a.view] || { profile: tr('Настройки'), admin: tr('Админ') }[a.view] || a.view), onclick: () => {
      closeYuna();
      if (a.view === 'profile' && a.tab) openSettings(a.tab);
      else setView(a.view);
    } }));
  }
  if (a.studio && kbFounder()) {
    acts.append(
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Изменить'), onclick: () => kbEdit(a) }),
      h('button', { class: 'btn btn-s btn-danger-ghost', type: 'button', text: tr('Удалить'), onclick: () => kbDelete(a) }));
  }
  return h('article', { class: 'yp-art' },
    h('button', { class: 'b-link small', type: 'button', text: tr('Назад к списку'), onclick: () => {
      YK.art = null;
      renderYuna();
    } }),
    h('h2', { text: a.title }),
    meta.length ? h('div', { class: 'muted small', text: meta.join(' · ') }) : null,
    renderRulesText(a.body),
    acts.childNodes.length ? acts : null);
}

async function kbEdit(a) {
  const names = [...new Set([...KB_SECTIONS.filter(([id]) => id !== 'admin').map(([, t]) => t), tr('Процессы'), ...YK.studio.map((x) => x.section)])];
  const list = h('datalist', { id: 'kb-secs' }, ...names.map((n) => h('option', { value: n })));
  const sec = h('input', { maxlength: '40', list: 'kb-secs', placeholder: tr('Например: Процессы'), value: a ? a.secName : YK.sec.startsWith('x:') ? YK.sec.slice(2) : (KB_SECTIONS.find(([id]) => id === YK.sec) || [0, tr('Процессы')])[1] });
  const title = h('input', { maxlength: '120', value: a ? a.title : '' });
  const body = h('textarea', { class: 'kb-body', rows: '11', maxlength: '20000' });
  body.value = a ? a.body : '';
  const form = h('div', { class: 'stack-s' }, list,
    h('label', { class: 'field' }, h('span', { text: tr('Раздел (из списка или свой)') }), sec),
    h('label', { class: 'field' }, h('span', { text: tr('Заголовок') }), title),
    h('label', { class: 'field' }, h('span', { text: tr('Текст') }), body),
    h('p', { class: 'muted small', text: tr('Пустая строка между абзацами. "## " в начале строки: подзаголовок, "- ": пункт списка. Статью увидят все участники.') }));
  setTimeout(() => (a ? body : title).focus(), 50);
  for (;;) {
    if (!(await modal({ title: a ? tr('Статья студии') : tr('Новая статья студии'), body: form, ok: tr('Сохранить'), wide: true }))) return;
    const data = { section: sec.value.trim(), title: title.value.trim(), body: body.value.trim() };
    if (!data.title || !data.body) {
      toast(tr('Нужны заголовок и текст.'));
      continue;
    }
    try {
      const saved = a ? await call(studio.kb.edit(a.sid, data)) : await call(studio.kb.add(data));
      await loadKB();
      YK.q = '';
      YK.sec = kbSecOf(saved.section);
      YK.art = 's:' + saved.id;
      renderYuna();
      toast(tr('Статья сохранена. Её видят все.'));
      return;
    } catch (err) {
      toast(err.code === 'kb_full' ? tr('Статей уже 300, это предел. Объедините или удалите старые.') : errText(err.code));
      return;
    }
  }
}

async function kbDelete(a) {
  if (!(await modal({ title: tr('Удалить статью?'), body: '"' + a.title + tr('" пропадёт у всех.'), ok: tr('Удалить'), danger: true }))) return;
  try {
    await call(studio.kb.remove(a.sid));
    YK.art = null;
    await loadKB();
    renderYuna();
  } catch (err) {
    toast(errText(err.code));
  }
}

// ---------- обучение ----------

const QUEST_CHAPTERS = [tr('Осмотреться'), tr('Знакомство'), tr('За работу'), tr('Хозяйство')];

const QUESTS = [
  { id: 'branch', ch: 0, title: tr('Загляните в ветку'), ev: 'home:branch', view: 'home',
    text: tr('Граф на главной не для красоты. Наведите курсор на любую ветку и щёлкните: внутри карточки с идеями и обсуждениями.') },
  { id: 'focus', ch: 0, title: tr('Посмотрите на фокус'), ev: 'focus:panel', view: 'home', target: () => document.querySelector('#feed .js-focus'),
    text: tr('Нажмите "Фокус" рядом с лентой. Включать не обязательно, просто гляньте, какие бывают таймеры.') },
  { id: 'music', ch: 0, title: tr('Музыка'), ev: 'player:open', target: () => $('pl-name'),
    text: tr('Наверху справа плеер. Щёлкните по названию трека: там источник, радио и громкость.') },
  { id: 'chat', ch: 1, title: tr('Поздоровайтесь'), ev: 'chat:sent', view: 'chat', target: () => $('composer'),
    text: tr('Откройте Чат и напишите что-нибудь в любую комнату. "Привет" тоже считается, команда будет рада.') },
  { id: 'profile', ch: 1, title: tr('Своё лицо'), ev: 'profile:save', view: 'profile', tab: 'profile', target: () => $('prof-save'),
    text: tr('В Профиле выберите аватар или цвет и нажмите "Сохранить". Так вас узнают в чате.') },
  { id: 'theme', ch: 1, title: tr('Своя тема'), ev: 'look:theme', view: 'profile', tab: 'app', target: () => $('app-theme-list'),
    text: tr('В Настройках, вкладка "Приложение", выберите тему. Не понравится, вернёте "Под картинку главной".') },
  { id: 'project', ch: 2, title: tr('Проект'), ev: 'project:open', view: 'projects', target: () => $('proj-list'),
    text: tr('Откройте Проекты и выберите любой проект, хоть "Черновики". Или создайте новый.') },
  { id: 'ai', ch: 2, title: tr('Спросите ассистента'), ev: 'assistant:sent', view: 'assistant', target: () => $('ai-text'),
    text: tr('Откройте Ассистент и задайте модели любой вопрос. Можно спросить, как у неё дела, я не ревную.') },
  { id: 'contrib', ch: 2, title: tr('Вклад'), ev: 'view:contrib', view: 'contrib',
    text: tr('Загляните во Вклад: отчёты, баллы и ваши реферальные ссылки живут там.') },
  { id: 'materials', ch: 3, title: tr('Материалы'), ev: 'view:materials', view: 'materials',
    text: tr('Откройте Материалы. Общая папка доступна всем, туда можно сбросить свои файлы.') },
  { id: 'tools', ch: 3, title: tr('Инструменты'), ev: 'view:tools', view: 'tools',
    text: tr('Откройте Инструменты: редакторы кузницы скачиваются оттуда.') },
  { id: 'kb', ch: 3, title: tr('Шпаргалка'), ev: 'kb:read', view: 'home', target: () => document.querySelector('#feed .js-yuna'),
    text: tr('Последнее. Откройте мои подсказки (кнопка "Юна" рядом с "Фокусом" или F1 в любом разделе) и прочитайте любую статью.') },
];

const QUEST_PRAISE = [
  tr('Есть! Засчитано.'),
  tr('Отлично, {name}.'),
  tr('Вот так. Следующий шаг.'),
  tr('Быстро! Я даже моргнуть не успела.'),
  tr('Засчитала. Идём дальше.'),
  tr('Красиво. Дальше.'),
  tr('Ага, {g:справился|справилась}. Я запомнила.'),
];

const QUEST_JOKES = [
  tr('Теперь вы знаете студию лучше, чем я знаю, почему граф иногда мигает.'),
  tr('Официально обучение пройдено. Неофициально я всё равно буду подсказывать.'),
  tr('Двенадцать из двенадцати. Были бы у меня руки, я бы похлопала.'),
  tr('Значок баллов не даёт, зато даёт право говорить "я же {g:проходил|проходила} обучение".'),
  tr('Приз: я больше не рисую рамочки вокруг кнопок. Это лучшее, что я могу предложить.'),
];

const YQ = { el: null, ring: null, praising: false, collapsed: false, pos: null, loop: 0 };

function questState() {
  if (!CR.mem) return null;
  CR.mem.quest = CR.mem.quest || { done: {} };
  CR.mem.quest.done = CR.mem.quest.done || {};
  return CR.mem.quest;
}

const questActive = () => {
  const q = CR.mem && CR.mem.quest;
  return !!(q && q.on && !q.finished && S.me);
};
const questLeft = (q) => QUESTS.filter((s) => !q.done[s.id]);

// Текущий шаг: выбранный вручную, иначе первый несделанный, отложенные в конце.
function questCur() {
  const q = questState();
  if (!q) return null;
  const left = questLeft(q);
  if (!left.length) return null;
  const picked = left.find((s) => s.id === q.cur);
  if (picked) return picked;
  const later = q.later || [];
  return left.find((s) => !later.includes(s.id)) || left[0];
}

function questStart(stepId) {
  const q = questState();
  if (!q) return;
  if (q.finished) {
    q.done = {};
    q.finished = 0;
  }
  q.on = true;
  q.offered = q.offered || Date.now();
  q.later = [];
  q.cur = stepId || null;
  CR.dirty = true;
  coreSave();
  hideCoreCard(true);
  YQ.collapsed = false;
  questDraw();
}

function questPause() {
  const q = questState();
  if (!q) return;
  q.on = false;
  CR.dirty = true;
  coreSave();
  questDraw();
  if (YK.open) renderYuna();
  toast(tr('Обучение на паузе. Продолжить: кнопка "Юна", вкладка "Обучение".'));
}

function questSkip() {
  const q = questState();
  const cur = questCur();
  if (!q || !cur) return;
  q.later = [...(q.later || []).filter((id) => id !== cur.id), cur.id];
  q.cur = null;
  if (questLeft(q).every((s) => q.later.includes(s.id))) q.later = [cur.id];
  CR.dirty = true;
  questDraw();
}

// Событие из приложения: может засчитать шаг. Засчитываются и шаги не по порядку.
function questHit(ev) {
  if (!questActive()) return;
  const q = questState();
  const step = QUESTS.find((s) => s.ev === ev && !q.done[s.id]);
  if (!step) return;
  const cur = questCur();
  q.done[step.id] = Date.now();
  if (q.cur === step.id) q.cur = null;
  q.later = (q.later || []).filter((id) => id !== step.id);
  CR.dirty = true;
  coreSave();
  if (!questLeft(q).length) return questFinish();
  if (cur && cur.id === step.id) questPraise();
  else {
    toast(tr('Юна: заодно засчитала "') + step.title + '".');
    questDraw();
  }
}

function questPraise() {
  YQ.praising = true;
  questDraw(fill(pick1(QUEST_PRAISE), {}));
  if (typeof uiSound === 'function') uiSound('ok');
  setTimeout(() => {
    YQ.praising = false;
    questDraw();
  }, 2200);
}

function questFinish() {
  const q = questState();
  q.finished = Date.now();
  q.on = false;
  q.cur = null;
  q.joke = Math.floor(Math.random() * QUEST_JOKES.length);
  CR.dirty = true;
  coreSave();
  YQ.praising = false;
  questDraw();
  questBadgeCard();
  // Конфетти без плашки праздника: плашка встала бы поверх карточки со значком.
  if (typeof uiSound === 'function') uiSound('ok');
  if (typeof celebrateOn === 'function' && celebrateOn() && motionLevel() !== 'off') confetti(motionLevel() === 'soft' ? 45 : 90);
  if (YK.open) renderYuna();
  if (S.view === 'home') renderFeed();
}

const questBadge = () => fill(tr('{g:Свой|Своя} в студии'), {});

function questBadgeCard() {
  const q = questState();
  const card = h('div', { class: 'yq-card is-final' },
    h('div', { class: 'yq-final-pic' }, h('img', { src: yunaPic('laugh'), alt: '', draggable: 'false' })),
    h('div', { class: 'yq-badge' }, h('span', { text: tr('Значок') }), h('b', { text: questBadge() })),
    h('p', { text: fill(QUEST_JOKES[q.joke || 0], {}) }),
    h('p', { class: 'muted small', text: tr('Подсказки никуда не денутся: кнопка "Юна" на главной или F1.') }),
    h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Спасибо, Юна'), onclick: () => card.remove() }));
  document.body.append(card);
}

function questVisible() {
  return questActive() && !$('app').hidden && !document.documentElement.classList.contains('focus-mode');
}

// Карточка с текущим шагом. Её можно свернуть в значок и перетащить за шапку.
function questDraw(praise) {
  if (!praise && YQ.praising) return;
  if (!questVisible()) {
    if (YQ.el) YQ.el.hidden = true;
    questRing(null);
    return;
  }
  const q = questState();
  const cur = questCur();
  if (!cur) return;
  const done = QUESTS.length - questLeft(q).length;
  if (!YQ.el) {
    YQ.el = h('div', { class: 'yq-card' });
    document.body.append(YQ.el);
  }
  const el = YQ.el;
  el.hidden = false;
  el.innerHTML = '';
  el.classList.toggle('is-small', YQ.collapsed);
  if (YQ.pos) {
    el.style.left = YQ.pos.x + 'px';
    el.style.top = YQ.pos.y + 'px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }
  const pic = h('div', { class: 'yq-pic' }, h('img', { src: yunaPic(praise ? 'proud' : done ? 'smile' : 'hello'), alt: '', draggable: 'false' }));
  if (YQ.collapsed) {
    el.append(h('button', { class: 'yq-pill', type: 'button', title: tr('Обучение: ') + cur.title, onclick: () => {
      YQ.collapsed = false;
      questDraw();
    } }, pic, h('span', { text: done + '/' + QUESTS.length })));
    return;
  }
  const head = h('div', { class: 'yq-head' }, pic,
    h('div', { class: 'yq-where' }, h('b', { text: tr('Юна') }), h('span', { class: 'muted small', text: praise ? tr('Сделано ') + done + tr(' из ') + QUESTS.length : QUEST_CHAPTERS[cur.ch] + tr(', шаг ') + (done + 1) + tr(' из ') + QUESTS.length })),
    h('button', { class: 'yq-min', type: 'button', title: tr('Свернуть'), text: '_', onclick: () => {
      YQ.collapsed = true;
      questDraw();
    } }));
  questDrag(head);
  el.append(head);
  if (praise) {
    el.append(h('p', { class: 'yq-praise', text: praise }));
  } else {
    el.append(h('div', { class: 'yq-title', text: cur.title }), h('p', { class: 'yq-text', text: fill(cur.text, {}) }));
    el.append(h('div', { class: 'core-actions' },
      cur.view && (cur.view !== S.view || (cur.tab && cur.tab !== SET.tab)) ? h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Перейти'), onclick: () => {
        closeYuna();
        if (cur.view === 'profile' && cur.tab) openSettings(cur.tab);
        else setView(cur.view);
      } }) : null,
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Пропустить'), title: tr('Шаг уйдёт в конец списка'), onclick: questSkip }),
      h('button', { class: 'b-link', type: 'button', text: tr('пауза'), onclick: questPause })));
  }
  const bar = h('div', { class: 'yq-bar' }, h('i'));
  bar.firstChild.style.width = Math.round((done / QUESTS.length) * 100) + '%';
  el.append(bar);
}

function questDrag(handle) {
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    const r = YQ.el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const move = (ev) => {
      const x = Math.max(4, Math.min(window.innerWidth - r.width - 4, ev.clientX - dx));
      const y = Math.max(4, Math.min(window.innerHeight - r.height - 4, ev.clientY - dy));
      YQ.pos = { x, y };
      Object.assign(YQ.el.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    e.preventDefault();
  });
}

// Рамка вокруг того, куда нажать. Не мешает нажимать: сквозь неё проходят щелчки.
function questTarget(step) {
  if (!step) return null;
  if (step.tab && (S.view !== step.view || SET.tab !== step.tab)) {
    if (S.view === step.view) return document.querySelector('.set-tab[data-stab="' + step.tab + '"]');
    return document.querySelector('.rail-btn[data-stab="' + (step.tab === 'profile' ? 'profile' : 'app') + '"]');
  }
  if (step.view && S.view !== step.view) return document.querySelector('.rail-btn[data-view="' + step.view + '"]');
  return step.target ? step.target() : null;
}

function questRing(el) {
  if (!el) {
    if (YQ.ring) YQ.ring.hidden = true;
    return;
  }
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return questRing(null);
  if (!YQ.ring) {
    YQ.ring = h('div', { class: 'yq-ring', 'aria-hidden': 'true' });
    document.body.append(YQ.ring);
  }
  const pad = 5;
  Object.assign(YQ.ring.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
  YQ.ring.hidden = false;
}

setInterval(() => {
  if (!questVisible()) {
    if (YQ.el && !YQ.el.hidden) YQ.el.hidden = true;
    return questRing(null);
  }
  if (!YQ.el || YQ.el.hidden) questDraw();
  if (YQ.praising || YK.open || !$('modal').hidden) return questRing(null);
  questRing(questTarget(questCur()));
}, 250);

// Предложить обучение: после знакомства, один раз. Вызывается из расписания Юны.
function questShouldOffer() {
  const q = questState();
  return !!(q && CR.mem.me && CR.mem.me.name && !q.offered && !q.on && !q.finished);
}

function questOffer() {
  const q = questState();
  q.offered = Date.now();
  CR.dirty = true;
  coreSave();
  const body = h('div', { class: 'core-body' },
    h('p', { text: fill(tr('{name}, хотите, покажу студию? Двенадцать коротких шагов, минут на пять. Я подсвечиваю, вы нажимаете, засчитывается только то, что вы правда сделали. В конце значок.'), {}) }),
    h('div', { class: 'core-actions' },
      h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Давайте'), onclick: () => questStart() }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Потом'), onclick: () => {
        hideCoreCard();
        toast(tr('Хорошо. Обучение ждёт в кнопке "Юна" рядом с "Фокусом".'));
        if (S.view === 'home') renderFeed();
      } })));
  coreFrame(body, true, 'curious');
  armCoreHide();
}

// Вкладка "Обучение" в панели.
function questPane() {
  const q = questState() || { done: {} };
  const box = h('div', { class: 'yp-quest' });
  const done = QUESTS.length - questLeft(q).length;
  if (q.finished) {
    box.append(h('div', { class: 'yq-badge is-big' }, h('span', { text: tr('Значок') }), h('b', { text: questBadge() })),
      h('p', { text: tr('Обучение пройдено ') + fmtDate(q.finished) + '. ' + fill(QUEST_JOKES[q.joke || 0], {}) }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Пройти заново'), onclick: () => {
        closeYuna();
        questStart();
      } }));
  } else {
    box.append(h('p', { text: tr('Двенадцать шагов по студии. Я подсвечиваю, куда нажать, и жду. Шаг засчитывается, только когда вы правда это сделали, порядок любой.') }),
      h('div', { class: 'yq-bar is-wide' }, h('i')),
      h('div', { class: 'row gap-s wrap' },
        q.on
          ? h('button', { class: 'btn btn-s', type: 'button', text: tr('Пауза'), onclick: questPause })
          : h('button', { class: 'btn btn-s btn-accent', type: 'button', text: done ? tr('Продолжить') : tr('Начать'), onclick: () => {
            closeYuna();
            questStart();
          } }),
        h('span', { class: 'muted small', text: tr('Сделано ') + done + tr(' из ') + QUESTS.length })));
    box.querySelector('.yq-bar i').style.width = Math.round((done / QUESTS.length) * 100) + '%';
  }
  QUEST_CHAPTERS.forEach((name, ch) => {
    const list = h('div', { class: 'yq-steps' });
    for (const s of QUESTS.filter((x) => x.ch === ch)) {
      const ok = !!q.done[s.id];
      list.append(h('button', { class: 'yq-step' + (ok ? ' is-done' : ''), type: 'button', disabled: ok || !!q.finished, title: ok ? tr('Сделано') : tr('Сделать этот шаг сейчас'), onclick: () => {
        closeYuna();
        questStart(s.id);
      } }, h('i', { text: ok ? 'v' : '' }), h('span', { text: s.title })));
    }
    box.append(h('div', { class: 'yq-ch' }, h('div', { class: 'yp-title small', text: tr('Глава ') + (ch + 1) + '. ' + name }), list));
  });
  return box;
}

// Состояние обучения для настроек в профиле.
function questSummary() {
  const q = CR.mem && CR.mem.quest;
  if (!q) return tr('Обучение ещё не начато');
  if (q.finished) return tr('Обучение пройдено, значок "') + questBadge() + '"';
  const done = QUESTS.length - questLeft(q).length;
  return (q.on ? tr('Обучение идёт: ') : tr('Обучение: ')) + done + tr(' из ') + QUESTS.length;
}
