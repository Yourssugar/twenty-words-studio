// Помощник отзывается на имя: микрофон слушается постоянно, но разбирается всё здесь, на компьютере.
//
// Нужно два файла, оба скачиваются по кнопке в Профиле (около 25 МБ):
//   - детектор речи Silero VAD (silero_vad.onnx, 0,6 МБ, MIT): отличает речь от тишины и шума;
//   - маленькая модель распознавания русской речи Vosk (потоковый zipformer, int8, 23 МБ,
//     Apache 2.0, Alpha Cephei), из релиза asr-models проекта sherpa-onnx на GitHub.
// Движок тот же, что у озвучки (sherpa-onnx в сборке WebAssembly, его ставит tts.js). Работает
// в отдельном процессе listen-worker.js с низким приоритетом, чтобы не мешать играм. Интерфейс
// присылает звук кусками по четверти секунды, обратно получает распознанные фразы и сам ищет в
// них имя. Пока имя не прозвучало, звук никуда с компьютера не уходит.

const { app, utilityProcess } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { untarBz2 } = require('./tts');

const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/';
const ASR = {
  name: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
  size: 24110855,
  sha256: '6ba68a01ff3c5445aaf2d61e9b97b026f1149dcc9049d11af3f44f55176341d8',
  encoder: 'encoder.int8.onnx',
  decoder: 'decoder.onnx',
  joiner: 'joiner.int8.onnx',
};
const VAD = { file: 'silero_vad.onnx', size: 643854, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6' };
const ID = 'listen';
const MAX_CHUNK = 16000; // секунда звука за раз, больше интерфейс не шлёт
const err = (code) => Object.assign(new Error(code), { code });

class Listen {
  constructor({ notify, tts }) {
    this.notify = notify;
    this.tts = tts; // движок и скачивание общие с озвучкой
    this.dir = path.join(app.getPath('userData'), 'listen');
    this.ctrl = null; // идёт скачивание
    this.worker = null;
    this.ready = false;
    tts.keepEngine = () => this.installed();
  }

  modelDir() {
    return path.join(this.dir, 'model');
  }

  installed() {
    const d = this.modelDir();
    return [ASR.encoder, ASR.decoder, ASR.joiner, 'tokens.txt'].every((f) => fs.existsSync(path.join(d, f))) && fs.existsSync(path.join(this.dir, VAD.file));
  }

  list() {
    const engine = this.tts.engineReady();
    return {
      installed: this.installed() && engine,
      busy: !!this.ctrl,
      size: ASR.size + VAD.size,
      engineSize: engine ? 0 : this.tts.list().engineSize,
      running: !!this.worker,
    };
  }

  // ---------- скачивание ----------

  async install() {
    if (this.ctrl) throw err('busy');
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    const tmp = path.join(this.dir, '.model.download');
    const vadTmp = path.join(this.dir, '.vad.download');
    const stage = path.join(this.dir, '.unpack');
    const t = (o) => ({ id: ID, channel: 'listen:progress', ...o });
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      if (!this.tts.engineReady()) await this.tts.installEngine(ID, ctrl.signal, 'listen:progress');
      await this.tts.download(BASE + VAD.file, vadTmp, t({ size: VAD.size, sha256: VAD.sha256 }), ctrl.signal);
      await this.tts.download(BASE + ASR.name + '.tar.bz2', tmp, t({ size: ASR.size, sha256: ASR.sha256 }), ctrl.signal);
      this.notify('listen:progress', { id: ID, phase: 'unpack' });
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      await untarBz2(tmp, stage);
      const inner = path.join(stage, ASR.name);
      if (!fs.existsSync(path.join(inner, ASR.encoder)) || !fs.existsSync(path.join(inner, 'tokens.txt'))) throw err('bad_package');
      fs.rmSync(path.join(inner, 'test_wavs'), { recursive: true, force: true }); // примеры записей не нужны
      await this.stop();
      fs.rmSync(this.modelDir(), { recursive: true, force: true });
      fs.renameSync(inner, this.modelDir());
      fs.rmSync(path.join(this.dir, VAD.file), { force: true });
      fs.renameSync(vadTmp, path.join(this.dir, VAD.file));
    } finally {
      this.ctrl = null;
      fs.rmSync(tmp, { force: true });
      fs.rmSync(vadTmp, { force: true });
      fs.rmSync(stage, { recursive: true, force: true });
    }
    return this.list();
  }

  cancel() {
    if (this.ctrl) this.ctrl.abort();
    return true;
  }

  async remove() {
    await this.stop();
    fs.rmSync(this.dir, { recursive: true, force: true });
    // Голосов озвучки нет: движок тоже не нужен.
    if (!this.tts.list().voices.some((v) => v.installed)) fs.rmSync(path.dirname(this.tts.engineDir()), { recursive: true, force: true });
    return this.list();
  }

  // ---------- процесс ----------

  start() {
    if (this.worker) return this.list();
    if (!this.installed() || !this.tts.engineReady()) throw err('listen_not_installed');
    const w = utilityProcess.fork(path.join(__dirname, 'listen-worker.js'), [], { serviceName: 'TW Studio listen', stdio: 'ignore' });
    this.worker = w;
    this.ready = false;
    w.once('spawn', () => {
      try {
        os.setPriority(w.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); // игры важнее
      } catch {
        /* приоритет не поменять: работает и так */
      }
    });
    w.on('message', (m) => {
      if (this.worker !== w || !m) return;
      if (m.t === 'ready') {
        this.ready = true;
        this.notify('listen:state', { state: 'ready' });
      } else if (m.t === 'text') {
        this.notify('listen:text', { text: String(m.text || '').slice(0, 500), sec: Number(m.sec) || 0 });
      } else if (m.t === 'error') {
        this.notify('listen:state', { state: 'error', error: String(m.error || '').slice(0, 200) });
      }
    });
    w.once('exit', () => {
      if (this.worker !== w) return;
      this.worker = null;
      this.ready = false;
      this.notify('listen:state', { state: 'stopped' });
    });
    const d = this.modelDir();
    w.postMessage({ t: 'load', engine: this.tts.engineDir(), asr: { dir: d, encoder: ASR.encoder, decoder: ASR.decoder, joiner: ASR.joiner }, vad: path.join(this.dir, VAD.file) });
    return this.list();
  }

  // Звук от интерфейса: Float32Array, 16 кГц, моно. Пока модель грузится, звук просто теряется.
  audio(samples) {
    if (!this.worker || !this.ready) return;
    if (!(samples instanceof Float32Array) || !samples.length || samples.length > MAX_CHUNK) return;
    this.worker.postMessage({ t: 'audio', samples });
  }

  // Забыть начатую фразу: например, помощник сам заговорил или включилась запись голосового.
  reset() {
    if (this.worker && this.ready) this.worker.postMessage({ t: 'reset' });
    return true;
  }

  stop() {
    const w = this.worker;
    this.worker = null;
    this.ready = false;
    if (!w) return Promise.resolve(this.list());
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(this.list()), 3000);
      w.once('exit', () => {
        clearTimeout(t);
        resolve(this.list());
      });
      w.kill();
    });
  }
}

module.exports = { Listen };
