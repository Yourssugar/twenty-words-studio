'use strict';
// Язык интерфейса. Строки в коде пишутся по-русски и проходят через tr('...'),
// перевод берётся из src/i18n/en.js по точному совпадению. Нет перевода: остаётся русский.
// {0}, {1} в строке: подстановки, tr('Скачано: {0}', name).

const EN = require('../renderer/en');

let lang = 'ru';

function setLang(l) {
  lang = l === 'en' ? 'en' : 'ru';
}

function tr(s, ...args) {
  let out = (lang === 'en' && Object.prototype.hasOwnProperty.call(EN, s) && EN[s]) || s;
  if (args.length) out = out.replace(/\{(\d+)\}/g, (m, i) => (args[i] === undefined || args[i] === null ? '' : String(args[i])));
  return out;
}

// auto: русский, если Windows на русском, белорусском или украинском, иначе английский.
function pickLang(setting, locale) {
  if (setting === 'ru' || setting === 'en') return setting;
  return /^(ru|be|uk)/i.test(String(locale || '')) ? 'ru' : 'en';
}

module.exports = { tr, setLang, pickLang, getLang: () => lang };
