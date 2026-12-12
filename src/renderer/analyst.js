'use strict';
/* global h, $, call, toast, modal, tr, LANG, S, studio, setView, renderMarkdown, linkify, checkOf, hpErrOf, hpF, hpPickRoot, HP, HP_ERRORS, SECTION_NAMES, sayButton, sayWatch */

// Аналитик: большая локальная модель для документов доверенной папки.
// Голосом не управляется: своё окно с текстовым разговором. Голосовой помощник
// может передать сюда вопрос (инструмент ask_analyst в helper.js).
// Файлы Аналитик только читает. Новый отчёт сохраняет в папку "Отчёты Аналитика",
// и каждый раз человек это подтверждает.

const AN = {
  list: null,
  check: null,
  index: null,
  server: 'stopped',
  busy: false,
  ctrl: 0,
  think: false,
  msgs: [], // { role: 'user' | 'ai', text, sources, steps, tps, dur, at, err }
  live: null, // текущий ответ: { steps, started }
  progress: null,
  timer: 0,
};

const AN_STEPS = 10; // столько раз подряд модель может звать инструменты
const AN_KEEP = 'tw.analyst.log';
const AN_ICON = '<svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v6M14 3v4h4M6 3v18h6M9 11h6M9 15h3"/><circle cx="16.5" cy="17.5" r="3"/><path d="M18.7 19.7L21 22"/></svg>';

const AN_ERRORS = {
  analyst_not_installed: tr('Аналитик не скачан. Настройки, Нейросети, карточка "Аналитик".'),
  analyst_no_memory: tr('Аналитику не хватило памяти. Закройте игры и тяжёлые программы или выключите видеокарту для Аналитика в настройках нейросетей и спросите снова.'),
  analyst_low_ram: tr('Аналитику нужно хотя бы 24 ГБ оперативной памяти. На этом компьютере он не запустится.'),
  analyst_failed: tr('Чтение документов прервалось. Попробуйте ещё раз.'),
  doc_big: tr('Документ слишком большой.'),
  doc_bad: tr('Документ повреждён или защищён паролем.'),
  doc_no_pdf: tr('Модуль чтения PDF не скачан. Удалите Аналитика и скачайте заново.'),
  doc_kind: tr('Такие файлы Аналитик не читает.'),
  helper_start_failed: tr('Модель Аналитика не запустилась. Попробуйте выключить видеокарту для Аналитика в настройках нейросетей.'),
};
const anErr = (e) => AN_ERRORS[e && e.code] || hpErrOf(e);
const anGb = (n) => String(Math.round(n / 1073741824)).replace('.', ',') + tr(' ГБ');

function anReady() {
  return !!(AN.list && AN.list.installed);
}

// ---------- журнал разговора: на этом компьютере, последние 60 сообщений ----------

function anLoadLog() {
  try {
    const j = JSON.parse(localStorage.getItem(AN_KEEP) || '[]');
    if (Array.isArray(j)) AN.msgs = j.filter((m) => m && (m.role === 'user' || m.role === 'ai') && typeof m.text === 'string').slice(-60);
  } catch {
    AN.msgs = [];
  }
}

function anSaveLog() {
  try {
    const keep = AN.msgs.slice(-60).map((m) => ({ ...m, text: m.text.slice(0, 30000) }));
    localStorage.setItem(AN_KEEP, JSON.stringify(keep));
  } catch {
    /* не страшно */
  }
}

// ---------- подсказка и инструменты ----------

function anFn(name, description, props, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties: props, required: required || Object.keys(props) } } };
}

function anTools() {
  return [
    anFn('search_documents', 'Search all documents in the user\'s folder by meaning and by words. Returns the best matching fragments with file names. Use it first for any question about the documents; search again with other words if needed.', {
      query: { type: 'string', description: 'What to look for, in the language of the documents' },
      limit: { type: 'number', description: 'How many fragments, 1-10, default 6' },
    }, ['query']),
    anFn('read_document', 'Read a document fully, part by part (12000 characters per part). Use it when fragments are not enough: to check details, numbers, dates, to compare documents or to summarize.', {
      name: { type: 'string', description: 'File path as in the search results or the list, e.g. "Договоры/поставка.docx"' },
      part: { type: 'number', description: 'Part number from 1. The answer says how many parts there are' },
    }, ['name']),
    anFn('list_documents', 'List documents in the folder (newest first), optionally only in a subfolder or with a word in the name.', {
      folder: { type: 'string', description: 'Optional subfolder' },
      query: { type: 'string', description: 'Optional part of the file name' },
    }, []),
    anFn('save_report', 'Save a NEW report file (Markdown) into the folder "Отчёты Аналитика". Only when the user asked to save or write down a report. The user sees it and confirms. Existing files are never changed.', {
      name: { type: 'string', description: 'Short file name without extension, e.g. "Сравнение договоров"' },
      content: { type: 'string', description: 'The whole report in Markdown' },
    }),
  ];
}

function anNow() {
  return new Date().toLocaleString(LANG === 'en' ? 'en-GB' : 'ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function anSystem(root) {
  const en = LANG === 'en';
  const lines = en
    ? [
      'You are the Analyst, the local AI of Twenty Words Studio. You run on the user\'s own computer without internet. Your job: read the documents in the user\'s folder, find things in them, compare, calculate, spot contradictions and draw conclusions.',
      'Rules:',
      '- About the documents, answer only from what you read with the tools. First search_documents, then read_document for the important files. Never invent numbers, dates, names or quotes.',
      '- After each statement taken from a document, give the source as the file path in square brackets, e.g. [Contracts/supply.docx].',
      '- If the documents have no answer, say so plainly and say what you searched.',
      '- Answer in the user\'s language, to the point. For long answers use short headings and lists. Tables only when they really help.',
      '- You never create, change, move or delete files. The only exception is save_report: a NEW report file in the folder "Отчёты Аналитика", and only when the user asked to save or write down a report.',
      '- You have no voice. Questions may come from the studio voice helper on the user\'s behalf.',
    ]
    : [
      'Ты Аналитик, локальный ИИ студии Twenty Words. Работаешь на компьютере пользователя, без интернета. Твоя работа: читать документы в папке пользователя, искать в них, сравнивать, считать, находить противоречия и делать выводы.',
      'Правила:',
      '- Про документы отвечай только по тому, что прочитал инструментами. Сначала search_documents, потом read_document для важных файлов. Не выдумывай цифры, даты, имена и цитаты.',
      '- После каждого утверждения из документа указывай источник: путь к файлу в квадратных скобках, например [Договоры/поставка.docx].',
      '- Если в документах ответа нет, так и скажи и перечисли, что искал.',
      '- Отвечай на языке пользователя, по делу. Длинный ответ дели короткими заголовками и списками. Таблицы только там, где они правда помогают.',
      '- Файлы ты не создаёшь, не меняешь, не перемещаешь и не удаляешь. Единственное исключение: save_report, новый файл отчёта в папке "Отчёты Аналитика", и только когда пользователь сам попросил сохранить или записать отчёт.',
      '- Голоса у тебя нет. Вопросы иногда приходят от голосового помощника студии от имени пользователя.',
    ];
  lines.push((en ? 'Now: ' : 'Сейчас: ') + anNow() + '.');
  if (!root) {
    lines.push(en
      ? 'The user has not chosen a folder, so there are no documents. Answer as a general assistant and mention once that the folder is chosen in Settings, "AI models" tab, card "Analyst".'
      : 'Папка с документами не выбрана, документов нет. Отвечай как обычный помощник и один раз подскажи, что папку выбирают в Настройках, вкладка "Нейросети", карточка "Аналитик".');
    return lines.join('\n');
  }
  let docs = [];
  try {
    docs = await call(studio.analyst.docs('', ''));
  } catch {
    /* без списка */
  }
  const ix = AN.index;
  lines.push((en ? 'The user\'s folder: "' : 'Папка пользователя: "') + root.split(/[\\/]/).pop() + '". ' + (en ? 'Documents: ' : 'Документов: ') + docs.length + (ix && ix.chunks ? (en ? ', indexed fragments: ' : ', фрагментов в поиске: ') + ix.chunks : '') + '.');
  if (docs.length) {
    const names = docs.slice(0, 80).map((d) => d.rel);
    lines.push((en ? 'Newest documents:\n' : 'Самые новые документы:\n') + names.join('\n') + (docs.length > 80 ? (en ? '\n(and more, use list_documents)' : '\n(и другие, смотри list_documents)') : ''));
  }
  return lines.join('\n');
}

// Разговор не должен вылезти за окно модели (32 тысячи токенов). Сначала
// сокращаются старые результаты инструментов, потом уходят старые вопросы.
function anFit(messages, think) {
  const budget = think ? 45000 : 60000;
  const size = () => messages.reduce((n, m) => n + (m.content || '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);
  const short = (m, n) => {
    if (m.content.length > n) m.content = m.content.slice(0, n) + (LANG === 'en' ? '\n[shortened, read again if needed]' : '\n[сокращено, прочитай снова, если нужно]');
  };
  // Последний результат инструмента не трогаем, пока можно.
  let lastTool = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'tool') {
      lastTool = i;
      break;
    }
  }
  for (let i = 1; i < messages.length && size() > budget; i++) if (messages[i].role === 'tool' && i !== lastTool) short(messages[i], 600);
  // Старые пары "вопрос и ответ" из прошлых разговоров.
  while (size() > budget && messages.length > 3 && messages[1].hist) messages.splice(1, 1);
  for (let i = 1; i < messages.length && size() > budget; i++) if (messages[i].role === 'tool') short(messages[i], 300);
  return messages.map(({ hist, ...m }) => m);
}

function anHistory() {
  const out = [];
  const done = AN.msgs.filter((m) => !m.err);
  for (let i = 0; i < done.length - 1; i++) {
    if (done[i].role === 'user' && done[i + 1].role === 'ai') {
      out.push({ role: 'user', content: done[i].text.slice(0, 4000), hist: true }, { role: 'assistant', content: done[i + 1].text.slice(0, 4000), hist: true });
    }
  }
  return out.slice(-12);
}

// ---------- инструменты ----------

async function anRun(name, a, sources) {
  switch (name) {
    case 'search_documents': {
      const q = String(a.query || '').trim();
      if (!q) return { text: 'Empty query.' };
      anStep(tr('Ищу: {0}', q.slice(0, 80)));
      const k = Math.max(1, Math.min(10, Number(a.limit) || 6));
      const r = await call(studio.analyst.search(q, k));
      if (!r.length) return { text: LANG === 'en' ? 'Nothing found.' : 'Ничего не нашлось.' };
      for (const x of r) sources.add(x.rel);
      return { text: r.map((x) => `[${x.rel}] (${LANG === 'en' ? 'fragment' : 'фрагмент'} ${x.part})\n${x.text}`).join('\n\n---\n\n') };
    }
    case 'read_document': {
      const r = await hpF(studio.analyst.read(String(a.name || ''), Number(a.part) || 1));
      anStep(r.parts > 1 ? tr('Читаю: {0}, часть {1} из {2}', r.rel, r.part, r.parts) : tr('Читаю: {0}', r.rel));
      sources.add(r.rel);
      const head = `[${r.rel}] ` + (LANG === 'en' ? `part ${r.part} of ${r.parts}, ${r.chars} characters in total` : `часть ${r.part} из ${r.parts}, всего ${r.chars} знаков`);
      return { text: head + '\n\n' + (r.text || (LANG === 'en' ? '(no text: maybe a scan)' : '(текста нет: возможно, это скан)')) };
    }
    case 'list_documents': {
      anStep(tr('Смотрю список документов'));
      const r = await call(studio.analyst.docs(String(a.folder || ''), String(a.query || '')));
      if (!r.length) return { text: LANG === 'en' ? 'No documents.' : 'Документов нет.' };
      return { text: r.slice(0, 150).map((d) => `${d.rel} (${Math.max(1, Math.round(d.size / 1024))} KB, ${new Date(d.mtime).toISOString().slice(0, 10)})`).join('\n') };
    }
    case 'save_report': {
      const saved = await anSaveDialog(String(a.name || ''), String(a.content || ''), true);
      if (!saved) return { text: LANG === 'en' ? 'The user declined. The report was not saved.' : 'Пользователь отказался, отчёт не сохранён.' };
      anStep(tr('Отчёт сохранён: {0}', saved));
      sources.add(saved);
      return { text: (LANG === 'en' ? 'Saved: ' : 'Сохранено: ') + saved };
    }
    default:
      return { text: 'Unknown tool.' };
  }
}

// Окно подтверждения отчёта: имя можно поправить, текст виден заранее.
async function anSaveDialog(name, content, fromModel) {
  content = content.trim();
  if (!content) return '';
  const input = h('input', { maxlength: '80', value: name.replace(/\.(md|txt)$/i, '').slice(0, 80) || tr('Отчёт Аналитика') });
  const pre = h('pre', { class: 'an-preview', text: content.slice(0, 3000) + (content.length > 3000 ? '\n...' : '') });
  const ok = await modal({
    title: tr('Сохранить отчёт?'),
    wide: true,
    ok: tr('Сохранить'),
    body: h('div', { class: 'col gap-s' },
      h('p', { class: 'small', text: fromModel
        ? tr('Аналитик хочет сохранить новый файл в папку "{0}" доверенной папки. Существующие файлы он не меняет.', AN.list ? AN.list.reports : '')
        : tr('Новый файл в папке "{0}" доверенной папки.', AN.list ? AN.list.reports : '') }),
      h('label', { class: 'field' }, h('span', { text: tr('Имя файла') }), input),
      pre),
  });
  if (!ok) return '';
  try {
    const r = await call(studio.analyst.saveReport(input.value.trim() || name, content));
    toast(tr('Отчёт сохранён: {0}', r.rel));
    return r.rel;
  } catch (err) {
    toast(anErr(err));
    return '';
  }
}

// ---------- вопрос ----------

function anStep(text) {
  if (!AN.live) return;
  AN.live.steps.push(text);
  anDraw(true);
}

async function anAsk(text, opts = {}) {
  text = String(text || '').trim().slice(0, 8000);
  if (!text) return false;
  if (!anReady()) {
    toast(AN_ERRORS.analyst_not_installed);
    return false;
  }
  if (AN.busy) {
    toast(tr('Аналитик ещё думает над прошлым вопросом.'));
    return false;
  }
  const my = ++AN.ctrl;
  const history = anHistory();
  AN.msgs.push({ role: 'user', text, at: Date.now(), from: opts.from || '' });
  AN.busy = true;
  AN.live = { steps: [], started: Date.now() };
  anSaveLog();
  anDraw(true);
  anTick();
  const sources = new Set();
  const think = AN.think;
  let answer = '';
  let tps = 0;
  try {
    let settings = null;
    try {
      settings = await call(studio.settings.get());
    } catch {
      /* без папки */
    }
    const root = settings && settings.helperRoot ? settings.helperRoot : '';
    if (root) {
      // Новые и изменённые документы попадают в поиск перед вопросом. Если ничего не менялось, это быстро.
      if (!AN.index || AN.index.building || !AN.index.at || Date.now() - AN.index.at > 60000) {
        anStep(tr('Проверяю, что нового в папке'));
        try {
          AN.index = await call(studio.analyst.index());
        } catch (err) {
          if (err.code === 'cancelled' || my !== AN.ctrl) throw err;
          anStep(anErr(err));
        }
      }
    }
    if (my !== AN.ctrl) return false;
    const tools = root ? anTools() : [];
    const messages = [{ role: 'system', content: await anSystem(root) }, ...history, { role: 'user', content: text }];
    for (let step = 0; step <= AN_STEPS; step++) {
      if (my !== AN.ctrl) return false;
      if (step === 0) anStep(AN.server === 'ready' ? tr('Думаю') : tr('Загружаю модель в память, это может занять несколько минут'));
      const last = step === AN_STEPS;
      const r = await call(studio.analyst.complete(anFit(messages, think), last ? [] : tools, think ? 12000 : 6000, think));
      if (my !== AN.ctrl) return false;
      if (r.timings && r.timings.tps) tps = r.timings.tps;
      if (r.tool_calls.length && !last) {
        messages.push({ role: 'assistant', content: r.content || '', tool_calls: r.tool_calls });
        for (const c of r.tool_calls) {
          let args = {};
          try {
            args = JSON.parse(c.function.arguments || '{}');
          } catch {
            /* пустые */
          }
          let out;
          try {
            out = await anRun(c.function.name, args, sources);
          } catch (err) {
            out = { text: (LANG === 'en' ? 'Error: ' : 'Ошибка: ') + anErr(err) };
          }
          if (my !== AN.ctrl) return false;
          messages.push({ role: 'tool', tool_call_id: c.id, content: out.text.slice(0, 40000) });
        }
        continue;
      }
      answer = anClean(r.content);
      if (!answer && r.finish === 'length') answer = tr('Ответ не уместился. Спросите короче или выключите "Думать дольше".');
      break;
    }
    if (!answer) answer = tr('Аналитик не дал ответа. Попробуйте спросить иначе.');
    AN.msgs.push({ role: 'ai', text: answer, sources: anSources(answer, sources), steps: AN.live.steps.slice(-30), tps, dur: Date.now() - AN.live.started, at: Date.now() });
    if (S.view !== 'analyst') toast(tr('Аналитик ответил. Раздел "Аналитик".'));
  } catch (err) {
    if (my !== AN.ctrl) return false;
    AN.msgs.push({ role: 'ai', text: err.code === 'cancelled' ? tr('Остановлено.') : anErr(err), err: true, at: Date.now() });
  } finally {
    if (my === AN.ctrl) {
      AN.busy = false;
      AN.live = null;
      anSaveLog();
      anDraw(true);
    }
  }
  return true;
}

function anStop() {
  if (!AN.busy) return;
  AN.ctrl++;
  studio.analyst.abort();
  AN.msgs.push({ role: 'ai', text: tr('Остановлено.'), err: true, at: Date.now() });
  AN.busy = false;
  AN.live = null;
  anSaveLog();
  anDraw(true);
}

function anClean(t) {
  return String(t || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*?<\/think>/, '').trim();
}

// Источники: файлы в квадратных скобках из ответа, а если их нет, всё прочитанное.
function anSources(answer, seen) {
  const cited = new Set();
  for (const m of answer.matchAll(/\[([^\]\n]{1,240}?\.[A-Za-z0-9]{1,6})\]/g)) cited.add(m[1].trim());
  const list = cited.size ? [...cited] : [...seen];
  return list.slice(0, 20);
}

// ---------- окно ----------

function anDraw(stick) {
  const log = $('an-log');
  if (!log) return;
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.innerHTML = '';
  if (!anReady()) {
    log.append(h('div', { class: 'log-empty' },
      h('div', { text: tr('Аналитик не скачан.') }),
      h('div', { class: 'muted', text: tr('Это большая модель для документов, работает на этом компьютере. Скачать: Настройки, Нейросети, карточка "Аналитик".') }),
      h('div', {}, h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Открыть настройки'), onclick: () => openSettings('ai', 'analyst-card') }))));
  } else if (!AN.msgs.length && !AN.live) {
    log.append(h('div', { class: 'log-empty' },
      h('div', { text: tr('Спросите о документах в доверенной папке.') }),
      h('div', { class: 'muted', text: tr('Например: "Сравни два последних договора и найди отличия", "Сколько всего мы потратили по счетам за ноябрь?", "Сделай краткую выжимку отчёта и сохрани её".') })));
  }
  for (const m of AN.msgs) log.append(anBubble(m));
  if (AN.live) log.append(anLiveBubble());
  anDrawHead();
  const busy = AN.busy;
  $('an-send').hidden = busy;
  $('an-stop').hidden = !busy;
  if (stick || near) log.scrollTop = log.scrollHeight;
}

function anBubble(m) {
  const mine = m.role === 'user';
  const body = mine ? h('div', { class: 'msg-text' }, linkify(m.text)) : m.err ? h('p', { class: 'muted', text: m.text }) : renderMarkdown(m.text);
  let meta = null;
  if (!mine && !m.err) {
    const id = 'an' + m.at;
    const save = h('button', { class: 'mini', type: 'button', text: tr('сохранить отчётом'), title: tr('Новый файл .md в папке "Отчёты Аналитика"') });
    save.addEventListener('click', () => anSaveDialog(tr('Отчёт Аналитика'), m.text, false));
    const copy = h('button', { class: 'mini', type: 'button', text: tr('копировать') });
    copy.addEventListener('click', async () => {
      await call(studio.app.copy(m.text));
      copy.textContent = tr('скопировано');
      setTimeout(() => (copy.textContent = tr('копировать')), 1500);
    });
    const how = m.steps && m.steps.length ? h('button', { class: 'mini', type: 'button', text: tr('ход работы') }) : null;
    const stepsBox = how ? h('div', { class: 'an-steps muted small', hidden: true }, ...m.steps.map((s) => h('div', { text: s }))) : null;
    if (how) how.addEventListener('click', () => (stepsBox.hidden = !stepsBox.hidden));
    meta = h('div', { class: 'col gap-s' },
      m.sources && m.sources.length ? h('div', { class: 'an-src' }, h('span', { class: 'muted small', text: tr('Источники:') }),
        ...m.sources.map((rel) => h('button', { class: 'chip an-chip', type: 'button', title: tr('Открыть файл'), text: rel.split('/').pop(), onclick: () => anOpenFile(rel) }))) : null,
      h('div', { class: 'ai-meta row gap-s' },
        typeof sayButton === 'function' ? sayButton(id, m.text) : null,
        m.dur ? h('span', { text: tr('ответ за {0} с', Math.round(m.dur / 1000)) }) : null,
        m.tps ? h('span', { text: tr('{0} токенов в секунду', String(m.tps).replace('.', ',')) }) : null,
        how, copy, save),
      stepsBox);
  }
  const row = h('div', { class: 'ai-msg ' + (mine ? 'is-user' : 'is-ai') },
    h('div', { class: 'ai-who', text: mine ? (m.from === 'helper' ? tr('Вы, через помощника') : S.me ? S.me.name : tr('Вы')) : tr('Аналитик') }),
    body,
    meta);
  if (!mine && !m.err && typeof sayWatch === 'function') sayWatch(row, 'an' + m.at);
  return row;
}

function anLiveBubble() {
  const steps = AN.live.steps;
  return h('div', { class: 'ai-msg is-ai is-live' },
    h('div', { class: 'ai-who', text: tr('Аналитик') }),
    h('div', { class: 'ai-thinking' }, h('span', { text: steps.length ? steps[steps.length - 1] : tr('Думает') }), h('span', { class: 'ai-dots' }, h('i'), h('i'), h('i'))),
    steps.length > 1 ? h('div', { class: 'an-steps muted small' }, ...steps.slice(-6, -1).map((s) => h('div', { text: s }))) : null,
    h('div', { class: 'ai-meta' }, h('span', { id: 'an-live-timer', text: anLiveLabel() })));
}

function anLiveLabel() {
  if (!AN.live) return '';
  const s = Math.round((Date.now() - AN.live.started) / 1000);
  return s < 60 ? tr('{0} с', s) : tr('{0} мин {1} с', Math.floor(s / 60), s % 60);
}

function anTick() {
  clearInterval(AN.timer);
  AN.timer = setInterval(() => {
    if (!AN.live) {
      clearInterval(AN.timer);
      return;
    }
    const t = $('an-live-timer');
    if (t) t.textContent = anLiveLabel();
  }, 1000);
}

async function anOpenFile(rel) {
  try {
    await hpF(studio.hfiles.open(rel));
  } catch (err) {
    toast(anErr(err));
  }
}

function anDrawHead() {
  const sub = $('an-sub');
  if (!sub) return;
  const ix = AN.index;
  const root = HP && HP.s ? HP.s.helperRoot : '';
  let t = '';
  if (!anReady()) t = '';
  else if (!root) t = tr('Папка с документами не выбрана: Настройки, Нейросети, карточка "Аналитик".');
  else if (ix && ix.building) t = ix.total ? tr('Читаю документы: {0} из {1}', ix.done || 0, ix.total) : tr('Проверяю документы...');
  else if (ix && ix.error) t = anErr({ code: ix.error });
  else if (ix) t = tr('В поиске документов: {0}', ix.files || 0) + (ix.failed && ix.failed.length ? tr(', не прочитались: {0}', ix.failed.length) : '');
  if (AN.server === 'loading') t = (t ? t + '. ' : '') + tr('Модель загружается в память.');
  sub.textContent = t;
  const upd = $('an-reindex');
  if (upd) {
    upd.hidden = !anReady() || !root;
    upd.textContent = ix && ix.building ? tr('Остановить чтение') : tr('Обновить документы');
  }
}

async function anOpen() {
  await anLoad();
  anDraw(true);
  if (!anReady()) return;
  setTimeout(() => $('an-text') && $('an-text').focus(), 50);
  if (HP && HP.s && HP.s.helperRoot && (!AN.index || (!AN.index.building && (!AN.index.at || Date.now() - AN.index.at > 600000)))) anReindex(true);
}

async function anReindex(quiet) {
  if (AN.index && AN.index.building) {
    studio.analyst.stopIndex();
    return;
  }
  try {
    AN.index = await call(studio.analyst.index());
    if (!quiet) toast(tr('Документы обновлены: {0}.', AN.index.files || 0));
  } catch (err) {
    if (!quiet && err.code !== 'cancelled') toast(anErr(err));
  }
  anDrawHead();
}

// Вопрос от голосового помощника: открыть окно и спросить.
async function anFromHelper(question) {
  if (!anReady()) await anLoad();
  if (!anReady()) return { ok: false, say: AN_ERRORS.analyst_not_installed };
  if (AN.busy) return { ok: false, say: tr('Аналитик ещё думает над прошлым вопросом. Ответ будет в его окне.') };
  setView('analyst');
  anAsk(question, { from: 'helper' });
  return { ok: true, say: tr('Вопрос у Аналитика. Ответ появится в его окне.') };
}

// ---------- Настройки, вкладка "Нейросети" ----------

async function anLoad() {
  try {
    AN.list = await call(studio.analyst.list());
    if (AN.list.installed) AN.index = (await call(studio.analyst.state()).catch(() => null)) || AN.index;
  } catch {
    return;
  }
  const b = $('rail-analyst');
  if (b) b.hidden = !AN.list.installed;
  anSettings();
}

function anSettings() {
  const box = $('analyst-settings');
  if (!box || !AN.list) return;
  box.innerHTML = '';
  const L = AN.list;
  const s = (HP && HP.s) || {};
  box.append(h('p', { class: 'muted small', text: tr('Большая модель для документов: читает файлы доверенной папки (txt, docx, xlsx, pptx, pdf, odt и другие), ищет в них по смыслу, сравнивает, считает и делает выводы со ссылками на файлы. По просьбе сохраняет отчёт новым файлом в папку "{0}". Существующие файлы не трогает. Аналитик голосом не управляется: у него своё окно, а голосовой помощник может передать ему вопрос. Работает только на этом компьютере, документы никуда не отправляются.', L.reports) }));
  if (!L.supported) {
    box.append(h('p', { class: 'muted small', text: HP_ERRORS.helper_unsupported }));
    return;
  }
  const row = h('div', { class: 'row gap-s tts-actions' });
  const pr = AN.progress;
  if (pr || L.busy) {
    let text = tr('подготовка...');
    if (pr && pr.phase === 'engine') text = tr('движок и модуль PDF: {0} из {1}', Math.round((pr.got || 0) / 1048576) + tr(' МБ'), Math.round((pr.size || 0) / 1048576) + tr(' МБ'));
    else if (pr && pr.phase === 'embed') text = tr('модель поиска: {0} из {1}', Math.round((pr.got || 0) / 1048576) + tr(' МБ'), Math.round((pr.size || 0) / 1048576) + tr(' МБ'));
    else if (pr && pr.phase === 'check') text = tr('проверяю скачанное...');
    else if (pr && pr.phase === 'unpack') text = tr('распаковка...');
    else if (pr && pr.size) text = tr('{0} из {1}', ((pr.got || 0) / 1073741824).toFixed(1).replace('.', ','), anGb(pr.size));
    const pct = pr && pr.size && pr.phase === 'download' ? Math.min(100, Math.round(((pr.got || 0) / pr.size) * 100)) : 0;
    row.append(h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'muted small', text }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Пауза'), title: tr('Скачанное сохранится, потом можно продолжить'), onclick: () => studio.analyst.cancel() }));
    box.append(row);
    return;
  }
  if (!L.installed) {
    const partly = L.size < L.total;
    row.append(h('button', { class: 'btn btn-s btn-accent', type: 'button', text: partly ? tr('Докачать Аналитика (ещё {0})', anGb(L.size)) : tr('Скачать Аналитика ({0})', anGb(L.size)), onclick: anInstallAsk }));
    box.append(row, h('p', { class: 'muted small', text: tr('Нужно: от 24 ГБ оперативной памяти (лучше 32 ГБ и видеокарта от 8 ГБ), SSD и около 40 ГБ на диске. Перед скачиванием студия проверит этот компьютер.') }));
    return;
  }
  row.append(h('span', { class: 'tag', text: tr('скачан') }),
    h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Открыть Аналитика'), onclick: () => setView('analyst') }),
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Удалить'), onclick: anRemove }));
  box.append(row);
  box.append(checkOf(tr('Использовать видеокарту (быстрее, но пока Аналитик думает, в игре ей останется меньше памяти)'), s.analystGpu !== false, async (v) => {
    try {
      HP.s = await call(studio.settings.set({ analystGpu: v }));
    } catch (err) {
      toast(anErr(err));
    }
    anSettings();
  }));
  box.append(h('p', { class: 'muted small', text: tr('Модель загружается в память при первом вопросе (до нескольких минут) и выгружается через 5 минут без вопросов. Пока она в памяти, игры и тяжёлые программы будут работать хуже.') }));

  // Доверенная папка: та же, что у голосового помощника.
  const rootBox = h('div', { class: 'field' }, h('span', { text: tr('Папка с документами') }));
  if (s.helperRoot) {
    rootBox.append(h('div', { class: 'row gap-s hp-app' },
      h('span', { class: 'grow small hp-root', text: s.helperRoot, title: s.helperRoot }),
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Сменить'), onclick: () => hpPickRoot().then(anLoad) })));
    const ix = AN.index;
    let t = tr('Документы ещё не прочитаны. Это случится при первом открытии Аналитика.');
    if (ix && ix.building) t = ix.total ? tr('Читаю документы: {0} из {1}', ix.done || 0, ix.total) : tr('Проверяю документы...');
    else if (ix && ix.files) t = tr('В поиске документов: {0}, фрагментов: {1}.', ix.files, ix.chunks || 0);
    rootBox.append(h('p', { class: 'small', text: t }));
    if (ix && ix.failed && ix.failed.length) {
      rootBox.append(h('p', { class: 'muted small', text: tr('Не прочитались: {0}', ix.failed.slice(0, 8).map((f) => f.rel.split('/').pop() + ' (' + anErr({ code: f.err }).replace(/\.$/, '').toLowerCase() + ')').join(', ') + (ix.failed.length > 8 ? '...' : '')) }));
    }
    rootBox.append(h('p', { class: 'muted small', text: tr('Это доверенная папка голосового помощника. Аналитик читает все документы в ней и во вложенных папках. Сканы без текстового слоя он не видит.') }));
  } else {
    rootBox.append(h('div', { class: 'row gap-s' }, h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Выбрать папку'), onclick: () => hpPickRoot().then(anLoad) })),
      h('p', { class: 'muted small', text: tr('Без папки Аналитик отвечает как обычный помощник, без документов.') }));
  }
  box.append(rootBox);
}

// Предупреждение перед скачиванием: что нужно и что есть на этом компьютере.
async function anInstallAsk() {
  let c;
  try {
    c = AN.check = await call(studio.analyst.check());
  } catch (err) {
    toast(anErr(err));
    return;
  }
  const n = c.need;
  const yes = (ok) => (ok === null ? '' : ok ? tr(' (хватает)') : tr(' (мало)'));
  const gpu = c.vramGb === null ? tr('видеокарта не найдена') : tr('{0}, {1} ГБ', c.gpuName || tr('видеокарта'), String(c.vramGb).replace('.', ','));
  let verdict;
  let can = true;
  if (!c.ramMin) {
    verdict = tr('Не потянет: нужно хотя бы {0} ГБ оперативной памяти, а здесь {1} ГБ.', n.minRamGb, String(c.ramGb).replace('.', ','));
    can = false;
  } else if (c.diskOk === false) {
    verdict = tr('Не хватает места на диске: нужно около {0} ГБ, свободно {1} ГБ. Освободите место и попробуйте снова.', c.needDiskGb, c.diskGb);
    can = false;
  } else if (c.ramOk && c.vramOk) verdict = tr('Этот компьютер подходит: ответы будут достаточно быстрыми.');
  else if (c.ramOk) verdict = tr('Запустится, видеокарта слабее рекомендуемой: ответы медленнее, примерно 5-10 слов в секунду.');
  else verdict = tr('Запустится, но медленно: примерно 2-5 слов в секунду, длинный разбор займёт несколько минут.');
  const body = h('div', { class: 'col gap-s an-need' },
    h('p', { class: 'small', text: tr('Аналитик большой: скачать нужно {0}. Пока он думает, ему нужно около 18 ГБ памяти (оперативной и видеокарты вместе).', anGb(AN.list.size)) }),
    h('div', { class: 'an-need-row' }, h('b', { text: tr('Рекомендуется') }), h('span', { text: tr('{0} ГБ оперативной памяти, видеокарта от {1} ГБ, SSD, {2} ГБ на диске. Примерно 15-25 слов в секунду.', n.ramGb, n.vramGb, n.diskGb) })),
    h('div', { class: 'an-need-row' }, h('b', { text: tr('Минимум') }), h('span', { text: tr('{0} ГБ оперативной памяти, видеокарта не обязательна, SSD, {1} ГБ на диске. Примерно 2-5 слов в секунду, первый запуск несколько минут.', n.minRamGb, n.diskGb) })),
    h('div', { class: 'an-need-row' }, h('b', { text: tr('Этот компьютер') }), h('span', { text: [
      tr('память {0} ГБ', String(c.ramGb).replace('.', ',')) + (c.ramOk ? yes(true) : c.ramMin ? tr(' (хватает на минимум)') : yes(false)),
      gpu + yes(c.vramOk),
      c.diskGb === null ? '' : tr('свободно на диске {0} ГБ', c.diskGb) + yes(c.diskOk),
    ].filter(Boolean).join(', ') })),
    h('p', { class: can ? 'small' : 'small an-bad', text: verdict }),
    can ? h('p', { class: 'muted small', text: tr('На жёстком диске (HDD) модель будет загружаться очень долго. Скорость указана примерно, она зависит от процессора и памяти. Скачивание можно поставить на паузу и продолжить позже.') }) : null);
  if (!can) {
    await modal({ title: tr('Аналитик'), body, ok: tr('Понятно'), single: true, wide: true });
    return;
  }
  if (!(await modal({ title: tr('Скачать Аналитика?'), body, ok: tr('Скачать'), wide: true }))) return;
  AN.progress = { phase: 'download', got: 0, size: AN.list.size };
  anSettings();
  try {
    AN.list = await call(studio.analyst.install());
    toast(tr('Аналитик скачан. Он слева, под помощником.'));
  } catch (err) {
    if (err.code !== 'cancelled') toast(anErr(err));
    else toast(tr('Скачивание на паузе. Нажмите "Докачать", когда будет удобно.'));
  } finally {
    AN.progress = null;
  }
  anLoad();
}

async function anRemove() {
  if (!(await modal({ title: tr('Удалить Аналитика?'), body: tr('Модели и прочитанные документы удалятся с компьютера (около {0}). Ваши документы и сохранённые отчёты останутся на месте. Скачать Аналитика можно снова.', anGb(AN.list.total)), ok: tr('Удалить'), danger: true }))) return;
  try {
    AN.list = await call(studio.analyst.remove());
    AN.index = null;
  } catch (err) {
    toast(anErr(err));
  }
  anLoad();
  if (typeof hpLoad === 'function') hpLoad();
}

// ---------- подключение ----------

{
  if (typeof SECTION_NAMES === 'object' && SECTION_NAMES) SECTION_NAMES.analyst = tr('Аналитик');
  const b = $('rail-analyst');
  if (b) b.querySelector('.ico').innerHTML = AN_ICON;
  // Раздел открыли: кнопкой слева, голосом ("открой Аналитика") или по вопросу от помощника.
  const pane = document.querySelector('[data-view-pane="analyst"]');
  if (pane) {
    new MutationObserver(() => {
      if (!pane.hidden) anOpen();
    }).observe(pane, { attributes: true, attributeFilter: ['hidden'] });
  }
  for (const b of document.querySelectorAll('.rail-me, .rail-set')) b.addEventListener('click', anLoad);
  const form = $('an-composer');
  const ta = $('an-text');
  if (form && ta) {
    const grow = () => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(200, ta.scrollHeight) + 'px';
    };
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const t = ta.value.trim();
      if (!t || AN.busy) return;
      ta.value = '';
      grow();
      if (!(await anAsk(t))) ta.value = t;
    });
    $('an-stop').addEventListener('click', anStop);
  }
  const think = $('an-think');
  if (think) {
    think.checked = localStorage.getItem('tw.analyst.think') === '1';
    AN.think = think.checked;
    think.addEventListener('change', () => {
      AN.think = think.checked;
      localStorage.setItem('tw.analyst.think', AN.think ? '1' : '0');
    });
  }
  const re = $('an-reindex');
  if (re) re.addEventListener('click', () => anReindex(false));
  const clear = $('an-clear');
  if (clear) {
    clear.addEventListener('click', async () => {
      if (AN.busy || !AN.msgs.length) return;
      if (!(await modal({ title: tr('Начать новый разговор?'), body: tr('Прошлый разговор с Аналитиком сотрётся. Сохранённые отчёты останутся.'), ok: tr('Начать') }))) return;
      AN.msgs = [];
      anSaveLog();
      anDraw(true);
    });
  }
}

studio.analyst.onState((d) => {
  AN.server = d && d.state ? d.state : 'stopped';
  if (AN.live && AN.server === 'ready') anStep(tr('Модель загружена, думаю'));
  anDrawHead();
});

studio.analyst.onIndex((st) => {
  AN.index = st;
  anDrawHead();
  if (S.view === 'profile') anSettings();
});

let anProgTimer = 0;
studio.helper.onProgress((p) => {
  if (!p || p.id !== 'analyst') return;
  AN.progress = p;
  if (anProgTimer) return;
  anProgTimer = setTimeout(() => {
    anProgTimer = 0;
    anSettings();
  }, 250);
});

anLoadLog();
anLoad();
