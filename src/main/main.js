// Главный процесс Twenty Words Studio.
// Интерфейс работает в песочнице и в сеть не ходит: все запросы к серверу
// делает этот процесс, а интерфейс вызывает только функции из preload.js.

const { tr, setLang, pickLang, getLang } = require('./i18n');
const { app, BrowserWindow, ipcMain, session, shell, clipboard, Notification, Menu, safeStorage, dialog, screen, powerMonitor, globalShortcut, desktopCapturer, powerSaveBlocker } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { StudioClient, normalizeServerUrl } = require('./client');
const { TurnBridge } = require('./turnbridge');
const { HopState } = require('./hop');
const { PttKey, SPEC_RE: PTT_SPEC_RE } = require('./pttkey');
const { AdminKey, runPttHelper } = require('./pttadmin');
const { ChatStore } = require('./chatstore');
const { Tools, registerScheme } = require('./tools');
const { Tts } = require('./tts');
const { Listen } = require('./listen');
const { Helper, MODELS: HELPER_MODELS } = require('./helper');
const { Whisper } = require('./whisper');
const { Analyst } = require('./analyst');
const { Images } = require('./images');
const { HelperFiles } = require('./helper-files');
const { HelperTimers } = require('./helper-timers');
const { HelperMemory } = require('./helper-memory');
const { Runner, schemePrivileges } = require('./runner');
const { setupUpdater } = require('./updater');
const { Music, musicPrivileges } = require('./music');
const { Browser } = require('./browser');
const { Tor, parseBridges, MODES: TOR_MODES } = require('./tor');
const { ServerRoute, ROUTE_MODES } = require('./serverroute');
const { Materials } = require('./materials');
const { Core } = require('./core');
const { RadioCatalog } = require('./radio');

const ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(__dirname, '..', 'renderer', 'index.html');
const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const DEV = !app.isPackaged || process.argv.includes('--dev');

let win = null;
let client = null;
let tools = null;
let tts = null; // голоса Piper для озвучки
let listen = null; // помощник слушает своё имя
let helperFiles = null; // доверенная папка помощника
let helperTimers = null; // таймеры и напоминания помощника
let helperMemory = null; // заметки помощника о пользователе
let helperTimersOn = false; // окно готово их получать
let helper = null; // голосовой помощник (llama.cpp на этом компьютере)
let whisper = null; // распознавание просьб помощнику на этом компьютере (whisper.cpp)
let analyst = null; // Аналитик: большая модель для документов доверенной папки
let images = null; // картинки по описанию (stable-diffusion.cpp)
let updater = null;
let runner = null;
let music = null;
let browser = null;
let torBrowser = null; // второй браузер: все вкладки через Tor (тот же browser.js, torOnly)
let tor = null; // Tor для Tor-браузера и запасного пути к серверу, скачивается по желанию (tor.js)
let route = null; // каким путём идти к серверу: напрямую или через Tor (serverroute.js)
let materials = null;
let core = null;
let radio = null;
let chatStore = null;
const MIN_SERVER = '0.10.0'; // сервер, который нужен этой версии приложения
const names = new Map(); // id -> имя, для текста уведомлений
let myLogin = '';
const aiStreams = new Map(); // чат ассистента -> AbortController текущего ответа
let myId = 0;

// ---------- настройки и токен ----------

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const config = readJson(path.join(ROOT, 'data', 'config.json'), {});
const THEME_IDS = ['auto', 'spring', 'summer', 'autumn', 'winter'];

// Дополнительные темы: assets/themes/themes.json + картинка фона рядом (id.webp).
// Цвета только #rrggbb и только из списка переменных ниже, так файл не может подмешать в страницу ничего лишнего.
const THEME_VARS = ['--bg', '--panel', '--panel-2', '--line', '--muted', '--accent', '--accent-ink', '--text'];
const THEME_FX = ['snow', 'leaves', 'petals', 'fireflies', 'dust', 'bubbles', 'deep', 'embers', 'rain', 'bokeh', 'none'];
function loadExtraThemes() {
  const dir = path.join(__dirname, '..', 'assets', 'themes');
  const j = readJson(path.join(dir, 'themes.json'), { themes: [] });
  const out = [];
  for (const t of Array.isArray(j.themes) ? j.themes : []) {
    if (!t || !/^[a-z0-9-]{1,40}$/.test(t.id || '') || THEME_IDS.includes(t.id) || out.some((x) => x.id === t.id)) continue;
    const vars = {};
    for (const k of THEME_VARS) if (/^#[0-9a-f]{6}$/i.test((t.vars || {})[k] || '')) vars[k] = t.vars[k];
    if (!vars['--bg'] || !vars['--accent']) continue;
    const bg = /^[a-z0-9-]{1,40}$/.test(t.bg || '') && fs.existsSync(path.join(dir, t.bg + '.webp')) ? t.bg : null;
    // Маленькая картинка для плитки в настройках: <bg>-thumb.webp, если есть.
    const thumb = bg && fs.existsSync(path.join(dir, bg + '-thumb.webp')) ? bg + '-thumb' : bg;
    out.push({ id: t.id, name: (typeof t.name === 'string' && t.name.slice(0, 40)) || t.id, vars, bg, thumb, fx: THEME_FX.includes(t.fx) ? t.fx : 'dust' });
  }
  return out;
}
const EXTRA_THEMES = loadExtraThemes();
THEME_IDS.push(...EXTRA_THEMES.map((t) => t.id));
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

// Настройки оформления, музыки и окон: ключ -> [проверка, значение по умолчанию].
const oneOf = (...v) => (x) => v.includes(x);
const isBool = (x) => typeof x === 'boolean';
const numIn = (lo, hi) => (x) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
const LOOK = {
  bgImage: [isBool, true], // картинка сезона на фоне
  // Тема приложения: цвета и фон всех разделов (список в renderer/themes.js, APP_THEMES).
  appTheme: [(x) => typeof x === 'string' && /^[a-z0-9-]{1,30}$/.test(x), 'match'],
  pageDeco: [isBool, true], // подсветка, узор и значок раздела на фоне страниц
  bgDim: [numIn(0, 90), 35], // затемнение картинки, %
  particles: [isBool, true], // сезонные частицы поверх картинки
  todayScreen: [isBool, true], // экран "Сегодня" при первом входе за день
  feedOpen: [isBool, true], // лента команды на главной развёрнута
  celebrate: [isBool, true], // короткий праздник при успехах
  coreMode: [oneOf('often', 'rare', 'off'), 'often'], // как часто появляется Юна
  yunaLook: [oneOf('a', 'b', 'c'), 'a'], // как выглядит Юна
  focusOrder: [(x) => Array.isArray(x) && x.length <= 8 && x.every((v) => typeof v === 'string' && /^[a-z]{1,20}$/.test(v)), []], // порядок блоков фокуса
  celebrated: [(x) => !!x && typeof x === 'object' && !Array.isArray(x) && JSON.stringify(x).length < 2000, {}], // что уже праздновали
  todayShown: [(x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x), ''],
  motion: [oneOf('auto', 'all', 'soft', 'off'), 'auto'], // анимации; auto: по настройке Windows
  zoom: [oneOf(90, 100, 110, 125), 100],
  uiSounds: [isBool, true],
  musicAuto: [isBool, false], // включать музыку при запуске
  musicPauseMin: [isBool, true], // пауза, когда окно свёрнуто
  musicPauseWeb: [isBool, true], // пауза, пока во встроенном браузере играет звук
  musicVolume: [numIn(0, 1), 0.5],
  musicSource: [oneOf('studio', 'folder', 'radio', 'ambient'), 'studio'],
  musicFolder: [(x) => typeof x === 'string' && x.length < 1000, ''],
  musicRadio: [numIn(0, 49), 0],
  musicAmbient: [oneOf('rain', 'wind', 'ocean', 'fire', 'pink', 'brown'), 'rain'],
  editorsMode: [oneOf('window', 'maximized', 'fullscreen'), 'window'],
  linksInBrowser: [isBool, true], // ссылки из чата: во встроенном браузере или в системном
  notifyOnly: [isBool, false], // уведомлять только о личных и @упоминаниях
  // Микрофон в звонке: open (включён, кнопка выключает) или ptt (только пока держишь клавишу).
  // Клавиша: KeyboardEvent.code (не зависит от раскладки), сочетание через "+" или кнопка
  // мыши, формат в pttkey.js.
  callMic: [oneOf('open', 'ptt'), 'open'],
  callPttKey: [(x) => typeof x === 'string' && PTT_SPEC_RE.test(x), 'ControlRight'],
  callPttAdmin: [isBool, false], // клавиша и в программах от администратора (pttadmin.js)
  callRelayOnly: [isBool, false], // звук только через сервер: проверить мост и coturn
  // Короткие соединения (обход замедления Cloudflare в России, hop.js): auto по проверке.
  callHop: [oneOf('auto', 'on', 'off'), 'auto'],
  // Tor: какие мосты брать (tor.js) и свои строки мостов, по одной в строке.
  torBridges: [oneOf(...TOR_MODES), 'auto'],
  torOwn: [(x) => typeof x === 'string' && x.length <= 20000, ''],
  // К серверу через Tor: auto, когда Cloudflare не отвечает; always; off (serverroute.js).
  serverTor: [oneOf(...ROUTE_MODES), 'auto'],
  gpuHigh: [isBool, true], // мощная видеокарта, если их две
  gpuAccel: [isBool, true], // аппаратное ускорение (выключать только при сбоях)
  lang: [oneOf('auto', 'ru', 'en'), 'ru'], // язык интерфейса: по умолчанию русский, auto по языку Windows; меняется после перезапуска
  // Камера и микрофон для инструментов: { grafika: { mic: 'allow', cam: 'deny' } }, решения человека
  toolPerms: [(x) => !!x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length <= 40 &&
    Object.entries(x).every(([id, v]) => /^[a-z0-9-]{1,32}$/.test(id) && v && typeof v === 'object' &&
      Object.entries(v).every(([k, d]) => ['mic', 'cam'].includes(k) && ['allow', 'deny'].includes(d))), {}],
  // Голосовой помощник: какая модель, сколько видеопамяти (МБ, 0: только процессор),
  // через сколько секунд без дела выгружать, горячая клавиша вне окна, читать ли ответы вслух.
  helperModel: [oneOf(...HELPER_MODELS.map((m) => m.id)), HELPER_MODELS[0].id],
  helperVram: [oneOf(0, 256, 512, 768, 1024, 1536, 2048), 0],
  helperIdle: [oneOf(30, 60, 180, 600), 60],
  helperGlobal: [isBool, false],
  helperSpeak: [isBool, true],
  // Отзываться на имя: слушать микрофон постоянно (и в свёрнутом окне, если включено).
  // Имя можно задать своё, несколько вариантов через запятую.
  helperWake: [isBool, false],
  helperWakeBg: [isBool, false],
  helperName: [(x) => typeof x === 'string' && x.trim().length >= 2 && x.length <= 60, 'Помощник'],
  // Программы: разрешить все установленные (и новые тоже), спрашивать ли перед запуском.
  helperAppsAll: [isBool, false],
  helperAppsAsk: [isBool, true],
  helperMemory: [isBool, true], // помощник сам записывает заметки о пользователе
  analystGpu: [isBool, true], // Аналитику можно видеокарту (llama.cpp сам решает, сколько)
  imagesGpu: [isBool, true], // картинки на видеокарте (иначе на процессоре, меньше и дольше)
  helperSttLocal: [isBool, false], // распознавать просьбы на компьютере всегда, а не только без связи
  // Доверенная папка помощника. Меняется только через окно выбора папки (helper:pickRoot).
  helperRoot: [(x) => typeof x === 'string' && x.length < 1000 && (x === '' || path.isAbsolute(x)), ''],
  // Что помощнику можно: разделы и чаты, писать сообщения, программы из списка, папки, интернет.
  helperPerms: [(x) => !!x && typeof x === 'object' && !Array.isArray(x) && Object.entries(x).every(([k, v]) => HELPER_PERMS.includes(k) && isBool(v)), {}],
};
const HELPER_PERMS = ['nav', 'send', 'apps', 'folders', 'web', 'projects'];
const HELPER_PERMS_DEF = { nav: true, send: false, apps: false, folders: false, web: false, projects: false };
// Программы и игры, которые помощник может запускать. Меняются только через окно выбора файла
// (helper:addApp), поэтому их нет в LOOK: путь из интерфейса сюда не попадает.
// Два вида: файл программы или ярлыка (path) и программа из меню Пуск (appId, из helper.scanApps).
const cleanApps = (v) =>
  (Array.isArray(v) ? v : [])
    .filter((a) => a && /^[0-9a-f]{10}$/.test(a.id || '') && (
      (typeof a.path === 'string' && /\.(exe|lnk|url)$/i.test(a.path) && path.isAbsolute(a.path)) ||
      (typeof a.appId === 'string' && a.appId.length <= 400 && !/["\u0000-\u001f]/.test(a.appId))))
    .slice(0, 300)
    .map((a) => (a.appId
      ? { id: a.id, name: String(a.name || '').trim().slice(0, 80) || 'App', appId: a.appId }
      : { id: a.id, name: String(a.name || '').trim().slice(0, 60) || path.basename(a.path), path: a.path.slice(0, 1000) }));
const cleanRadios = (v) =>
  (Array.isArray(v) ? v : [])
    .filter((r) => r && typeof r.url === 'string' && /^https?:\/\//i.test(r.url))
    .slice(0, 50)
    .map((r) => {
      const out = { name: String(r.name || '').slice(0, 60) || r.url.replace(/^https?:\/\//i, '').slice(0, 60), url: r.url.slice(0, 500) };
      if (typeof r.uuid === 'string' && /^[0-9a-f-]{36}$/.test(r.uuid)) out.uuid = r.uuid; // станция из каталога
      return out;
    });

function getSettings() {
  const s = readJson(settingsFile(), {});
  const out = {
    serverUrl: normalizeServerUrl(s.serverUrl) || normalizeServerUrl(config.serverUrl) || 'http://127.0.0.1:8787',
    notifications: s.notifications !== false,
    theme: THEME_IDS.includes(s.theme) ? s.theme : 'auto',
    musicRadios: cleanRadios(s.musicRadios),
  };
  for (const [k, [ok, def]] of Object.entries(LOOK)) out[k] = ok(s[k]) ? s[k] : def;
  out.helperPerms = { ...HELPER_PERMS_DEF, ...out.helperPerms };
  out.helperApps = cleanApps(s.helperApps);
  return out;
}

function saveSettings(patch) {
  const next = { ...readJson(settingsFile(), {}), ...patch };
  writeJson(settingsFile(), next);
  return getSettings();
}

// Токен входа шифруется средствами Windows (DPAPI) через safeStorage:
// скопированный на другой компьютер файл расшифровать нельзя.
// Если шифрование недоступно, токен живёт только в памяти до закрытия программы.
const tokenFile = () => path.join(app.getPath('userData'), 'session.bin');
let memoryToken = null;
const tokenStore = {
  load() {
    if (!safeStorage.isEncryptionAvailable()) return memoryToken;
    try {
      return safeStorage.decryptString(fs.readFileSync(tokenFile()));
    } catch {
      return null;
    }
  },
  save(token) {
    memoryToken = token;
    if (!safeStorage.isEncryptionAvailable()) return;
    fs.mkdirSync(path.dirname(tokenFile()), { recursive: true });
    fs.writeFileSync(tokenFile(), safeStorage.encryptString(token), { mode: 0o600 });
  },
  clear() {
    memoryToken = null;
    try {
      fs.unlinkSync(tokenFile());
    } catch {
      /* файла нет */
    }
  },
};

// ---------- видеокарта ----------

// Значения на момент запуска: видеокарта и ускорение меняются только перезапуском.
let STARTUP = { gpuHigh: true, gpuAccel: true };

// Windows выбирает видеокарту для программы по записи в реестре пользователя (то же
// самое делает "Параметры, Дисплей, Графика"). 2: высокая производительность.
// Флаг Chromium force_high_performance_gpu просит о том же изнутри.
function setWindowsGpuPreference(high) {
  if (process.platform !== 'win32') return;
  const key = 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences';
  const args = high
    ? ['add', key, '/v', process.execPath, '/t', 'REG_SZ', '/d', 'GpuPreference=2;', '/f']
    : ['delete', key, '/v', process.execPath, '/f'];
  execFile('reg', args, { windowsHide: true }, () => {});
}

function setupGpu() {
  const s = getSettings();
  STARTUP = { gpuHigh: s.gpuHigh, gpuAccel: s.gpuAccel };
  if (!s.gpuAccel) app.disableHardwareAcceleration();
  else if (s.gpuHigh) app.commandLine.appendSwitch('force_high_performance_gpu');
  if (s.gpuHigh) setWindowsGpuPreference(true);
}

// Какая видеокарта рисует окно: для строки в настройках.
async function gpuInfo() {
  const status = app.getGPUFeatureStatus();
  let name = '';
  try {
    const info = await app.getGPUInfo('complete');
    name = (info.auxAttributes && info.auxAttributes.glRenderer) || '';
    const m = /ANGLE \(([^,]+),\s*([^,(]+?)(?:\s+Direct3D|\s*\(|,|\))/.exec(name);
    if (m) name = m[2].trim();
    if (!name && info.gpuDevice) {
      const d = info.gpuDevice.find((x) => x.active) || info.gpuDevice[0];
      if (d) name = d.description || d.deviceString || '';
    }
  } catch {
    /* сведений нет */
  }
  return { name, accelerated: status.gpu_compositing === 'enabled' };
}

// ---------- окно ----------

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Размер и положение окна запоминаются. Если монитор с сохранённым окном отключён,
// окно открывается на основном.
const winStateFile = () => path.join(app.getPath('userData'), 'window.json');
function loadWinState() {
  const st = readJson(winStateFile(), {});
  const b = st.bounds;
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return { width: 1240, height: 800, maximized: false };
  const area = screen.getDisplayMatching(b).workArea;
  const visible = b.x < area.x + area.width - 80 && b.x + b.width > area.x + 80 && b.y >= area.y - 10 && b.y < area.y + area.height - 60;
  return visible ? { ...b, maximized: !!st.maximized } : { width: b.width, height: b.height, maximized: !!st.maximized };
}
function saveWinState() {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  writeJson(winStateFile(), { bounds: win.isMaximized() ? win.getNormalBounds() : win.getBounds(), maximized: win.isMaximized() });
}

// F11 во весь экран в любом окне студии.
function fullScreenKey(w) {
  w.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11' && !input.control && !input.alt) {
      e.preventDefault();
      w.setFullScreen(!w.isFullScreen());
    }
  });
}

// Как открывать редакторы и запуск проектов: окном, развёрнутыми или во весь экран.
function applyEditorsMode(w) {
  const mode = getSettings().editorsMode;
  if (mode === 'maximized') w.maximize();
  else if (mode === 'fullscreen') w.setFullScreen(true);
  fullScreenKey(w);
}

const TITLEBAR_H = 34;

function createWindow() {
  const st = loadWinState();
  win = new BrowserWindow({
    x: st.x,
    y: st.y,
    width: st.width,
    height: st.height,
    minWidth: 920,
    minHeight: 600,
    title: 'Twenty Words Studio',
    icon: ICON,
    backgroundColor: '#0f1012',
    autoHideMenuBar: true,
    // Своя полоса заголовка в цветах темы. Кнопки свернуть, развернуть, закрыть
    // рисует Windows поверх неё, поэтому работают привязка к краям и меню Win+Z.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0b0c0e', symbolColor: '#e8e6e1', height: TITLEBAR_H },
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
    },
  });

  // Никаких переходов внутри окна. Ссылки из чата открываются во встроенном браузере
  // или в системном, по настройке.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      if (getSettings().linksInBrowser && browser) browser.open(url);
      else shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (DEV && input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
      win.webContents.toggleDevTools();
    }
  });
  win.on('focus', () => win.flashFrame(false));
  win.once('ready-to-show', () => {
    if (st.maximized) win.maximize();
    win.show();
  });
  win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(getSettings().zoom / 100));
  fullScreenKey(win);
  let saveTimer = null;
  const saveSoon = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveWinState, 400);
  };
  win.on('resize', saveSoon);
  win.on('move', saveSoon);
  win.on('close', saveWinState);
  // Свёрнуто или нет: интерфейсу, чтобы ставить музыку и анимации на паузу.
  for (const ev of ['minimize', 'hide']) win.on(ev, () => send('win:state', { hidden: true }));
  for (const ev of ['restore', 'show']) win.on(ev, () => send('win:state', { hidden: false }));
  win.on('enter-full-screen', () => send('win:state', { full: true }));
  win.on('leave-full-screen', () => send('win:state', { full: false }));
  win.loadFile(RENDERER);
  win.on('closed', () => {
    win = null;
    // Окна инструментов без главного окна не живут.
    for (const w of BrowserWindow.getAllWindows()) w.close();
  });
}

// ---------- сервер ----------

function setupClient() {
  chatStore = new ChatStore({ dir: app.getPath('userData'), safeStorage });
  route = new ServerRoute({ tor, mode: () => getSettings().serverTor, base: () => client && client.base });
  client = new StudioClient({
    fetchImpl: (url, opts) => route.fetch(url, opts),
    WebSocketImpl: route.WebSocket,
    tokenStore,
    queueStore: chatStore.queueStore(() => normalizeServerUrl(getSettings().serverUrl)),
    serverUrl: getSettings().serverUrl,
    device: `Studio ${app.getVersion()} / ${os.hostname()}`,
  });
  hopState = new HopState({
    mode: getSettings().callHop,
    onChange: (info) => {
      // Через Tor провайдер видит только соединение с мостом: короткие соединения не нужны.
      client.setHop(route.via === 'tor' ? 0 : info.limit);
      send('call:hop', info);
    },
  });
  client.on('status', (s) => {
    send('chat:status', s);
    if (s === 'online') {
      pumpVoice();
      if (route.via === 'direct') hopState.check(client.base, client.token);
    }
  });
  // Сменился путь к серверу: открываем чат заново уже новым путём, очередь сообщений сохраняется.
  route.on('switch', (via) => {
    client.setHop(via === 'tor' ? 0 : hopState.budget);
    routeFiles();
    if (client.wanted) {
      client.drop();
      client.nudge();
    }
  });
  route.on('state', (info) => send('server:route', info));
  tor.on('ready', () => {
    if (route.via === 'tor') routeFiles();
  });
  // Чат замёрз раньше, чем его сменили: дальше меняем раньше. Без режима это повод
  // проверить, не режет ли провайдер поток.
  client.on('frozen', (rx) => {
    hopState.frozen(rx);
    if (!hopState.budget) hopState.check(client.base, client.token, 60 * 1000);
  });
  // После сна или блокировки сеть почти всегда уже другая: проверяем связь сразу.
  for (const ev of ['resume', 'unlock-screen']) powerMonitor.on(ev, () => client.nudge());
  client.on('signedOut', () => {
    chatStore.clear();
    send('auth:signedOut');
  });
  client.on('rulesRequired', () => send('rules:required'));
  client.on('event', (ev) => {
    if (ev.t === 'ready') {
      myId = ev.me.id;
      myLogin = String(ev.me.login || '').toLowerCase();
      names.clear();
      for (const u of ev.users) names.set(u.id, u.name);
    } else if (ev.t === 'user') {
      names.set(ev.u.id, ev.u.name);
    } else if (ev.t === 'msg') {
      maybeNotify(ev.m);
    } else if (ev.t === 'call') {
      notifyCall(ev);
    }
    send('chat:event', ev);
  });
  turnBridge = new TurnBridge({
    WebSocketImpl: route.WebSocket,
    wsUrl: () => client.base.replace(/^http/, 'ws') + '/api/calls/turn',
    token: () => client.token,
    hop: () => (route.via === 'tor' ? 0 : hopState.budget),
    onFrozen: (rx) => hopState.frozen(rx),
  });
}

// Картинки и видео Материалов лежат в R2 (тоже Cloudflare): их грузят окно студии и
// materials.js через сессию по умолчанию. Пока сервер идёт через Tor, туда же и R2,
// остальное (радио, GitHub) напрямую. Браузеры студии живут в своих сессиях, их это не трогает.
function routeFiles() {
  const ses = session.defaultSession;
  if (route.via === 'tor' && tor.ready) {
    const pac = `function FindProxyForURL(url, host) {
  if (dnsDomainIs(host, '.r2.cloudflarestorage.com')) return 'SOCKS5 127.0.0.1:${tor.ports.socks}';
  return 'DIRECT';
}`;
    ses.setProxy({ pacScript: 'data:application/x-ns-proxy-autoconfig;base64,' + Buffer.from(pac).toString('base64') }).catch(() => {});
  } else ses.setProxy({ mode: 'system' }).catch(() => {});
}

// ---------- звонки ----------

let turnBridge = null;
let hopState = null;
let callBlocker = -1; // powerSaveBlocker: пока идёт звонок, система не усыпляет приложение
let callNote = null; // уведомление о входящем, убираем, когда звонок кончился
// Клавиша "говорить" работает и в других окнах (pttkey.js), а по настройке и в
// программах от администратора (pttadmin.js). Пока помощник от администратора на
// связи, клавишу слушает только он: он видит нажатия во всех окнах.
let pttSpec = '';
let pttAdminAsked = false; // сами показываем окно UAC не больше раза за запуск
const pttKey = new PttKey({ onChange: (down) => send('call:ptt', { down }) });
const pttAdmin = new AdminKey({
  exe: process.execPath,
  args: app.isPackaged ? [] : [app.getAppPath()],
  onChange: (down) => send('call:ptt', { down }),
  onStatus: (status) => {
    pttApply();
    send('call:pttStatus', { status });
  },
});

function pttApply() {
  if (pttAdmin.connected) {
    pttKey.stop();
    pttAdmin.set(pttSpec);
    return true;
  }
  return pttKey.set(pttSpec);
}

// Входящий звонок и пропущенный: уведомление Windows, если окно не на виду.
// Звонок слышно и в режиме фокуса: это не сообщение, которое может подождать.
function notifyCall(ev) {
  if (ev.op === 'end' && callNote) {
    callNote.close();
    callNote = null;
  }
  if (!win || win.isFocused() || !getSettings().notifications) return;
  const missed = ev.op === 'end' && (ev.reason === 'cancelled' || ev.reason === 'no_answer') && ev.from && ev.from !== myId;
  if (ev.op !== 'invite' && !missed) return;
  win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const who = names.get(ev.from) || tr('Собеседник');
  const n = new Notification({ title: ev.op === 'invite' ? tr('Звонит {0}', who) : tr('Пропущенный звонок'), body: ev.op === 'invite' ? tr('Откройте приложение, чтобы ответить') : who, icon: ICON, silent: ev.op !== 'invite' });
  n.on('click', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  n.show();
  if (ev.op === 'invite') callNote = n;
}

let doNotDisturb = false; // режим фокуса в интерфейсе: без уведомлений о сообщениях

const wait = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/**
 * Ответ ассистента после обрыва связи: сервер дописывает его сам, приложение
 * спрашивает /messages, пока ответ не появится. started: вопрос из события start
 * (если оно успело прийти), иначе ищем вопрос по тексту.
 */
async function recoverAnswer(chatId, started, text, signal) {
  send('ai:event', { chatId, t: 'lost' });
  const until = Date.now() + 11 * 60 * 1000; // сервер ждёт модель не дольше 10 минут
  let delay = 2000;
  let shown = !!started;
  while (Date.now() < until) {
    if (signal.aborted) return { t: 'error', code: 'cancelled' };
    try {
      const r = await client.request('GET', '/api/ai/chats/' + chatId + '/messages', undefined, { timeout: 20000 });
      const msgs = r.messages || [];
      let qi = -1;
      if (started) qi = msgs.findIndex((m) => m.id === started.id);
      else {
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === 'user' && String(msgs[i].content || '').trim() === text.trim()) {
            qi = i;
            break;
          }
        }
      }
      if (qi < 0) {
        // Вопрос до сервера так и не дошёл.
        if (!r.running) throw Object.assign(new Error('network'), { code: 'network', final: true });
      } else {
        if (!shown) {
          send('ai:event', { chatId, t: 'start', user: msgs[qi] });
          shown = true;
        }
        const answer = msgs.slice(qi + 1).find((m) => m.role === 'assistant');
        if (answer) {
          const done = { t: 'done', message: answer };
          send('ai:event', { chatId, ...done });
          return done;
        }
        if (!r.running) return { t: 'error', code: 'no_answer' };
      }
      send('ai:event', { chatId, t: 'waiting' }); // связь есть, ответ ещё пишется
    } catch (err) {
      if (err.final || (err.code !== 'network' && err.code !== 'timeout')) throw err;
      send('ai:event', { chatId, t: 'lost' });
    }
    await wait(delay, signal);
    delay = Math.min(delay * 1.5, 10000);
  }
  return { t: 'error', code: 'timeout' };
}

// @логин или @все / @all в тексте. Логин может кончаться точкой или дефисом в конце
// предложения: их отрезаем, как и сервер (chat_extras.go).
function mentionsMe(text) {
  if (!myLogin || !text || !text.includes('@')) return false;
  for (const m of String(text).matchAll(/@([a-z0-9а-яё][a-z0-9а-яё_.-]*)/gi)) {
    const l = m[1].replace(/[._-]+$/, '').toLowerCase();
    if (l === myLogin || l === 'все' || l === 'all') return true;
  }
  return false;
}

function maybeNotify(m) {
  if (m.user === myId || !getSettings().notifications || doNotDisturb) return;
  if (win && win.isFocused()) return;
  const mention = mentionsMe(m.text);
  const personal = m.room.startsWith('dm:');
  if (getSettings().notifyOnly && !mention && !personal) return;
  if (win) win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const who = names.get(m.user) || tr('Сообщение');
  const where = m.room === 'work' ? tr(' · Рабочая зона') : m.room === 'free' ? tr(' · Свободные темы') : m.room.startsWith('card:') ? tr(' · обсуждение темы') : '';
  let body = m.text ? m.text.replace(/:([a-z0-9-]{1,40}):/g, ' ').trim() : '';
  if (m.sticker) body = tr('стикер');
  else if (m.voice) body = tr('голосовое сообщение');
  else if (!body && m.images && m.images.length) body = tr('картинка');
  const title = mention ? who + tr(' упоминает вас') + where : who + where;
  const n = new Notification({ title, body: body.slice(0, 160), icon: ICON, silent: false });
  n.on('click', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    send('app:openRoom', m.room);
  });
  n.show();
}

// ---------- голосовые сообщения: отправка, когда есть связь ----------

let voicePumping = false;
let voiceTimer = null;

// Отправить голосовые из очереди по одному. Нет связи: попробуем при следующем
// подключении или через 20 с. Сервер не создаёт второе сообщение с тем же cid.
async function pumpVoice() {
  if (voicePumping || !client || !client.signedIn) return;
  voicePumping = true;
  clearTimeout(voiceTimer);
  try {
    for (const v of chatStore.voiceIndex()) {
      if (v.base !== client.base) {
        chatStore.dropVoice(v.cid);
        continue;
      }
      let audio;
      try {
        audio = chatStore.voiceAudio(v.cid);
      } catch {
        chatStore.dropVoice(v.cid);
        send('chat:event', { t: 'unsent', cid: v.cid, room: v.room, code: 'bad_audio' });
        continue;
      }
      const q = new URLSearchParams({ room: v.room, cid: v.cid, dur: String(v.dur || 0) });
      if (v.reply) q.set('reply', String(v.reply));
      try {
        await client.request('POST', '/api/chat/voice?' + q.toString(), undefined, { raw: audio, type: 'audio/webm', timeout: 90000 });
        chatStore.dropVoice(v.cid);
      } catch (err) {
        const later = ['network', 'timeout', 'rate_limited', 'server'].includes(err.code) || err.status >= 500 || err.status === 429;
        if (later) {
          send('voice:state', { id: v.cid, state: 'waiting' });
          voiceTimer = setTimeout(pumpVoice, 20000);
          return;
        }
        chatStore.dropVoice(v.cid);
        send('chat:event', { t: 'unsent', cid: v.cid, room: v.room, code: err.code || 'server' });
      }
    }
  } finally {
    voicePumping = false;
  }
}

// ---------- IPC ----------

const str = (v, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
const ids = (v, max) => (Array.isArray(v) ? v.map(int).filter(Boolean).slice(0, max) : []);

// Ответ всегда { ok, data } или { ok: false, error }: интерфейс показывает понятный текст по коду ошибки.
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, arg) => {
    // Только главное окно: у панели встроенного браузера свои каналы (browser.js).
    if (!win || event.sender !== win.webContents || !event.senderFrame || !event.senderFrame.url.startsWith('file://')) return { ok: false, error: 'forbidden' };
    try {
      return { ok: true, data: await fn(arg || {}) };
    } catch (err) {
      const out = { ok: false, error: err.code || err.message || 'error' };
      if (Number.isInteger(err.item)) out.item = err.item;
      if (typeof err.detail === 'string' || Array.isArray(err.detail)) out.detail = err.detail; // например, какие файлы подошли
      return out;
    }
  });
}

function registerIpc() {
  // Язык нужен интерфейсу до первой строки кода (i18n.js), поэтому синхронно.
  ipcMain.on('app:lang', (e) => {
    e.returnValue = getLang();
  });
  handle('auth:state', () => ({ signedIn: client.signedIn, server: client.base }));
  handle('auth:login', async (a) => {
    const user = await client.login(str(a.login, 64), str(a.password, 256));
    client.connect();
    if (user && user.id) await core.onPassword(user.id, str(a.password, 256));
    return user;
  });
  handle('auth:register', async (a) => {
    const user = await client.register(str(a.code, 64), str(a.login, 64), str(a.name, 64), str(a.password, 256));
    client.connect();
    if (user && user.id) await core.onPassword(user.id, str(a.password, 256));
    return user;
  });
  handle('auth:forgot', (a) => client.request('POST', '/api/password/forgot', { login: str(a.login, 120) }, { auth: false }));
  handle('auth:resetByMail', async (a) => {
    const user = await client.resetByMail(str(a.login, 64), str(a.code, 12), str(a.password, 256));
    client.connect();
    if (user && user.id) await core.onPassword(user.id, str(a.password, 256));
    return user;
  });
  handle('auth:logout', async () => {
    await client.logout();
    chatStore.clear();
    core.logout();
    return true;
  });

  // Отчёты, скриншоты, напоминания, реферальные ссылки
  const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  const dayStr = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
  const reportBody = (a) => ({
    note: str(a.note, 300),
    items: (Array.isArray(a.items) ? a.items : []).slice(0, 8).map((x) => ({
      kind: x.kind === 'period' ? 'period' : 'pub',
      platform: str(x.platform, 30),
      format: ['long', 'short', 'post'].includes(x.format) ? x.format : '',
      from: dayStr(x.from),
      day: dayStr(x.day),
      long: count(x.long),
      short: count(x.short),
      post: count(x.post),
      views: count(x.views),
      shot: int(x.shot),
      label: str(x.label, 200),
    })),
  });
  handle('team:stats', () => client.request('GET', '/api/team/stats'));
  handle('team:feed', () => client.request('GET', '/api/team/feed'));
  handle('reports:list', () => client.request('GET', '/api/reports'));
  handle('reports:add', (a) => client.request('POST', '/api/reports', reportBody(a)));
  handle('reports:edit', (a) => client.request('PUT', '/api/reports/' + need(a.id), reportBody(a)));
  handle('reports:delete', (a) => client.request('DELETE', '/api/reports/' + need(a.id)));
  handle('shots:upload', (a) => {
    const image = typeof a.image === 'string' && a.image.length <= 4_300_000 && /^[A-Za-z0-9+/=]+$/.test(a.image) ? a.image : '';
    if (!image) throw Object.assign(new Error('bad_image'), { code: 'bad_image' });
    return client.request('POST', '/api/shots', { image }, { timeout: 60000 });
  });
  handle('shots:get', async (a) => {
    const r = await client.fetchBytes('/api/shots/' + need(a.id));
    if (r.type !== 'image/webp') throw Object.assign(new Error('bad_image'), { code: 'bad_image' });
    return 'data:image/webp;base64,' + r.bytes.toString('base64');
  });
  handle('admin:reports', (a) => {
    const q = new URLSearchParams();
    if (['sent', 'ok', 'rejected', 'all'].includes(a.status)) q.set('status', a.status);
    if (int(a.user)) q.set('user', String(int(a.user)));
    if (/^\d{4}-\d{2}$/.test(a.month || '')) q.set('month', a.month);
    return client.request('GET', '/api/admin/reports?' + q.toString());
  });
  handle('admin:reportReview', (a) =>
    client.request('POST', '/api/admin/reports/' + need(a.id) + '/review', {
      ok: a.ok === true,
      note: str(a.note, 300),
      items: (Array.isArray(a.items) ? a.items : []).slice(0, 8).map((x) => ({ id: int(x.id), views: count(x.views), long: count(x.long), short: count(x.short), post: count(x.post) })),
    }),
  );
  handle('reminders:list', () => client.request('GET', '/api/reminders'));
  handle('reminders:add', (a) => client.request('POST', '/api/reminders', { day: dayStr(a.day), note: str(a.note, 120), every: Math.min(90, count(a.every)) }));
  handle('reminders:done', (a) => client.request('POST', '/api/reminders/' + need(a.id) + '/done'));
  handle('reminders:delete', (a) => client.request('DELETE', '/api/reminders/' + need(a.id)));
  handle('refs:mine', (a) => client.request('GET', '/api/refs' + (/^\d{4}-\d{2}$/.test(a.month || '') ? '?month=' + a.month : '')));
  handle('refs:link', () => client.base); // адрес сервера для ссылок
  handle('admin:refs', (a) => client.request('GET', '/api/admin/refs' + (/^\d{4}-\d{2}$/.test(a.month || '') ? '?month=' + a.month : '')));
  handle('admin:refTarget', (a) => {
    const body = { name: str(a.name, 40), slug: str(a.slug, 20), url: str(a.url, 300), active: a.active === true, pos: count(a.pos) };
    return a.id ? client.request('PUT', '/api/admin/refs/targets/' + need(a.id), body) : client.request('POST', '/api/admin/refs/targets', body);
  });
  handle('admin:refTargetDelete', (a) => client.request('DELETE', '/api/admin/refs/targets/' + need(a.id)));
  handle('admin:refOff', (a) => client.request('POST', '/api/admin/refs/off', { user: int(a.user), day: dayStr(a.day), off: a.off === true }));

  // Учёт (только основатель, сервер проверяет сам)
  const money = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
  const month = (v) => (typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) ? v : '');
  handle('acct:get', () => client.request('GET', '/api/admin/acct'));
  handle('acct:weights', (a) => {
    const w = {};
    for (const [k, v] of Object.entries(a.weights || {})) w[str(k, 40)] = k === 'payStart' ? day(v) : k === 'testMonths' ? Math.trunc(money(v)) : money(v);
    return client.request('PUT', '/api/admin/acct/weights', w);
  });
  handle('acct:addEvent', (a) =>
    client.request('POST', '/api/admin/acct/events', { user: int(a.user), day: day(a.day), type: str(a.type, 20), qty: money(a.qty), points: money(a.points), amount: money(a.amount), note: str(a.note, 200) }));
  handle('acct:deleteEvent', (a) => client.request('DELETE', '/api/admin/acct/events/' + need(a.id)));
  handle('acct:addPayment', (a) =>
    client.request('POST', '/api/admin/acct/payments', { user: int(a.user), day: day(a.day), amount: money(a.amount), purpose: str(a.purpose, 20), month: month(a.month), note: str(a.note, 200) }));
  handle('acct:deletePayment', (a) => client.request('DELETE', '/api/admin/acct/payments/' + need(a.id)));
  handle('acct:month', (a) => {
    const body = { income: money(a.income), expenses: money(a.expenses), note: str(a.note, 200) };
    if (typeof a.budgetAdd === 'number' && Number.isFinite(a.budgetAdd)) body.budgetAdd = a.budgetAdd;
    return client.request('PUT', '/api/admin/acct/months/' + (month(a.month) || 'x'), body);
  });
  handle('acct:close', (a) => client.request(a.open ? 'DELETE' : 'POST', '/api/admin/acct/months/' + (month(a.month) || 'x') + '/close'));
  handle('acct:member', (a) => client.request('PUT', '/api/admin/acct/members/' + need(a.id), { start: day(a.start), leftOn: day(a.leftOn) }));
  handle('acct:export', async () => {
    const r = await client.fetchBytes('/api/admin/acct/export.xlsx');
    const res = await dialog.showSaveDialog(win, {
      title: tr('Сохранить учёт'),
      defaultPath: path.join(app.getPath('documents'), 'uchet-' + new Date().toISOString().slice(0, 10) + '.xlsx'),
      filters: [{ name: 'Excel', extensions: ['xlsx'] }],
    });
    if (res.canceled || !res.filePath) return '';
    await fs.promises.writeFile(res.filePath, r.bytes);
    shell.showItemInFolder(res.filePath);
    return res.filePath;
  });

  // Правила команды
  handle('rules:get', () => client.request('GET', '/api/rules'));
  handle('rules:accept', (a) =>
    client.request('POST', '/api/rules/accept', { version: int(a.version), firstName: str(a.firstName, 100), lastName: str(a.lastName, 100), email: str(a.email, 160) }));
  handle('admin:rules', () => client.request('GET', '/api/admin/rules'));
  handle('admin:rulesDraft', (a) => client.request('PUT', '/api/admin/rules/draft', { body: str(a.body, 60000), changes: str(a.changes, 4000) }));
  handle('admin:rulesPublish', () => client.request('POST', '/api/admin/rules/publish'));

  handle('chat:connect', () => {
    // Интерфейс зовёт это при запуске и когда система говорит, что сеть снова есть.
    if (client.ws) client.nudge();
    else client.connect();
    return client.status;
  });
  handle('chat:send', (a) => {
    const obj = { t: str(a.t, 16) };
    if (a.room !== undefined) obj.room = str(a.room, 64);
    if (a.text !== undefined) obj.text = str(a.text, 4000);
    if (a.cid !== undefined) obj.cid = str(a.cid, 64);
    if (a.id !== undefined) obj.id = int(a.id);
    if (Array.isArray(a.images)) obj.images = a.images.slice(0, 6).map(int).filter(Boolean);
    if (int(a.reply)) obj.reply = int(a.reply);
    if (typeof a.sticker === 'string' && /^[a-z0-9-]{1,40}$/.test(a.sticker)) obj.sticker = a.sticker;
    if (obj.t === 'react') {
      obj.e = str(a.e, 48);
      obj.on = a.on === true;
    }
    return client.send(obj);
  });
  // Неотправленное (после перезапуска приложения тоже): текст и голосовые.
  handle('chat:pending', () => ({
    queue: client.pending(),
    voice: chatStore.voiceIndex().filter((v) => v.base === client.base).map(({ cid, room, reply, dur, ts }) => ({ cid, room, reply, dur, ts })),
  }));
  handle('chat:drop', (a) => {
    const cid = str(a.cid, 64);
    client.unqueue(cid);
    chatStore.dropVoice(cid);
    return true;
  });
  // Голосовое сообщение: сначала на диск, потом на сервер, как только будет связь.
  handle('chat:voice', (a) => {
    const audio = a.audio instanceof Uint8Array ? Buffer.from(a.audio) : null;
    const cid = /^[a-z0-9]{8,40}$/.test(String(a.cid || '')) ? a.cid : '';
    if (!audio || !cid || audio.length < 200 || audio.length > 2 * 1024 * 1024) throw Object.assign(new Error('bad_audio'), { code: 'bad_audio' });
    const item = { cid, room: str(a.room, 64), reply: int(a.reply), dur: Math.min(5 * 60 * 1000, int(a.dur)), ts: Date.now(), base: client.base };
    if (!chatStore.addVoice(item, audio)) throw Object.assign(new Error('queue_full'), { code: 'queue_full' });
    pumpVoice();
    return true;
  });
  handle('chatvoice:get', async (a) => {
    const r = await client.fetchBytes('/api/chat/voice/' + need(a.id));
    return 'data:audio/webm;base64,' + r.bytes.toString('base64');
  });
  handle('chat:search', (a) => {
    const q = new URLSearchParams({ q: str(a.q, 100) });
    if (a.room) q.set('room', str(a.room, 64));
    return client.request('GET', '/api/chat/search?' + q.toString(), undefined, { timeout: 20000 });
  });
  // Звонки (calls.js): сигналы через чат, ICE-серверы, мост к coturn.
  const CALL_OPS = new Set(['hello', 'invite', 'add', 'remove', 'accept', 'decline', 'hangup', 'sdp', 'ice', 'mute', 'restart']);
  handle('call:send', (a) => {
    const op = str(a.op, 16);
    const id = String(a.call || '');
    if (!CALL_OPS.has(op)) return false;
    if (op === 'hello') return client.sendCall({ t: 'call', op, v: 2 });
    if (!/^[a-z0-9]{12,40}$/.test(id)) return false;
    const obj = { t: 'call', op, call: id };
    if (['invite', 'add', 'sdp', 'ice', 'restart'].includes(op) && int(a.to)) obj.to = int(a.to);
    if (op === 'invite') obj.kind = a.kind === 'video' ? 'video' : 'audio';
    if (op === 'remove') obj.user = int(a.user);
    if (op === 'sdp' && a.sdp && typeof a.sdp.sdp === 'string' && ['offer', 'answer'].includes(a.sdp.type)) obj.sdp = { type: a.sdp.type, sdp: a.sdp.sdp.slice(0, 30000) };
    if (op === 'ice' && a.cand && typeof a.cand.candidate === 'string') {
      obj.cand = { candidate: a.cand.candidate.slice(0, 600), sdpMid: a.cand.sdpMid == null ? null : str(a.cand.sdpMid, 32), sdpMLineIndex: a.cand.sdpMLineIndex == null ? null : int(a.cand.sdpMLineIndex) };
    }
    if (op === 'mute') obj.on = a.on === true;
    if ((op === 'sdp' && !obj.sdp) || (op === 'ice' && !obj.cand) || ((op === 'invite' || op === 'add') && !obj.to) || (op === 'remove' && !obj.user)) return false;
    return client.sendCall(obj);
  });
  handle('call:ice', async () => {
    // Проверка замедления ещё идёт: мосту нужно знать, каким ему быть.
    if (hopState.probing) await hopState.probing;
    const r = await client.request('GET', '/api/calls/ice', undefined, { timeout: 10000 });
    const servers = [];
    if (Array.isArray(r.stun) && r.stun.length) servers.push({ urls: r.stun.filter((u) => typeof u === 'string' && u.startsWith('stun:')).slice(0, 4) });
    if (r.turn && r.turn.username && r.turn.credential) {
      const port = await turnBridge.start();
      servers.push({ urls: `turn:127.0.0.1:${port}?transport=tcp`, username: str(r.turn.username, 64), credential: str(r.turn.credential, 64) });
    }
    return { iceServers: servers };
  });
  handle('call:active', (a) => {
    // В свёрнутом окне Chromium замедляет таймеры, а на них держатся переподключение,
    // таймауты звонка и подсветка говорящего. На время звонка замедление выключаем.
    if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!a.on);
    if (a.on) {
      if (callBlocker < 0) callBlocker = powerSaveBlocker.start('prevent-app-suspension');
      hopState.check(client.base, client.token, 5 * 60 * 1000);
    } else {
      if (callBlocker >= 0) powerSaveBlocker.stop(callBlocker);
      callBlocker = -1;
      turnBridge.stop();
      pttSpec = '';
      pttKey.stop();
      pttAdmin.set(''); // сам помощник остаётся до конца работы студии: второй раз UAC не нужен
      if (callNote) {
        callNote.close();
        callNote = null;
      }
    }
    return true;
  });

  handle('call:bridgeStats', () => ({ ...turnBridge.stats, chatHops: client.rotations, hopInfo: hopState.info() }));
  handle('call:hopInfo', () => hopState.info());
  handle('call:hopCheck', () => hopState.check(client.base, client.token, 0));
  // Режим "по кнопке" в звонке: слушать клавишу во всей системе или перестать.
  handle('call:ptt', (a) => {
    pttSpec = typeof a.code === 'string' && PTT_SPEC_RE.test(a.code) ? a.code : '';
    if (pttSpec && getSettings().callPttAdmin && process.platform === 'win32' && !pttAdminAsked && pttAdmin.status === 'off') {
      pttAdminAsked = true;
      pttAdmin.start();
    }
    const global = pttApply();
    return { global, admin: pttAdmin.status, error: pttSpec && !global && pttKey.error ? str(pttKey.error, 200) : '' };
  });
  // Помощник от администратора: start (окно UAC), stop или просто узнать состояние.
  handle('call:pttAdmin', (a) => {
    if (a.action === 'start') {
      if (process.platform !== 'win32') throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
      pttAdminAsked = true;
      pttAdmin.start();
    } else if (a.action === 'stop') pttAdmin.stop();
    return pttAdmin.status;
  });

  // История на диске: показать переписку без сети.
  handle('cache:load', () => (client.signedIn ? chatStore.loadCache(client.base) : null));
  handle('cache:save', (a) => {
    if (!client.signedIn || !a || !a.me || a.me.id !== myId) return false;
    return chatStore.saveCache(client.base, { me: a.me, users: a.users, rooms: a.rooms, msgs: a.msgs });
  });

  // Картинки в чате, подчаты, баг-репорты
  const b64img = (v, max) => {
    if (typeof v !== 'string' || v.length > max || !/^[A-Za-z0-9+/=]+$/.test(v)) throw Object.assign(new Error('bad_image'), { code: 'bad_image' });
    return v;
  };
  const dim = (v) => (Number.isSafeInteger(v) && v > 0 && v <= 8000 ? v : 0);
  handle('chatimg:upload', (a) =>
    client.request('POST', '/api/chat/images', { room: str(a.room, 64), image: b64img(a.image, 4_300_000), w: dim(a.w), h: dim(a.h) }, { timeout: 60000 }));
  handle('chatimg:get', async (a) => {
    const r = await client.fetchBytes('/api/chat/images/' + need(a.id));
    if (r.type !== 'image/webp') throw Object.assign(new Error('bad_image'), { code: 'bad_image' });
    return 'data:image/webp;base64,' + r.bytes.toString('base64');
  });
  handle('subrooms:list', () => client.request('GET', '/api/subrooms'));
  handle('subrooms:add', (a) => client.request('POST', '/api/subrooms', { parent: str(a.parent, 16), title: str(a.title, 80) }));
  handle('subrooms:rename', (a) => client.request('PATCH', '/api/subrooms/' + need(a.id), { title: str(a.title, 80) }));
  handle('subrooms:delete', (a) => client.request('DELETE', '/api/subrooms/' + need(a.id)));
  handle('tickets:list', () => client.request('GET', '/api/tickets'));
  handle('admin:storage', () => client.request('GET', '/api/admin/storage'));
  handle('admin:matAccess', (a) => client.request('POST', '/api/admin/users/' + need(a.id) + '/materials', { open: a.open === true }));

  // Версия сервера: старый сервер не знает новых разделов, об этом лучше сказать сразу.
  handle('app:server', async () => {
    let v = '';
    try {
      v = String((await client.request('GET', '/api/health', undefined, { auth: false })).version || '');
    } catch {
      return { version: '', need: MIN_SERVER, old: false, unknown: true };
    }
    const n = (x) => x.split('.').map((p) => parseInt(p, 10) || 0);
    const [a, b] = [n(v || '0'), n(MIN_SERVER)];
    const old = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    return { version: v, need: MIN_SERVER, old: old < 0 };
  });

  // Материалы студии (файлы в R2)
  const matText = (v, n) => str(v, n);
  handle('mat:overview', () => client.request('GET', '/api/materials'));
  handle('mat:files', (a) => client.request('GET', '/api/materials/projects/' + need(a.project) + '/files'));
  handle('mat:projectAdd', (a) => client.request('POST', '/api/materials/projects', { title: matText(a.title, 120), note: matText(a.note, 600) }));
  handle('mat:projectEdit', (a) => client.request('PATCH', '/api/materials/projects/' + need(a.id), { title: matText(a.title, 120), note: matText(a.note, 600) }));
  handle('mat:projectDelete', (a) => client.request('DELETE', '/api/materials/projects/' + need(a.id), undefined, { timeout: 120000 }));
  handle('mat:settings', (a) => {
    const body = {};
    if (Number.isFinite(a.limitGB)) body.limitGB = a.limitGB;
    if (Number.isFinite(a.maxFileGB)) body.maxFileGB = a.maxFileGB;
    if (Number.isSafeInteger(a.musicProject) && a.musicProject >= 0) body.musicProject = a.musicProject;
    if (typeof a.projectsOpen === 'boolean') body.projectsOpen = a.projectsOpen;
    return client.request('PATCH', '/api/materials/settings', body);
  });
  handle('mat:pick', () => materials.pick());
  handle('mat:register', (a) => materials.register(str(a.path, 4000)));
  handle('mat:upload', (a) => materials.upload({ token: str(a.token, 40), project: need(a.project), folder: matText(a.folder, 80) }));
  handle('mat:cancel', (a) => materials.cancel(str(a.token, 40)));
  handle('mat:download', (a) => materials.download(need(a.id)));
  handle('mat:downloadProject', (a) => materials.downloadProject(need(a.project)));
  handle('mat:preview', (a) => materials.previewUrl(need(a.id)));
  handle('mat:showFile', (a) => materials.showFile(a.file));
  handle('mat:fileEdit', (a) => {
    const body = {};
    if (typeof a.name === 'string') body.name = str(a.name, 200);
    if (typeof a.folder === 'string') body.folder = str(a.folder, 80);
    return client.request('PATCH', '/api/materials/files/' + need(a.id), body);
  });
  handle('mat:fileDelete', (a) => client.request('DELETE', '/api/materials/files/' + need(a.id)));
  handle('mat:move', (a) => client.request('POST', '/api/materials/files/' + need(a.id) + '/move', { project: need(a.project), folder: typeof a.folder === 'string' ? a.folder.slice(0, 60) : '' }, { timeout: 120000 }));
  handle('mat:folderAdd', (a) => client.request('POST', '/api/materials/projects/' + need(a.project) + '/folders', { name: String(a.name || '').slice(0, 60) }));
  handle('mat:folderDelete', (a) => client.request('DELETE', '/api/materials/projects/' + need(a.project) + '/folders?name=' + encodeURIComponent(String(a.name || '').slice(0, 60))));
  handle('tickets:add', (a) =>
    client.request('POST', '/api/tickets', {
      title: str(a.title, 200),
      body: str(a.body, 4000),
      app: app.getVersion() + ' ' + process.platform + ' ' + os.release(),
      images: (Array.isArray(a.images) ? a.images : []).slice(0, 6).map((x) => ({ data: b64img(x && x.data, 4_300_000), w: dim(x.w), h: dim(x.h) })),
    }, { timeout: 120000 }));
  handle('tickets:rename', (a) => client.request('PATCH', '/api/tickets/' + need(a.id), { title: str(a.title, 200) }));
  handle('tickets:review', (a) =>
    client.request('POST', '/api/tickets/' + need(a.id) + '/review', {
      verdict: ['visual', 'vuln', 'notbug', 'dup', ''].includes(a.verdict) ? a.verdict : '',
      note: str(a.note, 1000),
      dupOf: int(a.dupOf),
      qty: Number.isFinite(a.qty) ? a.qty : 0,
      points: Number.isFinite(a.points) ? a.points : 0,
      amount: Number.isFinite(a.amount) ? a.amount : 0,
    }));
  handle('tickets:delete', (a) => client.request('DELETE', '/api/tickets/' + need(a.id)));

  handle('api:me', () => client.request('GET', '/api/me'));
  handle('api:updateMe', (a) => {
    const body = {};
    if (a.name) body.name = str(a.name, 64);
    if (a.avatar && typeof a.avatar === 'object') body.avatar = { type: str(a.avatar.type, 16), id: str(a.avatar.id, 40) || undefined, color: str(a.avatar.color, 7) };
    return client.request('PATCH', '/api/me', body);
  });
  handle('api:password', async (a) => {
    const r = await client.request('POST', '/api/me/password', { old: str(a.old, 256), new: str(a.new, 256) });
    await core.rekey(str(a.new, 256)); // память Core перешифровывается под новый пароль
    return r;
  });
  // Память Core: расшифровывается только здесь, на сервер уходит шифротекст
  handle('core:load', (a) => core.load(need(a.uid)));
  handle('core:save', (a) => {
    const text = JSON.stringify(a.mem || {});
    if (text.length > 90000) throw Object.assign(new Error('too_big'), { code: 'too_big' });
    return core.save(JSON.parse(text));
  });
  handle('core:forget', () => core.forget());
  // Статьи студии в подсказках Юны: читают все, пишут основатели
  handle('kb:list', () => client.request('GET', '/api/kb'));
  handle('kb:add', (a) => client.request('POST', '/api/kb', { section: str(a.section, 40), title: str(a.title, 120), body: str(a.body, 20000) }));
  handle('kb:edit', (a) => client.request('PATCH', '/api/kb/' + need(a.id), { section: str(a.section, 40), title: str(a.title, 120), body: str(a.body, 20000) }));
  handle('kb:delete', (a) => client.request('DELETE', '/api/kb/' + need(a.id)));
  handle('api:users', () => client.request('GET', '/api/users'));
  handle('api:rooms', () => client.request('GET', '/api/rooms'));
  handle('api:messages', (a) => {
    const q = new URLSearchParams({ room: str(a.room, 64) });
    if (int(a.before)) q.set('before', String(int(a.before)));
    return client.request('GET', '/api/messages?' + q);
  });

  handle('admin:users', () => client.request('GET', '/api/admin/users'));
  handle('admin:invites', () => client.request('GET', '/api/admin/invites'));
  handle('admin:createInvite', (a) =>
    client.request('POST', '/api/admin/invites', { name: str(a.name, 64), role: a.role === 'admin' ? 'admin' : 'member', days: int(a.days) || 7 }),
  );
  handle('admin:revokeInvite', (a) => {
    const id = str(a.id, 16);
    if (!/^[0-9a-f]{16}$/.test(id)) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return client.request('DELETE', '/api/admin/invites/' + id);
  });
  handle('admin:userAction', (a) => {
    const id = int(a.id);
    const action = str(a.action, 16);
    if (!id || !['block', 'unblock', 'reset', 'role'].includes(action)) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    const body = action === 'role' ? { role: a.role === 'admin' ? 'admin' : 'member' } : {};
    return client.request('POST', `/api/admin/users/${id}/${action}`, body);
  });
  handle('admin:deleteUser', (a) => {
    const id = int(a.id);
    if (!id) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    return client.request('DELETE', `/api/admin/users/${id}`);
  });

  // Жалобы и модерация
  const REASONS = ['spam', 'abuse', 'adult', 'other'];
  const hours = (v) => (Number.isSafeInteger(v) && v >= 0 && v <= 720 ? v : -1);
  handle('complaints:add', (a) => {
    if (!int(a.message) || !REASONS.includes(a.reason)) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    return client.request('POST', '/api/complaints', { message: int(a.message), reason: a.reason, comment: str(a.comment, 500) });
  });
  handle('notices:list', () => client.request('GET', '/api/notices'));
  handle('notices:seen', (a) => client.request('POST', `/api/notices/${int(a.id)}/seen`, {}));
  handle('admin:complaints', (a) => client.request('GET', '/api/admin/complaints?status=' + (a.status === 'done' ? 'done' : 'open')));
  handle('admin:complaintFile', async (a) => {
    const n = Number.isSafeInteger(a.n) && a.n >= 0 && a.n < 20 ? a.n : 0;
    const r = await client.fetchBytes(`/api/admin/complaints/${int(a.id)}/files/${n}`);
    if (r.type !== 'image/webp' && r.type !== 'audio/webm') throw Object.assign(new Error('bad_image'), { code: 'bad_image' });
    return `data:${r.type};base64,` + r.bytes.toString('base64');
  });
  handle('admin:complaintResolve', (a) => {
    const action = ['none', 'warn', 'mute', 'block'].includes(a.action) ? a.action : 'none';
    const body = { delete: a.delete === true, action, note: str(a.note, 500) };
    if (action === 'mute') body.hours = hours(a.hours);
    return client.request('POST', `/api/admin/complaints/${int(a.id)}`, body);
  });
  handle('admin:modlog', () => client.request('GET', '/api/admin/modlog'));
  handle('admin:mute', (a) => {
    const h = hours(a.hours);
    if (!int(a.id) || h < 0) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    return client.request('POST', `/api/admin/users/${int(a.id)}/mute`, { hours: h, note: str(a.note, 500) });
  });
  handle('admin:warn', (a) => {
    if (!int(a.id)) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    return client.request('POST', `/api/admin/users/${int(a.id)}/warn`, { note: str(a.note, 500) });
  });

  // Почта для восстановления и "Забыли пароль?"
  handle('email:get', () => client.request('GET', '/api/me/email'));
  handle('email:set', (a) => client.request('POST', '/api/me/email', { email: str(a.email, 120) }));
  handle('email:confirm', (a) => client.request('POST', '/api/me/email/confirm', { code: str(a.code, 12) }));

  // Доска на главной: ветки графа и карточки
  const cardPath = (a) => {
    const id = int(a.id);
    if (!id) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return '/api/board/cards/' + id;
  };
  handle('board:get', () => client.request('GET', '/api/board'));
  handle('board:add', (a) => client.request('POST', '/api/board/cards', { branch: str(a.branch, 40), title: str(a.title, 200), body: str(a.body, 6000) }));
  handle('board:edit', (a) => client.request('PATCH', cardPath(a), { title: str(a.title, 200), body: str(a.body, 6000) }));
  handle('board:delete', (a) => client.request('DELETE', cardPath(a)));
  handle('admin:branch', (a) => {
    const id = str(a.id, 40);
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return client.request('PATCH', '/api/admin/board/branches/' + id, { title: str(a.title, 64), note: str(a.note, 240) });
  });

  // Ассистент
  const chatPath = (a) => {
    const id = int(a.chatId);
    if (!id) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return '/api/ai/chats/' + id;
  };
  handle('ai:models', () => client.request('GET', '/api/ai/models'));
  handle('ai:chats', () => client.request('GET', '/api/ai/chats'));
  handle('ai:createChat', (a) => client.request('POST', '/api/ai/chats', { title: str(a.title, 80), system: str(a.system, 4000), model: str(a.model, 80) }));
  handle('ai:updateChat', (a) => {
    const body = {};
    for (const k of ['title', 'system', 'summary', 'model']) if (typeof a[k] === 'string') body[k] = str(a[k], 6000);
    if (Array.isArray(a.skills)) body.skills = ids(a.skills, 50);
    return client.request('PATCH', chatPath(a), body);
  });
  handle('ai:deleteChat', (a) => client.request('DELETE', chatPath(a)));
  handle('ai:messages', (a) => client.request('GET', chatPath(a) + '/messages'));
  handle('ai:send', async (a) => {
    const id = int(a.chatId);
    const path = chatPath(a) + '/send';
    if (aiStreams.has(id)) throw Object.assign(new Error('busy'), { code: 'busy' });
    const ctrl = new AbortController();
    aiStreams.set(id, ctrl);
    const text = str(a.text, 20000);
    let last = null;
    let started = null; // вопрос, сохранённый на сервере (событие start)
    try {
      try {
        await client.stream(path, { text, files: ids(a.files, 20), memo: a.memo === true }, (ev) => {
          if (ev.t === 'wait') return; // сервер на месте, модель ещё молчит
          if (ev.t === 'start') started = ev.user;
          if (ev.t === 'done' || ev.t === 'error') last = ev;
          send('ai:event', { chatId: id, ...ev });
        }, ctrl.signal);
      } catch (err) {
        if (err.name === 'AbortError') return { t: 'error', code: 'cancelled' };
        if (err.code !== 'network' && err.code !== 'stalled') throw err;
      }
      if (last) return last;
      // Связь оборвалась посреди ответа. Сервер его допишет и сохранит: забираем оттуда.
      return await recoverAnswer(id, started, text, ctrl.signal);
    } finally {
      aiStreams.delete(id);
    }
  });
  // Голосовой ввод: запись уходит на сервер, обратно текст. Нет связи: ждём и повторяем
  // с тем же id, сервер не распознаёт одну запись дважды.
  handle('voice:transcribe', async (a) => {
    const id = /^[a-z0-9]{8,40}$/.test(String(a.id || '')) ? a.id : null;
    const audio = a.audio instanceof Uint8Array ? Buffer.from(a.audio) : null;
    if (!id || !audio || audio.length < 200 || audio.length > 2 * 1024 * 1024) throw Object.assign(new Error('bad_audio'), { code: 'bad_audio' });
    const type = a.type === 'audio/ogg' ? 'audio/ogg' : 'audio/webm';
    // quick: помощник. Не ждём связи три минуты: есть распознавание на компьютере.
    if (a.quick === true) return client.request('POST', '/api/voice/transcribe', undefined, { raw: audio, type, extra: { 'X-Voice-Id': id }, timeout: 20000 });
    const until = Date.now() + 3 * 60 * 1000;
    let delay = 1500;
    for (;;) {
      try {
        return await client.request('POST', '/api/voice/transcribe', undefined, { raw: audio, type, extra: { 'X-Voice-Id': id }, timeout: 150000 });
      } catch (err) {
        const retry = err.code === 'network' || err.code === 'timeout' || (err.status === 502 && err.code === 'http_502') || err.status === 504;
        if (!retry || Date.now() + delay > until) throw err;
        send('voice:state', { id, state: 'waiting' });
        await wait(delay);
        delay = Math.min(delay * 2, 15000);
      }
    }
  });
  handle('ai:estimate', (a) => client.request('POST', chatPath(a) + '/estimate', { text: str(a.text, 20000), files: ids(a.files, 20), memo: a.memo === true }));
  handle('ai:compress', (a) => client.request('POST', chatPath(a) + '/compress'));
  handle('ai:skills', () => client.request('GET', '/api/ai/skills'));
  handle('ai:stop', (a) => {
    const c = aiStreams.get(int(a.chatId));
    if (c) c.abort();
    // Ответ на сервере идёт независимо от соединения, поэтому останавливаем его отдельно.
    client.request('POST', chatPath(a) + '/stop', {}).catch(() => {});
    return true;
  });
  handle('admin:ai', () => client.request('GET', '/api/admin/ai'));
  const poolName = (n) => /^[a-z0-9-]{1,40}$/.test(n);
  handle('admin:aiUser', (a) => {
    const id = int(a.id);
    if (!id) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    const pools = {};
    for (const [name, p] of Object.entries(a.pools || {})) {
      if (!poolName(name) || !p || typeof p !== 'object') continue;
      pools[name] = { enabled: p.enabled !== false, daily: int(p.daily), max: int(p.max) };
    }
    return client.request('PUT', '/api/admin/ai/users/' + id, { enabled: a.enabled !== false, model: str(a.model, 80), pools });
  });
  handle('admin:aiDefaults', (a) => client.request('PUT', '/api/admin/ai/defaults', { model: str(a.model, 80) }));
  handle('admin:aiSystem', (a) => client.request('PUT', '/api/admin/ai/system', { system: str(a.system, 4000) }));
  const skillBody = (a) => ({ name: str(a.name, 80), descr: str(a.descr, 300), prompt: str(a.prompt, 4000) });
  handle('admin:aiAddSkill', (a) => client.request('POST', '/api/admin/ai/skills', skillBody(a)));
  handle('admin:aiEditSkill', (a) => {
    const id = int(a.id);
    if (!id) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return client.request('PUT', '/api/admin/ai/skills/' + id, skillBody(a));
  });
  handle('admin:aiDeleteSkill', (a) => {
    const id = int(a.id);
    if (!id) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return client.request('DELETE', '/api/admin/ai/skills/' + id);
  });
  handle('admin:aiModel', (a) => {
    const name = str(a.name, 80);
    if (!/^[\w.:-]{1,80}$/.test(name)) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    const body = { ctx: int(a.ctx) };
    if (['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(a.effort)) body.effort = a.effort;
    return client.request('PUT', '/api/admin/ai/models/' + encodeURIComponent(name), body);
  });
  handle('admin:aiDeleteModel', (a) => {
    const name = str(a.name, 80);
    if (!/^[\w.:-]{1,80}$/.test(name)) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    return client.request('DELETE', '/api/admin/ai/models/' + encodeURIComponent(name));
  });
  handle('admin:aiPool', (a) => {
    const name = str(a.name, 40);
    if (!poolName(name)) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    const body = { daily: int(a.daily), userDaily: int(a.userDaily), userMax: int(a.userMax) };
    if (typeof a.unlimited === 'boolean') body.unlimited = a.unlimited;
    return client.request('PUT', '/api/admin/ai/pools/' + name, body);
  });

  // Проекты и запуск
  const need = (v) => {
    const id = int(v);
    if (!id) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return id;
  };
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-100000, Math.min(100000, v)) : undefined);
  const fileBody = (a) => {
    const b = {};
    if (typeof a.path === 'string') b.path = str(a.path, 200);
    if (typeof a.ext === 'string') b.ext = str(a.ext, 10);
    if (typeof a.body === 'string') b.body = str(a.body, 600000);
    if (typeof a.descr === 'string') b.descr = str(a.descr, 400);
    if (num(a.x) !== undefined && num(a.y) !== undefined) {
      b.x = num(a.x);
      b.y = num(a.y);
    }
    return b;
  };
  handle('proj:list', () => client.request('GET', '/api/projects'));
  handle('proj:create', (a) => client.request('POST', '/api/projects', { title: str(a.title, 80) }));
  handle('proj:get', (a) => client.request('GET', '/api/projects/' + need(a.id)));
  handle('proj:update', (a) => {
    const b = {};
    if (typeof a.title === 'string') b.title = str(a.title, 80);
    if (typeof a.net === 'boolean') b.net = a.net;
    return client.request('PATCH', '/api/projects/' + need(a.id), b);
  });
  handle('proj:delete', (a) => client.request('DELETE', '/api/projects/' + need(a.id)));
  handle('proj:addFile', (a) => client.request('POST', '/api/projects/' + need(a.id) + '/files', fileBody(a)));
  handle('proj:editFile', (a) => {
    const b = fileBody(a);
    delete b.ext;
    if (num(a.x) !== undefined && num(a.y) === undefined) b.x = num(a.x);
    return client.request('PATCH', '/api/projects/files/' + need(a.fileId), b);
  });
  handle('proj:deleteFile', (a) => client.request('DELETE', '/api/projects/files/' + need(a.fileId)));
  handle('proj:link', (a) => {
    const id = need(a.id);
    const x = need(a.a);
    const y = need(a.b);
    return a.on === false
      ? client.request('DELETE', `/api/projects/${id}/links/${x}/${y}`)
      : client.request('POST', `/api/projects/${id}/links`, { a: x, b: y });
  });
  handle('proj:share', (a) => client.request('POST', '/api/projects/' + need(a.id) + '/share', { room: str(a.room, 64), text: str(a.text, 4000) }));
  handle('snap:get', (a) => client.request('GET', '/api/snaps/' + need(a.id)));
  handle('snap:copy', (a) => client.request('POST', '/api/snaps/' + need(a.id) + '/copy'));
  handle('run:project', async (a) => {
    const id = need(a.id);
    const p = await client.request('GET', '/api/projects/' + id);
    return runner.open({ key: 'p' + id, title: p.title, files: p.fileList.map((f) => ({ path: f.path, body: f.body })), net: !!p.net });
  });
  handle('run:snap', async (a) => {
    const id = need(a.id);
    const sn = await client.request('GET', '/api/snaps/' + id);
    // Снимок всегда без сети: сеть можно включить только в своей копии.
    return runner.open({ key: 's' + id, title: sn.title + tr(' (снимок)'), files: sn.files.map((f) => ({ path: f.path, body: f.body })), net: false });
  });
  handle('run:logs', (a) => runner.logs(str(a.key, 20)));

  // Инструменты кузницы
  const toolId = (a) => str(a.id, 40);
  handle('tools:list', () => tools.list());
  handle('tools:install', (a) => tools.install(toolId(a)));
  handle('tools:cancel', (a) => tools.cancel(toolId(a)));
  handle('tools:remove', (a) => tools.remove(toolId(a)));
  handle('tools:open', (a) => tools.open(toolId(a)));

  // Голоса озвучки (Piper)
  handle('tts:list', () => tts.list());
  handle('tts:install', (a) => tts.install(str(a.id, 40)));
  handle('tts:cancel', (a) => tts.cancel(str(a.id, 40)));
  handle('tts:remove', (a) => tts.remove(str(a.id, 40)));
  handle('tts:speak', (a) => tts.speak({ voice: str(a.voice, 40), sid: Number(a.sid) || 0, text: str(a.text, 2000), speed: Number(a.speed) || 1 }));

  // Голосовой помощник
  handle('helper:list', () => helper.list());
  handle('helper:install', (a) => helper.install(str(a.id, 40)));
  handle('helper:cancel', (a) => helper.cancel(str(a.id, 40)));
  handle('helper:remove', (a) => helper.remove(str(a.id, 40)));
  handle('helper:devices', () => helper.scanDevices());
  handle('helper:warm', async () => {
    await helper.ensure();
    return true;
  });
  handle('helper:stop', () => helper.stop().then(() => true));
  handle('helper:cancelAsk', () => helper.cancelRequests());
  // Сообщения разговора: роль, текст и вызовы инструментов, всё с ограничением размера.
  handle('helper:complete', (a) => {
    const roles = ['system', 'user', 'assistant', 'tool'];
    const messages = (Array.isArray(a.messages) ? a.messages : []).slice(-40).map((m) => {
      const out = { role: roles.includes(m && m.role) ? m.role : 'user', content: str(m && m.content, 12000) };
      if (out.role === 'tool') out.tool_call_id = str(m.tool_call_id, 64);
      if (out.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        out.tool_calls = m.tool_calls.slice(0, 4).map((c) => ({
          id: str(c && c.id, 64),
          type: 'function',
          function: { name: str(c && c.function && c.function.name, 64), arguments: str(c && c.function && c.function.arguments, 12000) },
        }));
      }
      return out;
    });
    const tools = JSON.parse(JSON.stringify(Array.isArray(a.tools) ? a.tools.slice(0, 40) : []));
    if (JSON.stringify(messages).length + JSON.stringify(tools).length > 120000) throw Object.assign(new Error('helper_too_long'), { code: 'helper_too_long' });
    return helper.complete({ messages, tools, maxTokens: int(a.maxTokens) });
  });
  handle('listen:list', () => listen.list());
  handle('listen:install', () => listen.install());
  handle('listen:cancel', () => listen.cancel());
  handle('listen:remove', () => listen.remove());
  handle('listen:start', () => listen.start());
  handle('listen:stop', () => listen.stop());
  handle('listen:reset', () => listen.reset());
  // Аналитик (src/main/analyst.js).
  handle('analyst:list', () => analyst.list());
  handle('analyst:check', () => analyst.check());
  handle('analyst:install', () => analyst.install());
  handle('analyst:cancel', () => analyst.cancel());
  handle('analyst:remove', () => analyst.remove());
  handle('analyst:state', () => analyst.state());
  handle('analyst:index', () => analyst.index());
  handle('analyst:stopIndex', () => analyst.stopIndex());
  handle('analyst:search', (a) => analyst.search(str(a.query, 500), int(a.k) || 8));
  handle('analyst:read', (a) => analyst.read(str(a.name, 400), int(a.part) || 1));
  handle('analyst:docs', (a) => analyst.docList(str(a.folder, 400), str(a.query, 100)));
  handle('analyst:abort', () => analyst.abort());
  handle('analyst:saveReport', (a) => analyst.saveReport(str(a.name, 120), str(a.content, 300000)));
  // Картинки для помощника (src/main/images.js).
  handle('images:list', () => images.list());
  handle('images:install', () => images.install());
  handle('images:cancel', () => images.cancel());
  handle('images:remove', () => images.remove());
  handle('images:draw', (a) => images.draw({ prompt: str(a.prompt, 1500), shape: str(a.shape, 20) }));
  handle('images:stop', () => images.stopDraw());
  handle('images:preview', (a) => images.dataUrl(str(a.id, 40)));
  handle('images:gallery', () => images.gallery());
  handle('images:delete', (a) => images.deleteImage(str(a.id, 40)));
  handle('images:open', async (a) => {
    const e = await shell.openPath(images.pathOf(str(a.id, 40)));
    if (e) throw Object.assign(new Error('helper_app_failed'), { code: 'helper_app_failed' });
    return true;
  });
  handle('images:saveAs', async (a) => {
    const from = images.pathOf(str(a.id, 40));
    const name = str(a.name, 80).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').trim() || 'image';
    const res = await dialog.showSaveDialog(win, {
      title: tr('Сохранить картинку'),
      defaultPath: path.join(app.getPath('pictures'), name + '.png'),
      filters: [{ name: 'PNG', extensions: ['png'] }],
    });
    if (res.canceled || !res.filePath) return '';
    await fs.promises.copyFile(from, res.filePath);
    shell.showItemInFolder(res.filePath);
    return res.filePath;
  });
  handle('analyst:complete', (a) => {
    const roles = ['system', 'user', 'assistant', 'tool'];
    const messages = (Array.isArray(a.messages) ? a.messages : []).slice(-60).map((m) => {
      const out = { role: roles.includes(m && m.role) ? m.role : 'user', content: str(m && m.content, 60000) };
      if (out.role === 'tool') out.tool_call_id = str(m.tool_call_id, 64);
      if (out.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        out.tool_calls = m.tool_calls.slice(0, 6).map((c) => ({ id: str(c && c.id, 64), type: 'function', function: { name: str(c && c.function && c.function.name, 64), arguments: str(c && c.function && c.function.arguments, 60000) } }));
      }
      return out;
    });
    const tools = JSON.parse(JSON.stringify(Array.isArray(a.tools) ? a.tools.slice(0, 12) : []));
    if (JSON.stringify(messages).length + JSON.stringify(tools).length > 400000) throw Object.assign(new Error('helper_too_long'), { code: 'helper_too_long' });
    return analyst.complete({ messages, tools, maxTokens: int(a.maxTokens), think: a.think === true });
  });
  handle('whisper:list', () => whisper.list());
  handle('whisper:install', () => whisper.install());
  handle('whisper:cancel', () => whisper.cancel());
  handle('whisper:remove', () => whisper.remove());
  handle('whisper:recognize', (a) => whisper.recognize(a.samples instanceof Float32Array ? a.samples : null, a.lang === 'en' ? 'en' : 'ru', str(a.prompt, 300)));
  handle('listen:recognize', (a) => listen.recognize(a.samples instanceof Float32Array ? a.samples : null));
  // Звук идёт четыре раза в секунду, без ответа.
  ipcMain.on('listen:audio', (e, samples) => {
    if (win && e.sender === win.webContents) listen.audio(samples);
  });
  handle('helper:apps', () => helper.apps());
  // Установленные программы с отметками: что уже в списке помощника.
  handle('helper:scanApps', async () => {
    const own = new Set(getSettings().helperApps.filter((a) => a.appId).map((a) => a.id));
    return (await helper.scanApps(true)).map((a) => ({ id: a.id, name: a.name, picked: own.has(a.id) }));
  });
  // Отмеченные галочками: программы из Пуска берутся только из найденного, добавленные вручную остаются.
  handle('helper:setApps', async (a) => {
    const want = new Set(Array.isArray(a.ids) ? a.ids.filter((x) => typeof x === 'string').slice(0, 600) : []);
    const found = await helper.scanApps();
    const manual = getSettings().helperApps.filter((x) => !x.appId);
    const picked = found.filter((x) => want.has(x.id)).map(({ id, name, appId }) => ({ id, name, appId }));
    saveSettings({ helperApps: [...manual, ...picked].slice(0, 300) });
    return helper.apps();
  });
  // Доверенная папка.
  handle('helper:pickRoot', async () => {
    const r = await dialog.showOpenDialog(win, { title: tr('Доверенная папка помощника'), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return getSettings().helperRoot;
    const p = r.filePaths[0];
    const bad = HelperFiles.checkRoot(p);
    if (bad) throw Object.assign(new Error(bad), { code: bad });
    saveSettings({ helperRoot: p });
    helperFiles.forget();
    return p;
  });
  handle('helper:clearRoot', () => {
    saveSettings({ helperRoot: '' });
    helperFiles.forget();
    return '';
  });
  // Действия в доверенной папке. Что можно какой модели, проверяет helper-files.js.
  const F = () => helperFiles;
  const s400 = (x) => str(x, 400);
  handle('hfiles:find', (a) => F().find({ query: s400(a.query), kind: ['file', 'folder'].includes(a.kind) ? a.kind : 'any', ext: str(a.ext, 10), newest: a.newest === true }));
  handle('hfiles:list', (a) => F().list(s400(a.folder)));
  handle('hfiles:open', (a) => F().open(s400(a.name)));
  handle('hfiles:show', (a) => F().show(s400(a.name)));
  handle('hfiles:read', (a) => F().read(s400(a.name), int(a.limit)));
  handle('hfiles:create', (a) => F().create(s400(a.name), str(a.content, 200000)));
  handle('hfiles:append', (a) => F().append(s400(a.name), str(a.text, 20000)));
  handle('hfiles:replace', (a) => F().replace(s400(a.rel), str(a.content, 200000)));
  handle('hfiles:mkdir', (a) => F().mkdir(s400(a.name)));
  handle('hfiles:rename', (a) => F().rename(s400(a.name), s400(a.to)));
  handle('hfiles:what', (a) => F().what(s400(a.name)));
  handle('hfiles:trash', (a) => F().trash(s400(a.rel)));
  handle('hfiles:undo', () => F().undo());
  // Таймеры и напоминания. Первый вызов из окна запускает их: пропущенные приходят сразу.
  handle('helper:timers', () => {
    if (!helperTimersOn) {
      helperTimersOn = true;
      setTimeout(() => helperTimers.start(), 1500);
    }
    return helperTimers.list();
  });
  handle('helper:timerAdd', (a) => helperTimers.add({ kind: a.kind === 'reminder' ? 'reminder' : 'timer', at: Number(a.at), text: str(a.text, 200) }));
  // Память помощника. Записывать можно, только пока она включена в Профиле.
  handle('helper:memory', () => helperMemory.list());
  handle('helper:memoryAdd', (a) => {
    if (!getSettings().helperMemory) throw Object.assign(new Error('helper_no_perm'), { code: 'helper_no_perm' });
    return helperMemory.add(str(a.text, 300));
  });
  handle('helper:memoryRemove', (a) => helperMemory.remove(str(a.id, 64)));
  handle('helper:memoryClear', () => helperMemory.clear());
  handle('helper:timerCancel', (a) => helperTimers.cancel(str(a.id, 20), a.all === true));
  // Громкость Windows: те же клавиши, что на клавиатуре (шаг 2%).
  handle('helper:volume', (a) => {
    if (process.platform !== 'win32') throw Object.assign(new Error('helper_unsupported'), { code: 'helper_unsupported' });
    const key = { up: 175, down: 174, mute: 173 }[a.action];
    if (!key) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    const n = a.action === 'mute' ? 1 : Math.max(1, Math.min(50, int(a.steps) || 5));
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = `$w = New-Object -ComObject WScript.Shell; 1..${n} | ForEach-Object { $w.SendKeys([char]${key}) }`;
    return new Promise((resolve) => execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 15000 }, () => resolve(true)));
  });
  // Снимок экрана, на котором сейчас мышь. В чат он уходит только после подтверждения в окне.
  handle('helper:screenshot', async () => {
    if (!getSettings().helperPerms.send) throw Object.assign(new Error('helper_no_perm'), { code: 'helper_no_perm' });
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
    const list = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = list.find((x) => String(x.display_id) === String(d.id)) || list[0];
    if (!src || src.thumbnail.isEmpty()) throw Object.assign(new Error('helper_screenshot_failed'), { code: 'helper_screenshot_failed' });
    return 'data:image/jpeg;base64,' + src.thumbnail.toJPEG(92).toString('base64');
  });
  handle('helper:addApp', async () => {
    const a = await helper.pickApp(win);
    if (!a) return helper.apps();
    const list = getSettings().helperApps;
    if (list.length >= 300) throw Object.assign(new Error('helper_apps_full'), { code: 'helper_apps_full' });
    if (!list.some((x) => x.path.toLowerCase() === a.path.toLowerCase())) saveSettings({ helperApps: [...list, a] });
    return helper.apps();
  });
  handle('helper:renameApp', (a) => {
    const name = str(a.name, 60).trim();
    if (!name) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    saveSettings({ helperApps: getSettings().helperApps.map((x) => (x.id === a.id ? { ...x, name } : x)) });
    return helper.apps();
  });
  handle('helper:removeApp', (a) => {
    saveSettings({ helperApps: getSettings().helperApps.filter((x) => x.id !== a.id) });
    return helper.apps();
  });
  // Действия на компьютере. Разрешения проверяет helper.js, подтверждение спрашивает интерфейс.
  handle('helper:openApp', (a) => helper.openApp(str(a.id, 20)));
  handle('helper:mkdir', (a) => helper.createFolder(str(a.place, 20), str(a.name, 400)));
  handle('helper:showFolder', () => helper.showLastFolder());
  handle('helper:web', (a) => {
    if (!getSettings().helperPerms.web) throw Object.assign(new Error('helper_no_perm'), { code: 'helper_no_perm' });
    let url = '';
    if (typeof a.query === 'string' && a.query.trim()) url = 'https://www.google.com/search?q=' + encodeURIComponent(a.query.trim().slice(0, 300));
    else if (typeof a.url === 'string' && /^https?:\/\/[^\s]+$/i.test(a.url.trim())) url = a.url.trim().slice(0, 2000);
    if (!url) throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
    browser.open(url);
    return url;
  });

  handle('settings:get', () => ({ ...getSettings(), restartNeeded: STARTUP.gpuHigh !== getSettings().gpuHigh || STARTUP.gpuAccel !== getSettings().gpuAccel }));
  handle('settings:set', (a) => {
    const patch = {};
    if (a.serverUrl !== undefined) {
      const url = normalizeServerUrl(a.serverUrl);
      if (!url) throw Object.assign(new Error('bad_server_url'), { code: 'bad_server_url' });
      if (url !== client.base) chatStore.clear();
      client.setServer(url);
      patch.serverUrl = url;
    }
    if (a.notifications !== undefined) patch.notifications = !!a.notifications;
    if (a.theme !== undefined && THEME_IDS.includes(a.theme)) patch.theme = a.theme;
    // Папка с музыкой меняется только через окно выбора папки (music:pickFolder).
    for (const [k, [ok]] of Object.entries(LOOK)) if (k !== 'musicFolder' && k !== 'helperRoot' && a[k] !== undefined && ok(a[k])) patch[k] = a[k];
    if (a.musicRadios !== undefined) patch.musicRadios = cleanRadios(a.musicRadios);
    const after = saveSettings(patch);
    if (patch.zoom && win) win.webContents.setZoomFactor(after.zoom / 100);
    if ((patch.theme || patch.appTheme) && browser) browser.themeChanged();
    if ((patch.theme || patch.appTheme) && torBrowser) torBrowser.themeChanged();
    if (patch.gpuHigh !== undefined && process.platform === 'win32') setWindowsGpuPreference(after.gpuHigh);
    if (patch.helperGlobal !== undefined) helperShortcut();
    if (patch.callHop !== undefined) hopState.setMode(after.callHop);
    // Мосты tor читает только при запуске: работающий перезапускаем с новыми.
    if ((patch.torBridges !== undefined || patch.torOwn !== undefined) && tor) tor.restartIfRunning().catch(() => {});
    if (patch.serverTor !== undefined && route) route.modeChanged();
    // Видеокарта и ускорение меняются только при запуске.
    after.restartNeeded = STARTUP.gpuHigh !== after.gpuHigh || STARTUP.gpuAccel !== after.gpuAccel;
    return after;
  });

  handle('app:info', () => ({ version: app.getVersion(), dev: DEV }));
  // Политика конфиденциальности и лицензии: тексты лежат в src/legal и едут вместе с приложением.
  handle('app:legal', (a) => {
    const file = { privacy: 'privacy.txt', licenses: 'licenses.txt', ofl: 'OFL-1.1.txt' }[a && a.doc];
    if (!file) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    // По-английски политика из privacy.en.txt, если она есть. Лицензии одни на всех.
    const en = getLang() === 'en' && file === 'privacy.txt' ? path.join(__dirname, '..', 'legal', 'privacy.en.txt') : '';
    return fs.readFileSync(en && fs.existsSync(en) ? en : path.join(__dirname, '..', 'legal', file), 'utf8');
  });
  handle('app:restart', () => {
    if (updater) updater.restart();
    return true;
  });
  handle('app:notify', (a) => {
    // Напоминание из раздела "Вклад": системное уведомление, если окно не в фокусе.
    if (win && win.isFocused()) return false;
    if (win) win.flashFrame(true);
    if (!Notification.isSupported()) return false;
    const n = new Notification({ title: str(a.title, 80), body: str(a.body, 300), icon: ICON });
    n.on('click', () => {
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    n.show();
    return true;
  });
  // Музыка
  handle('music:studio', (a) => music.studioInfo(a.force === true));
  handle('music:folder', () => music.folderInfo());
  // Каталог радио: поиск и добавление найденной станции в "Мои станции" (ссылку знает только main).
  handle('radio:search', (a) => radio.search(a || {}));
  handle('radio:add', (a) => {
    const st = radio.station(String(a.uuid || ''));
    if (!st) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    const s = getSettings();
    if (s.musicRadios.some((r) => r.uuid === a.uuid || r.url === st.url)) return s;
    if (s.musicRadios.length >= 50) throw Object.assign(new Error('radio_full'), { code: 'radio_full' });
    return saveSettings({ musicRadios: cleanRadios([...s.musicRadios, { name: st.name, url: st.url, uuid: a.uuid }]) });
  });
  handle('music:pickFolder', async () => {
    const dir = await music.pickFolder(win);
    if (!dir) return null;
    saveSettings({ musicFolder: dir, musicSource: 'folder' });
    return music.folderInfo();
  });
  handle('win:titlebar', (a) => {
    // Цвета полосы заголовка под тему: фон и значки кнопок.
    const hex = (v, d) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : d);
    if (win && typeof win.setTitleBarOverlay === 'function') {
      win.setTitleBarOverlay({ color: hex(a.color, '#0b0c0e'), symbolColor: hex(a.symbol, '#e8e6e1'), height: TITLEBAR_H });
    }
    return { full: !!(win && win.isFullScreen()), platform: process.platform };
  });
  handle('win:dnd', (a) => {
    doNotDisturb = a.on === true;
    return doNotDisturb;
  });
  handle('win:fullscreen', () => {
    if (win) win.setFullScreen(!win.isFullScreen());
    return !!(win && win.isFullScreen());
  });
  handle('app:gpu', () => gpuInfo());
  handle('app:themes', () => EXTRA_THEMES);
  handle('browser:open', (a) => {
    (a.tor === true ? torBrowser : browser).open(typeof a.url === 'string' && /^https?:\/\//i.test(a.url) ? a.url.slice(0, 2000) : undefined, { blank: true });
    return true;
  });
  // Tor: скачать, подключить, мосты. Сами вкладки Tor открывает браузер (browser.js).
  handle('tor:info', () => tor.info());
  handle('tor:install', () => tor.install());
  handle('tor:cancel', () => tor.cancel());
  handle('tor:remove', () => tor.remove());
  handle('tor:start', async () => {
    tor.want('manual', true);
    return tor.start();
  });
  handle('tor:stop', async () => {
    tor.want('manual', false);
    await tor.stop();
    return tor.info();
  });
  handle('tor:newnym', () => tor.newIdentity());
  handle('tor:route', () => route.info());
  handle('tor:routeCheck', () => route.checkNow());
  handle('tor:checkBridges', (a) => {
    const list = parseBridges(str(a.text, 20000));
    return { count: list.length };
  });
  // Архив, скачанный вручную. Путь знает только main: интерфейс не может подсунуть свой.
  // Не удалось сверить суммы (tor_unverified): интерфейс спрашивает и зовёт tor:installPicked.
  let torPicked = '';
  handle('tor:pickFile', async () => {
    const r = await dialog.showOpenDialog(win, { title: tr('Архив Tor Expert Bundle'), properties: ['openFile'], filters: [{ name: 'tor-expert-bundle', extensions: ['gz'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    torPicked = r.filePaths[0];
    return tor.installFile(torPicked, false);
  });
  handle('tor:installPicked', () => {
    if (!torPicked) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return tor.installFile(torPicked, true);
  });
  // Список готовых аватарок: assets/avatars/avatars.json (новые добавляются туда и файлом рядом).
  handle('app:avatars', () => {
    const j = readJson(path.join(__dirname, '..', 'assets', 'avatars', 'avatars.json'), { avatars: [] });
    const list = (Array.isArray(j.avatars) ? j.avatars : [])
      .filter((a) => a && /^[a-z0-9-]{1,40}$/.test(a.id || '') && fs.existsSync(path.join(__dirname, '..', 'assets', 'avatars', a.id + '.webp')))
      .map((a) => ({ id: a.id, group: str(a.group, 40) || 'base' }));
    const groups = (Array.isArray(j.groups) ? j.groups : [])
      .filter((g) => g && typeof g.id === 'string')
      .map((g) => ({ id: str(g.id, 40), name: str(g.name, 60) || g.id }));
    return { list, groups };
  });
  // Свои эмодзи и стикеры: assets/emoji/emoji.json + картинка id.webp рядом.
  // Набор стикеров (sets) может лежать в своей папке: {"id":"yuna","dir":"yuna"}.
  // Пока картинки нет, эмодзи в списке не показывается.
  handle('app:emoji', () => {
    const dir = path.join(__dirname, '..', 'assets', 'emoji');
    const j = readJson(path.join(dir, 'emoji.json'), { items: [] });
    const sets = (Array.isArray(j.sets) ? j.sets : [])
      .filter((t) => t && /^[a-z0-9-]{1,40}$/.test(t.id || '') && (!t.dir || /^[a-z0-9-]{1,40}$/.test(t.dir)))
      .map((t) => ({ id: t.id, name: str(t.name, 40) || t.id, dir: t.dir || '' }));
    const setDir = new Map(sets.map((t) => [t.id, t.dir]));
    const list = (Array.isArray(j.items) ? j.items : [])
      .filter((e) => e && /^[a-z0-9-]{1,40}$/.test(e.id || ''))
      .map((e) => {
        const set = setDir.has(e.set) ? e.set : (sets[0] && sets[0].id) || 'base';
        const file = (setDir.get(set) ? setDir.get(set) + '/' : '') + e.id + '.webp';
        return {
          id: e.id,
          name: str(e.name, 40) || e.id,
          group: str(e.group, 40) || 'base',
          set,
          file,
          kind: e.kind === 'sticker' ? 'sticker' : 'emoji',
          keys: (Array.isArray(e.keys) ? e.keys : []).map((k) => str(k, 30)).filter(Boolean).slice(0, 10),
        };
      })
      .filter((e) => fs.existsSync(path.join(dir, e.file)));
    const groups = (Array.isArray(j.groups) ? j.groups : []).filter((g) => g && typeof g.id === 'string').map((g) => ({ id: str(g.id, 40), name: str(g.name, 60) || g.id }));
    return { list, groups, sets: sets.map(({ id, name }) => ({ id, name })) };
  });
  handle('app:relaunch', () => {
    app.relaunch();
    app.exit(0);
  });
  handle('app:copy', (a) => {
    clipboard.writeText(str(a.text, 200000));
    return true;
  });
}

// Ctrl+Alt+Пробел зовёт помощника. Внутри окна клавишу ловит интерфейс, а эта, общая
// для Windows, работает, когда окно свёрнуто (например, в игре), если её включили в Профиле.
const HELPER_KEY = 'Control+Alt+Space';
function helperShortcut() {
  if (globalShortcut.isRegistered(HELPER_KEY)) globalShortcut.unregister(HELPER_KEY);
  if (!getSettings().helperGlobal) return;
  // Пока клавиша занята здесь, окно её не видит: о нажатии сообщаем всегда.
  const ok = globalShortcut.register(HELPER_KEY, () => send('helper:hotkey', { background: !(win && win.isFocused()) }));
  if (!ok) send('helper:state', { state: 'key_busy' });
}

// ---------- запуск ----------

registerScheme([schemePrivileges, musicPrivileges]);
setupGpu();

if (process.argv.includes('--ptt-helper')) {
  // Этот процесс запущен от администратора только ради клавиши "говорить" (pttadmin.js).
  runPttHelper(app, process.argv, (onChange) => new PttKey({ onChange }));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    setLang(pickLang(getSettings().lang, app.getLocale()));
    app.setAppUserModelId('studio.twentywords.studio');
    Menu.setApplicationMenu(null);
    // Интерфейсу не нужны камера, микрофон, геопозиция и прочие разрешения браузера.
    // Только полный экран: видео в Материалах и картинки разворачиваются на весь экран.
    // Микрофон: только главному окну и только звук (голосовой ввод в чатах), камеры нет.
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
      if (perm === 'fullscreen') return cb(true);
      const audioOnly = details && Array.isArray(details.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every((t) => t === 'audio');
      cb(perm === 'media' && audioOnly && !!win && wc === win.webContents);
    });
    // Tor нужен до чата: через него идёт запасной путь к серверу.
    tor = new Tor({ config: config.tor, settings: getSettings });
    tor.on('state', (st) => send('tor:state', st));
    setupClient();
    tools = new Tools({
      root: ROOT,
      notify: send,
      onWindow: applyEditorsMode,
      perms: {
        get: () => getSettings().toolPerms,
        set: (id, patch) => {
          const all = { ...getSettings().toolPerms };
          all[id] = { ...(all[id] || {}), ...patch };
          saveSettings({ toolPerms: all });
        },
      },
    });
    tools.setupSession();
    tts = new Tts({ notify: send });
    listen = new Listen({ notify: send, tts });
    helper = new Helper({ notify: send, settings: getSettings });
    whisper = new Whisper({ helper });
    helperMemory = new HelperMemory({ file: path.join(app.getPath('userData'), 'helper-memory.json') });
    helperTimers = new HelperTimers({
      file: path.join(app.getPath('userData'), 'helper-timers.json'),
      onFire: (t, missed) => {
        send('helper:timer', { ...t, missed });
        if (win && !win.isFocused()) {
          win.flashFrame(true);
          if (Notification.isSupported()) {
            const n = new Notification({ title: t.kind === 'timer' ? tr('Таймер') : tr('Напоминание'), body: t.text || tr('Время вышло'), icon: ICON });
            n.on('click', () => {
              if (!win) return;
              if (win.isMinimized()) win.restore();
              win.show();
              win.focus();
            });
            n.show();
          }
        }
      },
    });
    helperFiles = new HelperFiles({ settings: getSettings, canRead: () => { const m = helper.current(); return !!(m && m.writer); }, canChange: () => false });
    analyst = new Analyst({ helper, files: helperFiles, settings: getSettings, notify: send });
    helper.keepEngine = () => analyst.installed();
    images = new Images({ helper, settings: getSettings, notify: send });
    helperShortcut();
    runner = new Runner({
      notify: send,
      onWindow: applyEditorsMode,
      blockedHost: () => {
        try {
          return new URL(getSettings().serverUrl).hostname;
        } catch {
          return '';
        }
      },
    });
    radio = new RadioCatalog();
    music = new Music({
      catalog: radio,
      config,
      settings: getSettings,
      server: {
        list: () => client.request('GET', '/api/materials/music'),
        url: (id) => client.request('GET', '/api/materials/files/' + int(id) + '/url?inline=1'),
      },
    });
    materials = new Materials({ client, notify: send, window: () => win });
    core = new Core({ client });
    const torSettings = () => {
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      send('tor:openSettings', {});
    };
    const themeOf = () => ({ theme: getSettings().theme, appTheme: getSettings().appTheme, extra: EXTRA_THEMES });
    // Музыка встаёт на паузу, пока звук идёт хоть в одном из двух браузеров.
    const onAudio = () => send('browser:audio', { on: !!((browser && browser.audible) || (torBrowser && torBrowser.audible)) });
    const studioTiles = config.browser && config.browser.studio;
    browser = new Browser({
      icon: ICON,
      tor,
      openSettings: torSettings,
      openOther: (url) => torBrowser.open(url, { blank: true }),
      themeOf,
      onAudio,
      studio: studioTiles,
    });
    torBrowser = new Browser({
      icon: ICON,
      tor,
      torOnly: true,
      openSettings: torSettings,
      openOther: (url) => browser.open(url, { blank: true }),
      themeOf,
      onAudio,
      studio: studioTiles,
    });
    music.setupProtocol();
    registerIpc();
    createWindow();
    updater = setupUpdater(send);
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (helper) helper.stop();
    if (listen) listen.stop(true);
    if (whisper) whisper.stop();
    if (analyst) analyst.stop();
    if (images) images.stopDraw();
    if (helperTimers) helperTimers.stop();
    pttKey.stop();
    pttAdmin.stop();
    if (tor) tor.stop();
  });

  app.on('window-all-closed', () => {
    for (const c of aiStreams.values()) c.abort();
    if (client) client.disconnect();
    app.quit();
  });
}
