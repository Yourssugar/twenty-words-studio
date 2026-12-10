// Таймеры и напоминания помощника ("поставь таймер на 10 минут", "напомни в 18:30 позвонить").
// Живут здесь, а не в окне: в свёрнутом окне таймеры Chromium засыпают до минуты, а напоминание
// должно прийти вовремя. Хранятся в файле, поэтому переживают перезапуск студии; то, что
// пропустили, пока студия была закрыта, приходит сразу после запуска с пометкой "пропущено".

const fs = require('fs');

const MAX = 30;
const DAY = 24 * 60 * 60 * 1000;

class HelperTimers {
  constructor({ file, onFire }) {
    this.file = file;
    this.onFire = onFire; // (таймер, пропущен ли) -> показать и сказать
    this.items = [];
    this.handles = new Map();
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(j)) this.items = j.filter((t) => t && typeof t.id === 'string' && Number.isFinite(t.at) && typeof t.text === 'string');
    } catch {
      this.items = [];
    }
  }

  // Запуск после того, как окно готово принимать события.
  start() {
    const now = Date.now();
    for (const t of [...this.items]) {
      if (t.at <= now) this.fire(t, now - t.at > 60000);
      else this.arm(t);
    }
  }

  save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.items));
    } catch {
      /* не записалось: таймеры живут до закрытия */
    }
  }

  arm(t) {
    clearTimeout(this.handles.get(t.id));
    // setTimeout не дружит с задержками больше 24,8 суток, а у нас всё в пределах недели.
    this.handles.set(t.id, setTimeout(() => this.fire(t, false), Math.max(0, t.at - Date.now())));
  }

  fire(t, missed) {
    this.handles.delete(t.id);
    this.items = this.items.filter((x) => x.id !== t.id);
    this.save();
    this.onFire(t, missed);
  }

  // kind: timer | reminder; at: время срабатывания в мс.
  add({ kind, at, text }) {
    const now = Date.now();
    if (!Number.isFinite(at) || at <= now || at > now + 7 * DAY) throw Object.assign(new Error('helper_bad_time'), { code: 'helper_bad_time' });
    if (this.items.length >= MAX) throw Object.assign(new Error('helper_timers_full'), { code: 'helper_timers_full' });
    const t = { id: Math.random().toString(36).slice(2, 10), kind: kind === 'reminder' ? 'reminder' : 'timer', at: Math.round(at), text: String(text || '').trim().slice(0, 200), created: now };
    this.items.push(t);
    this.items.sort((a, b) => a.at - b.at);
    this.save();
    this.arm(t);
    return t;
  }

  list() {
    return this.items.map((t) => ({ ...t }));
  }

  // id: один; all: все.
  cancel(id, all) {
    const gone = all ? this.items : this.items.filter((t) => t.id === id);
    for (const t of gone) clearTimeout(this.handles.get(t.id));
    this.items = all ? [] : this.items.filter((t) => t.id !== id);
    this.save();
    return gone.length;
  }

  stop() {
    for (const h of this.handles.values()) clearTimeout(h);
    this.handles.clear();
  }
}

module.exports = { HelperTimers };
