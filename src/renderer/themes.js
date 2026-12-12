'use strict';
// Оформление делится на две части:
//   1. Картинка главной (THEMES): фон главной и экрана входа, частицы, свои цвета.
//      Сезонные палитры и фоны взяты из Twenty Words Launcher, остальные лежат
//      в assets/themes/themes.json (см. loadExtraThemes).
//   2. Тема приложения (APP_THEMES): цвета, фон страниц и вид панелей во всех разделах.
//      "Под картинку главной" берёт цвета из выбранной картинки, как было раньше.

const THEMES = [
  {
    id: 'spring',
    name: tr('Весна'),
    vars: { '--bg': '#121a16', '--panel': '#1a2620', '--panel-2': '#22342b', '--line': '#31503f', '--muted': '#97b8a6', '--accent': '#3ccf91', '--accent-ink': '#05170e' },
    bg: 'spring',
  },
  {
    id: 'summer',
    name: tr('Лето'),
    vars: { '--bg': '#0e1a22', '--panel': '#13262f', '--panel-2': '#1b3440', '--line': '#285063', '--muted': '#90b7c6', '--accent': '#ffb703', '--accent-ink': '#1a1200' },
    bg: 'summer',
  },
  {
    id: 'autumn',
    name: tr('Осень'),
    vars: { '--bg': '#1a120c', '--panel': '#261a12', '--panel-2': '#35241a', '--line': '#4d3424', '--muted': '#b89f8a', '--accent': '#e67e22', '--accent-ink': '#1d0e02' },
    bg: 'autumn',
  },
  {
    id: 'winter',
    name: tr('Зима'),
    vars: { '--bg': '#0f1724', '--panel': '#172234', '--panel-2': '#203048', '--line': '#2f4462', '--muted': '#8fa3bf', '--accent': '#4fa3ff', '--accent-ink': '#08111f' },
    bg: 'winter',
  },
];

// Темы приложения. deco: фон страниц (glow, grid, aurora, dots, lines, none),
// glass: полупрозрачные панели, alt: второй цвет для подсветки фона, font: mono для заголовков.
const APP_THEMES = [
  { id: 'match', name: tr('Под картинку главной'), deco: 'glow', glass: true },
  {
    id: 'workshop', name: tr('Мастерская'), deco: 'grid', alt: '#d9733b',
    vars: { '--bg': '#0f1012', '--panel': '#15161a', '--panel-2': '#1b1d22', '--line': '#2a2d35', '--muted': '#8b8e98', '--accent': '#e9a23b', '--accent-ink': '#1b1305', '--text': '#e8e6e1' },
  },
  {
    id: 'midnight', name: tr('Полночь'), deco: 'aurora', glass: true, alt: '#b26cff',
    vars: { '--bg': '#0a0c19', '--panel': '#10132a', '--panel-2': '#171b37', '--line': '#272d55', '--muted': '#8f96c4', '--accent': '#7c8cff', '--accent-ink': '#0a0d24', '--text': '#e6e8f7' },
  },
  {
    id: 'neon', name: tr('Неон'), deco: 'lines', glass: true, alt: '#ff3fa4',
    vars: { '--bg': '#07080c', '--panel': '#0d0f16', '--panel-2': '#131622', '--line': '#21263a', '--muted': '#8a93ad', '--accent': '#22e3d3', '--accent-ink': '#001a18', '--text': '#e4f4f6' },
  },
  {
    id: 'forest', name: tr('Лес'), deco: 'glow', alt: '#3fb68b',
    vars: { '--bg': '#0c120e', '--panel': '#121b15', '--panel-2': '#18241c', '--line': '#27392c', '--muted': '#93ab98', '--accent': '#8fd456', '--accent-ink': '#0f1a05', '--text': '#e6efe7' },
  },
  {
    id: 'sunset', name: tr('Закат'), deco: 'aurora', glass: true, alt: '#d6458f',
    vars: { '--bg': '#150c11', '--panel': '#1f1219', '--panel-2': '#2a1823', '--line': '#432737', '--muted': '#bb97a8', '--accent': '#ff7a59', '--accent-ink': '#250c05', '--text': '#f4e6ea' },
  },
  {
    id: 'ocean', name: tr('Глубина'), deco: 'dots', glass: true, alt: '#3b82f6',
    vars: { '--bg': '#061417', '--panel': '#0b1d21', '--panel-2': '#10282d', '--line': '#1c4048', '--muted': '#8db3b8', '--accent': '#35d0c0', '--accent-ink': '#032320', '--text': '#e3f2f2' },
  },
  {
    id: 'coffee', name: tr('Кофейня'), deco: 'dots', alt: '#a8643c',
    vars: { '--bg': '#14100d', '--panel': '#1c1612', '--panel-2': '#251d17', '--line': '#3b2f25', '--muted': '#b0a08f', '--accent': '#d9a066', '--accent-ink': '#1d1206', '--text': '#f0e7dd' },
  },
  {
    id: 'sakura', name: tr('Сакура'), deco: 'glow', glass: true, alt: '#b48cff',
    vars: { '--bg': '#140e14', '--panel': '#1c141c', '--panel-2': '#261a26', '--line': '#3d2b3d', '--muted': '#b9a0b6', '--accent': '#ff8fb8', '--accent-ink': '#2a0a17', '--text': '#f5e8f0' },
  },
  {
    id: 'terminal', name: tr('Терминал'), deco: 'lines', font: 'mono', alt: '#00b3ff',
    vars: { '--bg': '#050805', '--panel': '#0a0f0a', '--panel-2': '#0f170f', '--line': '#1d2c1d', '--muted': '#7fa37f', '--accent': '#3cff6e', '--accent-ink': '#001a07', '--text': '#d6f5d9' },
  },
  {
    id: 'graphite', name: tr('Графит'), deco: 'none', alt: '#8a94a6',
    vars: { '--bg': '#111214', '--panel': '#17181b', '--panel-2': '#1d1f23', '--line': '#2d3036', '--muted': '#9a9da5', '--accent': '#d8dde6', '--accent-ink': '#111214', '--text': '#eceef1' },
  },
];
let APP_THEME_ID = 'match';

// Темы из assets/themes/themes.json (их проверяет главный процесс) встают после сезонных.
async function loadExtraThemes() {
  try {
    const list = await call(studio.app.themes());
    for (const t of list) if (!THEMES.some((x) => x.id === t.id)) THEMES.push(t);
  } catch {}
}

// «По сезону»: весна с марта, лето с июня, осень с сентября, зима с декабря.
function seasonNow(d = new Date()) {
  const m = d.getMonth();
  if (m >= 2 && m <= 4) return 'spring';
  if (m >= 5 && m <= 7) return 'summer';
  if (m >= 8 && m <= 10) return 'autumn';
  return 'winter';
}

function resolveTheme(id) {
  const real = id === 'auto' || !id ? seasonNow() : id;
  return THEMES.find((t) => t.id === real) || THEMES.find((t) => t.id === seasonNow());
}

// Цвета темы приложения; "Под картинку главной" берёт их у картинки.
function appThemeVars(a, pic) {
  if (a && a.vars) return a.vars;
  const t = pic || resolveTheme(document.documentElement.dataset.theme || 'auto');
  return { '--text': '#e8e6e1', ...t.vars };
}

// id: картинка главной; appId: тема приложения (не передан: остаётся прежняя).
function applyTheme(id, appId) {
  const t = resolveTheme(id);
  if (appId !== undefined) APP_THEME_ID = APP_THEMES.some((a) => a.id === appId) ? appId : 'match';
  const a = APP_THEMES.find((x) => x.id === APP_THEME_ID) || APP_THEMES[0];
  const root = document.documentElement;
  for (const th of [...THEMES, ...APP_THEMES]) for (const k of Object.keys(th.vars || {})) root.style.removeProperty(k);
  root.style.removeProperty('--accent-alt');
  for (const [k, v] of Object.entries(appThemeVars(a, t))) root.style.setProperty(k, v);
  if (a.alt) root.style.setProperty('--accent-alt', a.alt);
  root.style.setProperty('--theme-bg', t.bg ? `url("../assets/themes/${t.bg}.webp")` : 'none');
  root.dataset.theme = t.id;
  root.dataset.app = a.id;
  root.dataset.deco = a.deco || 'glow';
  root.classList.toggle('app-glass', !!a.glass);
  root.classList.toggle('app-mono', a.font === 'mono');
  if (typeof paintViewMark === 'function') paintViewMark();
  return t;
}

// Значок раздела на фоне страницы: крупный контур иконки раздела цветом темы.
// Рисуется картинкой в фоне самого раздела, поэтому не мешает ни прокрутке, ни окнам.
const VIEW_MARKS = { chat: 'chat', projects: 'files', assistant: 'spark', contrib: 'chart', materials: 'box', bugs: 'bug', tools: 'tools', admin: 'shield', profile: 'gear', analyst: 'chip', pictures: 'image' };
function paintViewMark() {
  const root = document.documentElement;
  const view = typeof S !== 'undefined' && S.view ? S.view : '';
  // В настройках значок своей вкладки: профиль, приложение, нейросети.
  const tab = view === 'profile' && typeof SET !== 'undefined' ? { profile: 'user', app: 'gear', ai: 'chip' }[SET.tab] : '';
  const svg = typeof ICONS !== 'undefined' && ICONS[tab || VIEW_MARKS[view]];
  if (!svg) {
    root.style.setProperty('--view-mark', 'none');
    return;
  }
  const accent = getComputedStyle(root).getPropertyValue('--accent').trim() || '#e9a23b';
  const art = svg.replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" fill="none" stroke="${accent}" stroke-width="0.7" stroke-linecap="round" stroke-linejoin="round" opacity="0.06" `);
  root.style.setProperty('--view-mark', `url("data:image/svg+xml,${encodeURIComponent(art)}")`);
  root.dataset.view = view;
}
