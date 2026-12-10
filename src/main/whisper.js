// Распознавание речи помощником на этом компьютере: whisper.cpp (лицензия MIT) и модель
// whisper small q5_1 (OpenAI, лицензия MIT, 181 МБ). Точнее маленькой модели имени,
// но тяжелее: на ноутбуке 2-4 секунды на фразу. Скачивается по желанию в Профиле.
//
// whisper-cli запускается на каждую фразу и сразу закрывается: модель читается с диска
// за доли секунды, а память между просьбами свободна для игр.
//
// Аргументы командной строки whisper-cli читает в кодировке Windows, поэтому все пути
// передаются относительными (в папке только латиница), а подсказка с русскими словами
// идёт через файл ответов "@файл" в UTF-8.

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { unzip } = require('./helper');

const ENGINE = {
  tag: 'v1.9.2',
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip',
  size: 8194445,
  sha256: '49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a',
};
const MODEL = {
  file: 'ggml-small-q5_1.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
  size: 190085487,
  sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
};
// Из сборки нужны только программа распознавания и её библиотеки.
const KEEP = /^(whisper-cli\.exe|whisper\.dll|ggml(-base|-cpu-[a-z0-9]+)?\.dll)$/i;
const ID = 'whisper';
const MAX_SAMPLES = 30 * 16000;

const err = (code) => Object.assign(new Error(code), { code });

class Whisper {
  constructor({ helper }) {
    this.helper = helper; // скачивание с проверкой sha256 и полоской в Профиле
    this.dir = path.join(helper.dir, 'whisper');
    this.ctrl = null;
    this.proc = null;
    this.queue = Promise.resolve();
  }

  engineDir() {
    return path.join(this.dir, 'engine', ENGINE.tag);
  }

  exe() {
    return path.join(this.engineDir(), 'whisper-cli.exe');
  }

  modelFile() {
    return path.join(this.dir, MODEL.file);
  }

  engineReady() {
    return fs.existsSync(this.exe());
  }

  modelReady() {
    try {
      return fs.statSync(this.modelFile()).size === MODEL.size;
    } catch {
      return false;
    }
  }

  installed() {
    return this.engineReady() && this.modelReady();
  }

  list() {
    return {
      supported: this.helper.supported(),
      installed: this.installed(),
      busy: !!this.ctrl,
      size: (this.engineReady() ? 0 : ENGINE.size) + (this.modelReady() ? 0 : MODEL.size),
      running: !!this.proc,
    };
  }

  async install() {
    if (!this.helper.supported()) throw err('helper_unsupported');
    if (this.ctrl) throw err('busy');
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      if (!this.engineReady()) await this.installEngine(ctrl.signal);
      if (!this.modelReady()) {
        const part = this.modelFile() + '.part';
        await this.helper.download(MODEL.url, part, { id: ID, size: MODEL.size, sha256: MODEL.sha256, resume: true }, ctrl.signal);
        fs.renameSync(part, this.modelFile());
      }
    } finally {
      this.ctrl = null;
    }
    return this.list();
  }

  async installEngine(signal) {
    const tmp = path.join(this.dir, '.engine.download');
    const stage = path.join(this.dir, '.unpack');
    try {
      await this.helper.download(ENGINE.url, tmp, { id: ID, size: ENGINE.size, sha256: ENGINE.sha256, phase: 'engine' }, signal);
      this.helper.notify('helper:progress', { id: ID, phase: 'unpack' });
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      await unzip(tmp, stage);
      const from = path.join(stage, 'Release');
      if (!fs.existsSync(path.join(from, 'whisper-cli.exe'))) throw err('bad_package');
      fs.rmSync(path.join(this.dir, 'engine'), { recursive: true, force: true });
      fs.mkdirSync(this.engineDir(), { recursive: true });
      for (const f of fs.readdirSync(from)) if (KEEP.test(f)) fs.copyFileSync(path.join(from, f), path.join(this.engineDir(), f));
    } finally {
      fs.rmSync(tmp, { force: true });
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  cancel() {
    if (this.ctrl) this.ctrl.abort();
    return true;
  }

  async remove() {
    if (this.ctrl) throw err('busy');
    if (this.proc) this.proc.kill();
    await this.queue.catch(() => {});
    fs.rmSync(this.dir, { recursive: true, force: true });
    return this.list();
  }

  // Запись 16 кГц моно, до 30 секунд. lang: ru или en. prompt: имена чатов и людей,
  // чтобы whisper писал их правильно.
  recognize(samples, lang, prompt) {
    if (!(samples instanceof Float32Array) || !samples.length || samples.length > MAX_SAMPLES) return Promise.reject(err('bad_audio'));
    if (!this.installed()) return Promise.reject(err('whisper_not_installed'));
    // По одной фразе за раз: две копии модели сразу ни к чему.
    const run = this.queue.then(() => this.run(samples, lang === 'en' ? 'en' : 'ru', String(prompt || '')));
    this.queue = run.catch(() => {});
    return run;
  }

  run(samples, lang, prompt) {
    const tmp = path.join(this.dir, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const base = 'r' + crypto.randomBytes(6).toString('hex');
    const rel = (f) => 'tmp/' + base + f;
    fs.writeFileSync(path.join(this.dir, rel('.wav')), wav(samples));
    const threads = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2)));
    // Имя программы whisper-cli добавляет сам, в файле только аргументы.
    const args = ['-m', MODEL.file, '-f', rel('.wav'), '-l', lang, '-t', String(threads), '-bs', '3', '-nt', '-np', '-otxt', '-of', rel('')];
    const p = prompt.replace(/[\r\n]+/g, ' ').trim().slice(0, 300);
    if (p) args.push('--prompt', p);
    fs.writeFileSync(path.join(this.dir, rel('.args')), args.join('\n') + '\n', 'utf8');
    const clean = () => {
      for (const f of ['.wav', '.args', '.txt']) fs.rmSync(path.join(this.dir, rel(f)), { force: true });
    };
    return new Promise((resolve, reject) => {
      let proc;
      try {
        proc = spawn(this.exe(), ['@' + rel('.args')], { cwd: this.dir, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch {
        clean();
        reject(err('whisper_failed'));
        return;
      }
      this.proc = proc;
      let errText = '';
      proc.stderr.on('data', (d) => {
        if (errText.length < 4000) errText += d.toString();
      });
      proc.once('spawn', () => {
        try {
          os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          /* не вышло: работает и так */
        }
      });
      const timer = setTimeout(() => proc.kill(), 60000);
      proc.once('error', () => {
        clearTimeout(timer);
        this.proc = null;
        clean();
        reject(err('whisper_failed'));
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        this.proc = null;
        let text = null;
        try {
          text = fs.readFileSync(path.join(this.dir, rel('.txt')), 'utf8');
        } catch {
          /* файла нет: ошибка */
        }
        clean();
        // 0xC0000135: нет библиотеки, обычно Microsoft Visual C++ Redistributable.
        if (code === 3221225781 || code === -1073741515) return reject(err('helper_vcredist'));
        if (code !== 0 || text === null) return reject(err('whisper_failed'));
        resolve(cleanText(text));
      });
    });
  }

  stop() {
    if (this.proc) this.proc.kill();
  }
}

// Убрать служебные пометки whisper: [музыка], (смех), повторы пробелов.
function cleanText(t) {
  return String(t || '')
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2000);
}

// 16 бит PCM WAV, 16 кГц моно.
function wav(samples) {
  const n = samples.length;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return b;
}

module.exports = { Whisper, MODEL, ENGINE, cleanText, wav };
