// Память помощника: короткие заметки о пользователе ("зовут Саша", "по вечерам играет
// в Dota", "Богдан отвечает за звук"). Хранятся только на этом компьютере, в
// userData/helper-memory.json. Модель видит их в начале каждого разговора.
// Посмотреть, удалить и выключить можно в Профиле.

const crypto = require('crypto');
const fs = require('fs');

const MAX_NOTES = 30;
const MAX_TEXT = 160;

const err = (code) => Object.assign(new Error(code), { code });
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

class HelperMemory {
  constructor({ file }) {
    this.file = file;
    this.notes = null;
  }

  load() {
    if (this.notes) return this.notes;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.notes = (Array.isArray(j.notes) ? j.notes : [])
        .filter((n) => n && typeof n.text === 'string' && n.text.trim())
        .map((n) => ({ id: String(n.id || crypto.randomUUID()), text: n.text.slice(0, MAX_TEXT), at: Number(n.at) || 0 }))
        .slice(-MAX_NOTES);
    } catch {
      this.notes = [];
    }
    return this.notes;
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ notes: this.notes }, null, 1));
    fs.renameSync(tmp, this.file);
  }

  list() {
    return this.load().map((n) => ({ ...n }));
  }

  // Та же заметка ещё раз (или почти та же) не дублируется, а обновляется.
  add(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    if (t.length < 3) throw err('bad_input');
    const notes = this.load();
    const k = norm(t);
    const same = notes.findIndex((n) => {
      const x = norm(n.text);
      return x === k || (x.length > 12 && k.includes(x)) || (k.length > 12 && x.includes(k));
    });
    const note = { id: crypto.randomUUID(), text: t, at: Date.now() };
    if (same >= 0) notes.splice(same, 1);
    notes.push(note);
    // Места нет: забывается самая старая.
    while (notes.length > MAX_NOTES) notes.shift();
    this.save();
    return { note, replaced: same >= 0, list: this.list() };
  }

  remove(id) {
    const notes = this.load();
    const i = notes.findIndex((n) => n.id === id);
    if (i < 0) throw err('not_found');
    notes.splice(i, 1);
    this.save();
    return this.list();
  }

  clear() {
    this.notes = [];
    this.save();
    return [];
  }
}

module.exports = { HelperMemory, MAX_NOTES, MAX_TEXT };
