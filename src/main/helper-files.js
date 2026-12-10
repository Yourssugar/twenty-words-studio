// Доверенная папка помощника: одна папка, которую человек сам выбрал в Профиле.
// Внутри неё помощник находит и открывает файлы, а с моделью 4B ещё читает, создаёт,
// дописывает, правит, переименовывает и удаляет в Корзину (удаление с подтверждением,
// его спрашивает интерфейс). За пределы папки не выходит: каждый путь проверяется здесь,
// ссылки и точки соединения внутри папки пропускаются.
//
// Перед правкой и переименованием старое состояние запоминается, последние 20 действий
// можно отменить ("отмени"). Копии старых версий лежат в userData/helper-undo и
// стираются при следующем запуске студии.

const { app, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const err = (code, extra) => Object.assign(new Error(code), { code }, extra || {});
const BAD_NAME = /[<>:"|?*\u0000-\u001f]/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
// Что можно открыть в обычной программе. Остальное (программы, скрипты, ярлыки) только
// показываем в Проводнике: двойной клик по .js или .bat в Windows запускает его.
const OPEN_OK = new Set(('txt md csv json log ini xml srt pdf doc docx xls xlsx ppt pptx odt ods odp rtf epub ' +
  'png jpg jpeg gif webp bmp tif tiff svg ico psd kra xcf blend aseprite ' +
  'mp3 wav ogg flac m4a aac opus mp4 mkv avi mov webm wmv m4v zip 7z rar').split(' '));
// Текстовые файлы, которые помощник читает, создаёт и правит.
const TEXT_EXT = new Set('txt md csv json log ini xml srt html htm css js ts py yaml yml'.split(' '));
const MAX_READ = 256 * 1024;
const MAX_ENTRIES = 20000;
const MAX_DEPTH = 8;
const SKIP_DIRS = new Set(['node_modules', '.git', '$recycle.bin', 'system volume information']);
const UNDO_MAX = 20;

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[_\-.]+/g, ' ').replace(/[^a-zа-я0-9 /]+/g, ' ').replace(/\s+/g, ' ').trim();
const extOf = (p) => path.extname(p).slice(1).toLowerCase();

function dist(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

class HelperFiles {
  // settings: () => настройки; canRead: () => выбрана ли модель, которой можно читать файлы (4B).
  // canChange: () => можно ли менять файлы. С 0.9.4 нельзя никому: 4B натворила бы дел по ошибке.
  constructor({ settings, canRead, canChange }) {
    this.settings = settings;
    this.canRead = canRead;
    this.canChange = canChange || (() => false);
    this.undoDir = path.join(app.getPath('userData'), 'helper-undo');
    this.journal = [];
    this.seq = 0;
    this.index = null; // { root, at, entries }
    fs.rmSync(this.undoDir, { recursive: true, force: true });
  }

  // ---------- папка ----------

  root() {
    const r = this.settings().helperRoot;
    if (!r) throw err('helper_no_root');
    if (!fs.existsSync(r)) throw err('helper_root_missing');
    return fs.realpathSync(r);
  }

  // Какую папку можно сделать доверенной: не корень диска, не домашняя папка целиком
  // и не системные папки.
  static checkRoot(p) {
    const abs = path.resolve(p);
    const low = (x) => path.resolve(x).toLowerCase().replace(/[\\/]+$/, '');
    const a = low(abs);
    if (path.parse(abs).root.toLowerCase().replace(/[\\/]+$/, '') === a) return 'helper_root_drive';
    if (a === low(os.homedir())) return 'helper_root_home';
    const env = process.env;
    const sys = [env.SystemRoot, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, env.APPDATA, env.LOCALAPPDATA, app.getPath('userData'), path.join(os.homedir(), 'AppData')].filter(Boolean).map(low);
    if (sys.some((s) => a === s || a.startsWith(s + path.sep) || s.startsWith(a + path.sep))) return 'helper_root_system';
    return '';
  }

  // Путь внутри папки по относительному имени. Ничего не создаёт.
  safe(rel) {
    const root = this.root();
    const raw = String(rel || '').split(/[\\/]+/).map((s) => s.trim()).filter(Boolean);
    if (raw.length > MAX_DEPTH) throw err('helper_bad_name');
    for (const s of raw) {
      if (s === '.' || s === '..' || s.length > 120 || BAD_NAME.test(s) || RESERVED.test(s) || /[. ]$/.test(s)) throw err('helper_bad_name');
    }
    const full = path.join(root, ...raw);
    // Ближайшая существующая папка на пути должна по-настоящему лежать внутри (без ссылок наружу).
    let probe = full;
    while (!fs.existsSync(probe)) probe = path.dirname(probe);
    const real = fs.realpathSync(probe);
    if (real !== root && !real.startsWith(root + path.sep)) throw err('helper_outside');
    return full;
  }

  rel(full) {
    return path.relative(this.root(), full).split(path.sep).join('/');
  }

  // ---------- поиск ----------

  walk() {
    const root = this.root();
    if (this.index && this.index.root === root && Date.now() - this.index.at < 10000) return this.index.entries;
    const entries = [];
    const go = (dir, depth) => {
      let list;
      try {
        list = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of list) {
        if (entries.length >= MAX_ENTRIES) return;
        if (e.isSymbolicLink() || e.name.startsWith('.') || SKIP_DIRS.has(e.name.toLowerCase())) continue;
        const full = path.join(dir, e.name);
        let st;
        try {
          st = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) continue;
        const dirFlag = st.isDirectory();
        // Точка соединения (junction) в Windows выглядит папкой, но ведёт куда угодно.
        if (dirFlag) {
          try {
            if (fs.realpathSync(full) !== full) continue;
          } catch {
            continue;
          }
        }
        entries.push({ full, rel: path.relative(root, full).split(path.sep).join('/'), name: e.name, dir: dirFlag, size: dirFlag ? 0 : st.size, mtime: st.mtimeMs });
        if (dirFlag && depth < MAX_DEPTH) go(full, depth + 1);
      }
    };
    go(root, 1);
    this.index = { root, at: Date.now(), entries };
    return entries;
  }

  forget() {
    this.index = null;
  }

  score(e, q) {
    const name = norm(e.name);
    const stem = norm(e.dir ? e.name : e.name.slice(0, e.name.length - path.extname(e.name).length));
    if (!q) return 1;
    if (name === q || stem === q) return 100;
    if (norm(e.rel) === q) return 98;
    if (stem.startsWith(q)) return 80;
    if (stem.includes(q)) return 70;
    const words = q.split(' ');
    const relN = norm(e.rel);
    if (words.every((w) => relN.includes(w))) return 60;
    // Окончания: "отчёта" и "отчет", "заметки" и "заметка".
    if (words.every((w) => w.length >= 4 && relN.includes(w.slice(0, -1)))) return 55;
    const d = dist(stem, q);
    if (q.length >= 4 && d <= (q.length >= 8 ? 2 : 1)) return 50 - d;
    return 0;
  }

  // query: часть имени или пути; kind: file | folder | any; ext: расширение; newest: сначала новые.
  find({ query, kind, ext, newest }) {
    const q = norm(query);
    const e2 = String(ext || '').toLowerCase().replace(/^\./, '');
    const out = [];
    for (const e of this.walk()) {
      if (kind === 'file' && e.dir) continue;
      if (kind === 'folder' && !e.dir) continue;
      if (e2 && extOf(e.name) !== e2) continue;
      const s = this.score(e, q);
      if (s > 0) out.push({ ...e, score: s });
    }
    out.sort((a, b) => (newest ? b.mtime - a.mtime : b.score - a.score || b.mtime - a.mtime));
    return out.slice(0, 8).map(({ rel, name, dir, size, mtime, score }) => ({ rel, name, dir, size, mtime: Math.round(mtime), score }));
  }

  // Один файл или папка по тому, как его назвали. Точный путь важнее похожего имени.
  resolve(name, kind) {
    const s = String(name || '').trim();
    if (!s) throw err('bad_input');
    if (/[\\/]/.test(s) || /\.[a-z0-9]{1,5}$/i.test(s)) {
      const full = this.safe(s);
      if (fs.existsSync(full)) {
        const dir = fs.statSync(full).isDirectory();
        if ((kind === 'file' && dir) || (kind === 'folder' && !dir)) throw err('helper_file_missing', { detail: s });
        return full;
      }
    }
    const hits = this.find({ query: s, kind });
    if (!hits.length || hits[0].score < 50) throw err('helper_file_missing', { detail: s });
    if (hits[1] && hits[1].score === hits[0].score && hits[0].score < 100) throw err('helper_file_many', { detail: hits.slice(0, 4).map((h) => h.rel) });
    return this.safe(hits[0].rel);
  }

  // ---------- просмотр (2B и 4B) ----------

  list(folder) {
    const dir = folder ? this.resolve(folder, 'folder') : this.root();
    const items = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') && !e.isSymbolicLink())
      .map((e) => ({ name: e.name, dir: e.isDirectory() }))
      .sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
    return { folder: this.rel(dir) || '', total: items.length, items: items.slice(0, 40) };
  }

  async open(name) {
    const full = name ? this.resolve(name, 'any') : this.root();
    const rel = this.rel(full);
    if (fs.statSync(full).isDirectory()) {
      await shell.openPath(full);
      return { rel, how: 'folder' };
    }
    if (!OPEN_OK.has(extOf(full))) {
      shell.showItemInFolder(full);
      return { rel, how: 'shown' };
    }
    const e = await shell.openPath(full);
    if (e) {
      shell.showItemInFolder(full);
      return { rel, how: 'shown' };
    }
    return { rel, how: 'opened' };
  }

  show(name) {
    const full = name ? this.resolve(name, 'any') : this.root();
    if (full === this.root()) shell.openPath(full);
    else shell.showItemInFolder(full);
    return { rel: this.rel(full) };
  }

  // ---------- работа с содержимым ----------

  read4b() {
    if (!this.canRead()) throw err('helper_need_4b');
  }

  // Создавать, менять, переносить и удалять файлы помощнику больше нельзя.
  write4b() {
    if (!this.canChange()) throw err('helper_read_only');
  }

  read(name, limit) {
    this.read4b();
    const full = this.resolve(name, 'file');
    if (!TEXT_EXT.has(extOf(full))) throw err('helper_not_text', { detail: this.rel(full) });
    const st = fs.statSync(full);
    if (st.size > MAX_READ) throw err('helper_file_big', { detail: this.rel(full) });
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) throw err('helper_not_text', { detail: this.rel(full) });
    let text = buf.toString('utf8').replace(/^﻿/, '');
    const max = Math.max(500, Math.min(40000, limit || 12000));
    const cut = text.length > max;
    if (cut) text = text.slice(0, max);
    return { rel: this.rel(full), text, cut, chars: buf.length };
  }

  // Имя нового текстового файла: без расширения будет .txt.
  newFile(name) {
    let s = String(name || '').trim();
    if (!s) throw err('bad_input');
    if (!path.extname(s)) s += '.txt';
    if (!TEXT_EXT.has(extOf(s))) throw err('helper_bad_ext');
    return this.safe(s);
  }

  backup(full) {
    fs.mkdirSync(this.undoDir, { recursive: true });
    const b = path.join(this.undoDir, `${++this.seq}-${path.basename(full)}`);
    fs.copyFileSync(full, b);
    return b;
  }

  remember(entry) {
    this.journal.push({ ...entry, at: Date.now() });
    while (this.journal.length > UNDO_MAX) {
      const old = this.journal.shift();
      if (old.backup) fs.rmSync(old.backup, { force: true });
    }
    this.forget();
  }

  create(name, content) {
    this.write4b();
    const full = this.newFile(name);
    if (fs.existsSync(full)) throw err('helper_file_exists', { detail: this.rel(full) });
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, String(content || ''), 'utf8');
    this.remember({ kind: 'create', full });
    return { rel: this.rel(full) };
  }

  // Дописать в конец. Файла нет: создаётся.
  append(name, text) {
    this.write4b();
    let full;
    try {
      full = this.resolve(name, 'file');
    } catch (e) {
      if (e.code !== 'helper_file_missing') throw e;
      return { ...this.create(name, String(text || '').trim() + '\n'), created: true };
    }
    if (!TEXT_EXT.has(extOf(full))) throw err('helper_not_text', { detail: this.rel(full) });
    const old = fs.readFileSync(full, 'utf8');
    const backup = this.backup(full);
    const sep = old && !old.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(full, old + sep + String(text || '').trim() + '\n', 'utf8');
    this.remember({ kind: 'edit', full, backup });
    return { rel: this.rel(full), created: false };
  }

  // Новое содержимое целиком (правка: текст переписала модель, человек видел изменения).
  replace(rel, content) {
    this.write4b();
    const full = this.safe(rel);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) throw err('helper_file_missing', { detail: rel });
    if (!TEXT_EXT.has(extOf(full))) throw err('helper_not_text', { detail: rel });
    const backup = this.backup(full);
    fs.writeFileSync(full, String(content || ''), 'utf8');
    this.remember({ kind: 'edit', full, backup });
    return { rel: this.rel(full) };
  }

  mkdir(name) {
    this.write4b();
    const full = this.safe(name);
    if (fs.existsSync(full)) return { rel: this.rel(full), existed: true };
    fs.mkdirSync(full, { recursive: true });
    this.remember({ kind: 'create', full });
    return { rel: this.rel(full), existed: false };
  }

  // Переименовать или переложить в другую папку внутри доверенной. Поверх другого файла нельзя.
  rename(name, to) {
    this.write4b();
    const from = this.resolve(name, 'any');
    let target = String(to || '').trim();
    if (!target) throw err('bad_input');
    // Только новое имя без папки: остаётся рядом. Старое расширение сохраняется, если не указали новое.
    if (!/[\\/]/.test(target)) {
      if (!fs.statSync(from).isDirectory() && !path.extname(target)) target += path.extname(from);
      target = path.join(path.relative(this.root(), path.dirname(from)), target);
    } else if (target.endsWith('/') || target.endsWith('\\')) {
      target = path.join(target, path.basename(from));
    }
    const dest = this.safe(target);
    if (fs.existsSync(dest)) throw err('helper_file_exists', { detail: this.rel(dest) });
    if (dest.startsWith(from + path.sep)) throw err('helper_bad_name');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(from, dest);
    this.remember({ kind: 'rename', full: dest, from });
    return { from: this.rel(from), rel: this.rel(dest) };
  }

  // Сначала интерфейс спрашивает человека (what), потом удаляет (trash).
  what(name) {
    this.write4b();
    const full = this.resolve(name, 'any');
    if (full === this.root()) throw err('helper_bad_name');
    const dir = fs.statSync(full).isDirectory();
    let count = 0;
    if (dir) count = this.walk().filter((e) => e.full.startsWith(full + path.sep)).length;
    return { rel: this.rel(full), dir, count };
  }

  async trash(rel) {
    this.write4b();
    const full = this.safe(rel);
    if (full === this.root() || !fs.existsSync(full)) throw err('helper_file_missing', { detail: rel });
    try {
      await shell.trashItem(full);
    } catch {
      throw err('helper_trash_failed');
    }
    this.remember({ kind: 'trash', full });
    return { rel };
  }

  // ---------- отмена ----------

  async undo() {
    this.write4b();
    const e = this.journal.pop();
    if (!e) throw err('helper_nothing_undo');
    this.forget();
    const rel = (p) => {
      try {
        return this.rel(p);
      } catch {
        return path.basename(p);
      }
    };
    if (e.kind === 'create') {
      if (fs.existsSync(e.full)) await shell.trashItem(e.full).catch(() => {});
      return { kind: e.kind, rel: rel(e.full) };
    }
    if (e.kind === 'edit') {
      fs.copyFileSync(e.backup, e.full);
      fs.rmSync(e.backup, { force: true });
      return { kind: e.kind, rel: rel(e.full) };
    }
    if (e.kind === 'rename') {
      if (fs.existsSync(e.from)) throw err('helper_file_exists', { detail: rel(e.from) });
      fs.mkdirSync(path.dirname(e.from), { recursive: true });
      fs.renameSync(e.full, e.from);
      return { kind: e.kind, rel: rel(e.from) };
    }
    // Удалённое лежит в Корзине Windows, вернуть его оттуда можно только вручную.
    throw err('helper_undo_trash', { detail: rel(e.full) });
  }

  lastAction() {
    const e = this.journal[this.journal.length - 1];
    return e ? e.kind : '';
  }
}

module.exports = { HelperFiles, TEXT_EXT, OPEN_OK };
