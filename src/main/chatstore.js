// Чат на диске: история для работы без сети, очередь неотправленного и голосовые,
// которые ждут связи.
//
// Всё лежит в папке профиля Windows (userData) и привязано к серверу и человеку:
//   chat-cache.bin   последние сообщения комнат, список людей и комнат (до 300 на комнату)
//   outbox.bin       текстовые сообщения, которые ещё не дошли до сервера
//   voice-outbox/    голосовые, которые ещё не дошли (index.json и файлы .webm)
// История и очередь шифруются средствами Windows (DPAPI, safeStorage): скопированный
// на другой компьютер файл не прочитать. Если шифрование недоступно, на диск они
// не пишутся и живут до закрытия программы. При выходе из аккаунта всё стирается.

const fs = require('fs');
const path = require('path');

const CACHE_PER_ROOM = 300;
const CACHE_MAX_BYTES = 8 * 1024 * 1024;
const VOICE_MAX = 30;

class ChatStore {
  constructor({ dir, safeStorage }) {
    this.dir = dir;
    this.safe = safeStorage;
    this.voiceDir = path.join(dir, 'voice-outbox');
  }

  get canEncrypt() {
    try {
      return this.safe.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  readSecret(name) {
    if (!this.canEncrypt) return null;
    try {
      return JSON.parse(this.safe.decryptString(fs.readFileSync(path.join(this.dir, name))));
    } catch {
      return null;
    }
  }

  writeSecret(name, data) {
    if (!this.canEncrypt) return;
    const file = path.join(this.dir, name);
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(file + '.tmp', this.safe.encryptString(JSON.stringify(data)), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }

  remove(name) {
    try {
      fs.unlinkSync(path.join(this.dir, name));
    } catch {
      /* файла нет */
    }
  }

  // ---------- очередь текстовых сообщений (для StudioClient) ----------

  queueStore(base) {
    return {
      load: () => {
        const d = this.readSecret('outbox.bin');
        return d && d.base === base() && Array.isArray(d.items) ? d.items : [];
      },
      save: (items) => {
        if (!items.length) this.remove('outbox.bin');
        else this.writeSecret('outbox.bin', { base: base(), items });
      },
    };
  }

  // ---------- история ----------

  loadCache(base) {
    const d = this.readSecret('chat-cache.bin');
    return d && d.base === base ? d : null;
  }

  saveCache(base, data) {
    if (!data || !data.me || !data.me.id) return false;
    const msgs = {};
    for (const [room, list] of Object.entries(data.msgs || {})) {
      if (typeof room !== 'string' || room.length > 64 || !Array.isArray(list)) continue;
      msgs[room] = list.slice(-CACHE_PER_ROOM);
    }
    const out = { base, at: Date.now(), me: data.me, users: data.users || [], rooms: data.rooms || [], msgs };
    // Слишком большой кэш режем: у каждой комнаты остаётся меньше старых сообщений.
    let json = JSON.stringify(out);
    for (let keep = CACHE_PER_ROOM; json.length > CACHE_MAX_BYTES && keep > 20; keep = Math.floor(keep / 2)) {
      for (const room of Object.keys(out.msgs)) out.msgs[room] = out.msgs[room].slice(-keep);
      json = JSON.stringify(out);
    }
    if (json.length > CACHE_MAX_BYTES) return false;
    this.writeSecret('chat-cache.bin', out);
    return true;
  }

  // ---------- голосовые, которые ждут связи ----------

  voiceIndex() {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(this.voiceDir, 'index.json'), 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  saveVoiceIndex(list) {
    fs.mkdirSync(this.voiceDir, { recursive: true });
    const file = path.join(this.voiceDir, 'index.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(list));
    fs.renameSync(file + '.tmp', file);
  }

  addVoice(item, audio) {
    const list = this.voiceIndex();
    if (list.length >= VOICE_MAX) return false;
    fs.mkdirSync(this.voiceDir, { recursive: true });
    fs.writeFileSync(path.join(this.voiceDir, item.cid + '.webm'), audio);
    list.push(item);
    this.saveVoiceIndex(list);
    return true;
  }

  voiceAudio(cid) {
    return fs.readFileSync(path.join(this.voiceDir, cid + '.webm'));
  }

  dropVoice(cid) {
    const list = this.voiceIndex();
    const next = list.filter((v) => v.cid !== cid);
    if (next.length !== list.length) this.saveVoiceIndex(next);
    try {
      fs.unlinkSync(path.join(this.voiceDir, cid + '.webm'));
    } catch {
      /* уже нет */
    }
  }

  /** Выход из аккаунта или другой сервер: стереть всё. */
  clear() {
    this.remove('chat-cache.bin');
    this.remove('outbox.bin');
    fs.rmSync(this.voiceDir, { recursive: true, force: true });
  }
}

module.exports = { ChatStore };
