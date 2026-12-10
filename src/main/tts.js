// Голоса Piper для озвучки сообщений: скачиваются по кнопке в Профиле и работают без интернета.
//
// Движок: sherpa-onnx 1.13 в сборке WebAssembly (пакет sherpa-onnx из npm, около 4 МБ), качается
// вместе с первым голосом. Синтез идёт в отдельном процессе tts-worker.js: в движке есть espeak-ng
// под GPL, так он остаётся отдельной программой. Процесс засыпает через 3 минуты без дела.
// Версия 2.x не подходит: из неё убрали espeak-ng, а голосам Piper он нужен.
// Голоса: архивы vits-piper-*.tar.bz2 из релиза tts-models проекта sherpa-onnx на GitHub
// (те же модели Piper, плюс tokens.txt и словари espeak-ng). Распаковывает tar.exe из Windows.
// Размеры и sha256 записаны здесь: скачанное должно совпасть байт в байт.
// В список попали только голоса, чьи лицензии разрешают коммерческое использование.

const { app, utilityProcess } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { tr } = require('./i18n');
const { extractTarGz } = require('./tools');
const LIBRITTS = require('./tts-libritts.json');

const ENGINE = {
  version: '1.13.8',
  url: 'https://registry.npmjs.org/sherpa-onnx/-/sherpa-onnx-1.13.8.tgz',
  size: 4320484,
  sha256: '15dc53065cc6bbc73ddbb1b216bccb5660233b7626460d7c62baf78e7f3c3f43',
};

const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/';

// lang: какой текст читает голос. gender: m или f. speakers: сколько голосов в одной модели.
// license: коротко, полностью в src/legal/licenses.txt.
const VOICES = [
  { id: 'denis', lang: 'ru', name: 'Денис', gender: 'm', file: 'ru_RU-denis-medium', size: 67190991, sha256: 'efa4c18e0b5e32b81d1b6df36b9d312831e5d545200e27848ef926a4cd930300', license: 'CC0, дообучен с голоса lessac' },
  { id: 'dmitri', lang: 'ru', name: 'Дмитрий', gender: 'm', file: 'ru_RU-dmitri-medium', size: 67188551, sha256: 'c86d0803737de13d441923ff3b3f309482fab8d7af3ec85949942809eb9a3660', license: 'CC0, дообучен с голоса lessac' },
  { id: 'libritts', lang: 'en', name: 'LibriTTS', speakers: 904, file: 'en_US-libritts-high', size: 131033598, sha256: 'd9d35056703fd38ed38e95c202a50f603fefdc8a92a7b6332c4f1a41616eac72', license: 'CC BY 4.0' },
  { id: 'cori', lang: 'en', name: 'Cori', gender: 'f', file: 'en_GB-cori-medium', size: 67257412, sha256: '49c9a5361bbdd95d7ca9687c4de11e5908481f65e7c7c368960df79949fdac2b', license: 'public domain' },
  { id: 'ljspeech', lang: 'en', name: 'Linda', gender: 'f', file: 'en_US-ljspeech-medium', size: 67169893, sha256: '3dfb4b759d8be032a4903a9538d128b0fda2a06ab1de6cbc2d93a97e2dd83dba', license: 'public domain' },
  { id: 'kristin', lang: 'en', name: 'Kristin', gender: 'f', file: 'en_US-kristin-medium', size: 67259230, sha256: 'c2206f572df2956c50b1ae3367eebce3853c663e890cba8048cd62b1e4dbe6c7', license: 'public domain' },
  { id: 'norman', lang: 'en', name: 'Norman', gender: 'm', file: 'en_US-norman-medium', size: 67203672, sha256: '1f32065d480abe9abc7c7f91442125d0b34c1cc065d1e600466cac408eabf3b8', license: 'public domain' },
  { id: 'john', lang: 'en', name: 'John', gender: 'm', file: 'en_US-john-medium', size: 67249181, sha256: 'd90362cfa48e429d3096f644785184446145b6e38216f2eaf4c0601b8aad5a36', license: 'public domain' },
];

const IDLE_MS = 3 * 60 * 1000;
const err = (code) => Object.assign(new Error(code), { code });

class Tts {
  constructor({ notify }) {
    this.notify = notify; // (канал, данные) -> интерфейс
    this.dir = path.join(app.getPath('userData'), 'tts');
    this.busy = new Map(); // id голоса -> AbortController
    this.worker = null;
    this.waiting = new Map(); // номер запроса -> { resolve, reject, timer }
    this.seq = 0;
    this.idle = null;
    this.keepEngine = () => false; // движок нужен ещё кому-то (распознавание имени помощника)
  }

  // WebAssembly работает на любой системе, нужен только tar для распаковки голоса.
  supported() {
    return true;
  }

  engineDir() {
    return path.join(this.dir, 'engine', ENGINE.version);
  }

  engineReady() {
    return fs.existsSync(path.join(this.engineDir(), 'sherpa-onnx-wasm-nodejs.wasm'));
  }

  voice(id) {
    const v = VOICES.find((x) => x.id === id);
    if (!v) throw err('not_found');
    return v;
  }

  voiceDir(v) {
    return path.join(this.dir, 'voices', v.id);
  }

  installed(v) {
    const d = this.voiceDir(v);
    return fs.existsSync(path.join(d, v.file + '.onnx')) && fs.existsSync(path.join(d, 'tokens.txt')) && fs.existsSync(path.join(d, 'espeak-ng-data'));
  }

  list() {
    return {
      supported: this.supported(),
      engine: this.engineReady(),
      engineSize: ENGINE.size,
      voices: VOICES.map((v) => ({
        id: v.id,
        lang: v.lang,
        name: tr(v.name),
        gender: v.gender || null,
        speakers: v.speakers || 1,
        groups: v.id === 'libritts' ? LIBRITTS : null,
        size: v.size,
        license: tr(v.license),
        installed: this.installed(v),
        busy: this.busy.has(v.id),
      })),
    };
  }

  // ---------- скачивание ----------

  async install(id) {
    const v = this.voice(id);
    if (!this.supported()) throw err('tts_unsupported');
    if (this.busy.has(id)) throw err('busy');
    const ctrl = new AbortController();
    this.busy.set(id, ctrl);
    const tmp = path.join(this.dir, `.${id}.download`);
    const stage = path.join(this.dir, 'voices', `.${id}.unpack`);
    try {
      fs.mkdirSync(path.join(this.dir, 'voices'), { recursive: true });
      if (!this.engineReady()) await this.installEngine(id, ctrl.signal);
      await this.download(BASE + 'vits-piper-' + v.file + '.tar.bz2', tmp, { id, size: v.size, sha256: v.sha256 }, ctrl.signal);
      this.notify('tts:progress', { id, phase: 'unpack' });
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      await untarBz2(tmp, stage);
      const inner = path.join(stage, 'vits-piper-' + v.file);
      const dest = this.voiceDir(v);
      if (!fs.existsSync(path.join(inner, v.file + '.onnx'))) throw err('bad_package');
      await this.stopWorker(); // вдруг он держит старую копию этого голоса
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(inner, dest);
      return this.list();
    } finally {
      this.busy.delete(id);
      fs.rmSync(tmp, { force: true });
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  // channel: куда слать прогресс (распознавание имени качает движок через этот же метод).
  async installEngine(id, signal, channel) {
    const tmp = path.join(this.dir, '.engine.download');
    const dest = this.engineDir();
    fs.mkdirSync(this.dir, { recursive: true }); // первым движок может качать распознавание имени
    try {
      await this.download(ENGINE.url, tmp, { id, size: ENGINE.size, sha256: ENGINE.sha256, phase: 'engine', channel }, signal);
      const stage = dest + '.unpack';
      fs.rmSync(stage, { recursive: true, force: true });
      await extractTarGz(tmp, stage, ['package']);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(path.join(stage, 'package'), dest);
      fs.rmSync(stage, { recursive: true, force: true });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  async download(url, file, t, signal) {
    let res;
    try {
      res = await fetch(url, { signal, redirect: 'follow' });
    } catch (e) {
      if (e.name === 'AbortError') throw err('cancelled');
      throw err('network');
    }
    if (!res.ok || !res.body) throw err('download_failed');
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(file);
    let got = 0;
    let lastSent = 0;
    try {
      for await (const chunk of res.body) {
        got += chunk.length;
        if (got > t.size + 1024) throw err('bad_package');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        const now = Date.now();
        if (now - lastSent > 150) {
          lastSent = now;
          this.notify(t.channel || 'tts:progress', { id: t.id, phase: t.phase || 'download', got, size: t.size });
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') throw err('cancelled');
      throw e;
    } finally {
      await new Promise((r) => out.end(r));
    }
    if (hash.digest('hex') !== t.sha256) throw err('bad_package');
  }

  cancel(id) {
    const c = this.busy.get(id);
    if (c) c.abort();
    return true;
  }

  async remove(id) {
    const v = this.voice(id);
    await this.stopWorker();
    fs.rmSync(this.voiceDir(v), { recursive: true, force: true });
    // Последний голос удалён: движок тоже не нужен.
    if (!VOICES.some((x) => this.installed(x)) && !this.keepEngine()) fs.rmSync(path.join(this.dir, 'engine'), { recursive: true, force: true });
    return this.list();
  }

  // ---------- синтез ----------

  startWorker() {
    if (this.worker) return this.worker;
    const w = utilityProcess.fork(path.join(__dirname, 'tts-worker.js'), [], { serviceName: 'TW Studio voice', stdio: 'ignore' });
    w.on('message', (m) => {
      const p = m && this.waiting.get(m.id);
      if (!p) return;
      this.waiting.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.wav);
      else p.reject(Object.assign(new Error(m.error || 'tts_failed'), { code: 'tts_failed' }));
    });
    w.once('exit', () => {
      if (this.worker === w) this.worker = null;
      for (const [, p] of this.waiting) {
        clearTimeout(p.timer);
        p.reject(err('tts_failed'));
      }
      this.waiting.clear();
    });
    this.worker = w;
    return w;
  }

  // Ждём, пока процесс правда закончится: в Windows папку голоса нельзя удалить,
  // пока процесс в ней работает.
  stopWorker() {
    clearTimeout(this.idle);
    const w = this.worker;
    this.worker = null;
    if (!w) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 3000);
      w.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      w.kill();
    });
  }

  async speak({ voice, sid, text, speed }) {
    const v = this.voice(voice);
    if (!this.installed(v) || !this.engineReady()) throw err('tts_not_installed');
    const s = String(text || '').slice(0, 2000).trim();
    if (!s) throw err('bad_request');
    const n = Math.max(0, Math.min((v.speakers || 1) - 1, sid | 0));
    const w = this.startWorker();
    clearTimeout(this.idle);
    const id = ++this.seq;
    const wav = await new Promise((resolve, reject) => {
      // Первая фраза ждёт загрузки модели в память: это пара секунд.
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(err('tts_failed'));
      }, 60000);
      this.waiting.set(id, { resolve, reject, timer });
      w.postMessage({ t: 'say', id, engine: this.engineDir(), voice: { dir: this.voiceDir(v), model: v.file + '.onnx' }, sid: n, speed: Math.max(0.5, Math.min(2, Number(speed) || 1)), text: s });
    });
    this.idle = setTimeout(() => this.stopWorker(), IDLE_MS);
    return wav;
  }
}

// tar.exe есть в Windows 10 (1803) и новее и умеет bzip2. Пути с ".." и абсолютные он не пишет.
function untarBz2(file, dest) {
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const bin = process.platform === 'win32' && fs.existsSync(sys) ? sys : 'tar';
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['-xjf', file, '-C', dest], { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => reject(err('tts_unpack')));
    p.on('exit', (code) => (code === 0 ? resolve() : reject(err('tts_unpack'))));
  });
}

module.exports = { Tts, VOICES, untarBz2 };
