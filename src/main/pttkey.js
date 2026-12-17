// Клавиша "говорить" в звонке, когда окно приложения не активно: свернули, играете,
// работаете в другой программе. Electron умеет только глобальные сочетания, и то без
// отпускания, поэтому тут uiohook-napi: системный перехват клавиатуры (на Windows это
// SetWindowsHookEx). Нажатие не забирается у других программ, они его тоже получают.
//
// Перехват включён только во время звонка в режиме "по кнопке". Наружу уходит одно:
// нажата выбранная клавиша или отпущена. Остальные клавиши сравниваются с ней и
// забываются сразу же, никуда не пишутся и не отправляются.
//
// Клавиша в настройках (callPttKey): части через "+", не больше четырёх. Часть это
// KeyboardEvent.code ("ControlRight", "KeyT", "F9"), Ctrl/Alt/Shift/Meta (любой из
// двух, левый или правый) или кнопка мыши Mouse3 (колёсико), Mouse4 и Mouse5 (боковые).
// "Говорить" включено, пока зажаты все части.
//
// Модуль не знает про Electron: его можно проверить обычным node.

// KeyboardEvent.code (так клавиша хранится в настройках) -> коды uiohook.
// У цифр на цифровом блоке при выключенном Num Lock другой код, ловим оба.
const SAME = [
  'Tab', 'CapsLock', 'Space', 'Backquote', 'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'ScrollLock', 'NumLock', 'PrintScreen',
  'Semicolon', 'Equal', 'Comma', 'Minus', 'Period', 'Slash', 'BracketLeft', 'Backslash', 'BracketRight',
  'Quote', 'Backspace', 'Enter', 'Escape', 'NumpadMultiply', 'NumpadAdd', 'NumpadSubtract',
  'NumpadDecimal', 'NumpadDivide', 'NumpadEnter', 'ShiftRight', 'AltRight', 'MetaRight',
];
const RENAMED = { ControlLeft: 'Ctrl', ControlRight: 'CtrlRight', AltLeft: 'Alt', ShiftLeft: 'Shift', MetaLeft: 'Meta' };
const NUMPAD_OFF = {
  Numpad0: 'NumpadInsert', Numpad1: 'NumpadEnd', Numpad2: 'NumpadArrowDown', Numpad3: 'NumpadPageDown',
  Numpad4: 'NumpadArrowLeft', Numpad6: 'NumpadArrowRight', Numpad7: 'NumpadHome', Numpad8: 'NumpadArrowUp',
  Numpad9: 'NumpadPageUp', NumpadDecimal: 'NumpadDelete',
};
const VC_PAUSE = 0x0e45; // в таблице uiohook-napi её нет, код из libuiohook
const ANY_SIDE = { Ctrl: ['Ctrl', 'CtrlRight'], Alt: ['Alt', 'AltRight'], Shift: ['Shift', 'ShiftRight'], Meta: ['Meta', 'MetaRight'] };
const MOUSE = { Mouse3: 3, Mouse4: 4, Mouse5: 5 }; // номера кнопок у uiohook; левую и правую не берём
const SPEC_RE = /^[A-Za-z0-9]{2,24}(\+[A-Za-z0-9]{2,24}){0,3}$/;

function hookCodes(code, K) {
  if (typeof code !== 'string') return [];
  const out = [];
  const add = (name) => {
    if (typeof K[name] === 'number') out.push(K[name]);
  };
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) add(m[1]);
  else if ((m = /^Digit(\d)$/.exec(code))) add(m[1]);
  else if (/^Numpad\d$/.test(code) || /^F([1-9]|1\d|2[0-4])$/.test(code)) add(code);
  else if (RENAMED[code]) add(RENAMED[code]);
  else if (SAME.includes(code)) add(code);
  else if (code === 'Pause') out.push(VC_PAUSE);
  if (NUMPAD_OFF[code]) add(NUMPAD_OFF[code]);
  return out;
}

// Разобрать клавишу из настроек: [{ keys: [коды uiohook], mouse: номер }] или [], если
// что-то в ней не поддерживается.
function parseSpec(spec, K) {
  if (typeof spec !== 'string' || !SPEC_RE.test(spec)) return [];
  const parts = [];
  for (const name of spec.split('+')) {
    if (MOUSE[name]) parts.push({ keys: [], mouse: MOUSE[name] });
    else {
      const keys = ANY_SIDE[name] ? ANY_SIDE[name].map((n) => K[n]).filter((c) => typeof c === 'number') : hookCodes(name, K);
      if (!keys.length) return [];
      parts.push({ keys, mouse: 0 });
    }
  }
  return parts;
}

class PttKey {
  /** onChange(down): клавиша нажата (true) или отпущена (false). load(): модуль uiohook-napi. */
  constructor({ onChange, load }) {
    this.onChange = onChange;
    this.load = load || (() => require('uiohook-napi'));
    this.lib = null;
    this.error = '';
    this.parts = [];
    this.watch = new Set(); // коды из parts: только их и запоминаем
    this.held = new Set(); // какие из них сейчас зажаты
    this.down = false;
    this.running = false;
  }

  lib_() {
    if (this.lib || this.error) return this.lib;
    try {
      this.lib = this.load();
      const hook = this.lib.uIOhook;
      hook.on('keydown', (e) => this.key(e.keycode, true));
      hook.on('keyup', (e) => this.key(e.keycode, false));
      hook.on('mousedown', (e) => this.key('m' + e.button, true));
      hook.on('mouseup', (e) => this.key('m' + e.button, false));
    } catch (err) {
      this.lib = null;
      this.error = (err && err.message) || String(err);
    }
    return this.lib;
  }

  key(code, down) {
    if (!this.running || !this.watch.has(code)) return;
    if (down) this.held.add(code);
    else this.held.delete(code);
    const now = this.parts.every((p) => (p.mouse ? this.held.has('m' + p.mouse) : p.keys.some((c) => this.held.has(c))));
    // Пока клавишу держат, система повторяет keydown: шлём только смену состояния.
    if (now === this.down) return;
    this.down = now;
    this.onChange(now);
  }

  /** Слушать клавишу spec (как в настройках) или перестать (spec пустой). true, если слушаем. */
  set(spec) {
    const parts = spec ? parseSpec(spec, (this.lib_() || {}).UiohookKey || {}) : [];
    if (!parts.length) {
      this.stop();
      return false;
    }
    if (JSON.stringify(parts) !== JSON.stringify(this.parts)) {
      this.parts = parts;
      this.watch = new Set(parts.flatMap((p) => (p.mouse ? ['m' + p.mouse] : p.keys)));
      this.held.clear();
      if (this.down) {
        this.down = false;
        this.onChange(false);
      }
    }
    if (this.running) return true;
    try {
      this.lib.uIOhook.start();
      this.running = true;
    } catch (err) {
      this.error = (err && err.message) || String(err);
      return false;
    }
    return true;
  }

  stop() {
    this.parts = [];
    this.watch = new Set();
    this.held.clear();
    if (this.down) {
      this.down = false;
      this.onChange(false);
    }
    if (!this.running) return;
    this.running = false;
    try {
      this.lib.uIOhook.stop();
    } catch (err) {
      console.warn('ptt key: stop', err);
    }
  }
}

module.exports = { PttKey, hookCodes, parseSpec, SPEC_RE };
