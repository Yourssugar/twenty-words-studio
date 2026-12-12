'use strict';
// Язык интерфейса. Строки в коде пишутся по-русски и проходят через tr('...'),
// перевод лежит в src/i18n/en.js (ключ: русская строка целиком). Нет перевода: остаётся русский.
// {0}, {1}: подстановки, tr('Код отправлен на {0}.', email).
// Язык выбирается в Настройках, вкладка "Приложение", и меняется после перезапуска, поэтому здесь он постоянный.
// Загружается первым скриптом: дальше код уже зовёт tr() при загрузке.

const LANG = ((window.studio && window.studio.lang) || (window.twb && window.twb.lang)) === 'en' ? 'en' : 'ru';
const I18N = LANG === 'en' ? window.I18N_EN || {} : {};

function tr(s, ...args) {
  let out = (Object.prototype.hasOwnProperty.call(I18N, s) && I18N[s]) || s;
  if (args.length) out = out.replace(/\{(\d+)\}/g, (m, i) => (args[i] === undefined || args[i] === null ? '' : String(args[i])));
  return out;
}

document.documentElement.lang = LANG;

if (LANG === 'en') {
  // Даты и числа в коде форматируются с 'ru-RU': по-английски берём британский порядок (9 December, 24 часа).
  const swap = (loc) => (typeof loc === 'string' && /^ru/i.test(loc) ? 'en-GB' : loc);
  for (const [proto, name] of [[Date.prototype, 'toLocaleDateString'], [Date.prototype, 'toLocaleTimeString'], [Date.prototype, 'toLocaleString'], [Number.prototype, 'toLocaleString']]) {
    const orig = proto[name];
    proto[name] = function (loc, opts) {
      return orig.call(this, swap(loc), opts);
    };
  }
}

// Статичный текст из html: текст элементов и подсказки (placeholder, title, aria-label, alt).
function translateStatic(root) {
  if (LANG !== 'en') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const raw = n.nodeValue;
    const key = raw.trim();
    if (!key || !Object.prototype.hasOwnProperty.call(I18N, key)) continue;
    n.nodeValue = raw.replace(key, I18N[key]);
  }
  for (const el of root.querySelectorAll('[placeholder], [title], [aria-label], [alt]')) {
    for (const a of ['placeholder', 'title', 'aria-label', 'alt']) {
      const v = el.getAttribute(a);
      if (v && Object.prototype.hasOwnProperty.call(I18N, v)) el.setAttribute(a, I18N[v]);
    }
  }
  if (Object.prototype.hasOwnProperty.call(I18N, document.title)) document.title = I18N[document.title];
}
translateStatic(document.body);
