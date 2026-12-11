// Картинки для голосового помощника (модель 4B): помощник пишет описание по-английски,
// картинку рисует отдельная модель на этом компьютере. Скачивается по желанию, около 6,5 ГБ.
//
//   Движок: stable-diffusion.cpp (MIT), сборка sd-cli для Windows с Vulkan и процессором.
//   Модель: Z-Image-Turbo (Apache 2.0), GGUF Q4_0 от leejet. Рисует за 8 шагов.
//   Текстовый кодировщик: Qwen3 4B Instruct 2507 (Apache 2.0), GGUF Q4_K_M от unsloth.
//   VAE: от FLUX.1 schnell (Apache 2.0).
//
// sd-cli запускается на каждую картинку и сразу закрывается: пока ничего не рисуется,
// память не занята. Пути к моделям относительные (cwd = папка картинок), описание
// передаётся файлом в UTF-8: так не мешают русские буквы в имени пользователя Windows.
// Готовые картинки лежат в папке студии, последние 40. Куда-то ещё их сохраняет только
// сам человек (кнопка "Сохранить как").

const { nativeImage } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { unzip } = require('./helper');

const ENGINE = {
  tag: 'master-1218-1f84309',
  url: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1218-1f84309/sd-master-1f84309-bin-win-vulkan-x64.zip',
  size: 32600937,
  sha256: 'fb69212ee17136baab83ad483f295c8fbd96efb9603f81142342c042794e9ba6',
};
const PARTS = [
  {
    key: 'vae',
    file: 'ae.safetensors',
    url: 'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors',
    size: 335304388,
    sha256: 'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38',
  },
  {
    key: 'llm',
    file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    size: 2497281120,
    sha256: '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597',
  },
  {
    key: 'diffusion',
    file: 'z_image_turbo-Q4_0.gguf',
    url: 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/main/z_image_turbo-Q4_0.gguf',
    size: 3683370944,
    sha256: '2bc57986874c84f7ec6d02d9d7070a53b0029954a0e38a6e1342eb91095572f5',
  },
];
const ID = 'images';
const KEEP = 40;
const SHAPES = {
  square: [1024, 1024],
  portrait: [768, 1024],
  landscape: [1024, 768],
  wide: [1280, 720],
};
const TIMEOUT = 20 * 60000;

const err = (code, extra) => Object.assign(new Error(code), { code }, extra || {});

class Images {
  constructor({ helper, settings, notify }) {
    this.helper = helper; // скачивание с проверкой sha256, supported()
    this.settings = settings;
    this.notify = notify;
    this.dir = path.join(helper.dir, 'images');
    this.ctrl = null;
    this.proc = null;
    this.job = null;
  }

  engineDir() {
    return path.join(this.dir, 'engine', ENGINE.tag);
  }

  exe() {
    return path.join(this.engineDir(), 'sd-cli.exe');
  }

  file(p) {
    return path.join(this.dir, 'models', p.file);
  }

  ready(p) {
    try {
      return fs.statSync(this.file(p)).size === p.size;
    } catch {
      return false;
    }
  }

  engineReady() {
    return fs.existsSync(this.exe());
  }

  installed() {
    return this.engineReady() && PARTS.every((p) => this.ready(p));
  }

  outDir() {
    return path.join(this.dir, 'out');
  }

  list() {
    const left = (this.engineReady() ? 0 : ENGINE.size) + PARTS.reduce((n, p) => n + (this.ready(p) ? 0 : p.size), 0);
    return {
      supported: this.helper.supported(),
      installed: this.installed(),
      busy: !!this.ctrl,
      drawing: !!this.proc,
      size: left,
      total: ENGINE.size + PARTS.reduce((n, p) => n + p.size, 0),
      ramGb: Math.round((os.totalmem() / 1073741824) * 10) / 10,
      license: 'Apache 2.0, MIT',
    };
  }

  // ---------- скачивание ----------

  async install() {
    if (!this.helper.supported()) throw err('helper_unsupported');
    if (this.ctrl) throw err('busy');
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    try {
      fs.mkdirSync(path.join(this.dir, 'models'), { recursive: true });
      if (!this.engineReady()) await this.installEngine(ctrl.signal);
      let got = 0;
      const total = PARTS.reduce((n, p) => n + (this.ready(p) ? 0 : p.size), 0);
      for (const p of PARTS) {
        if (this.ready(p)) continue;
        const part = this.file(p) + '.part';
        // Прогресс общий на три файла: человеку важно, сколько осталось всего.
        const base = got;
        await this.helper.download(p.url, part, { id: ID, size: p.size, sha256: p.sha256, resume: true, phase: 'download', base, all: total }, ctrl.signal);
        fs.renameSync(part, this.file(p));
        got += p.size;
      }
    } finally {
      this.ctrl = null;
    }
    return this.list();
  }

  async installEngine(signal) {
    const tmp = path.join(this.dir, '.engine.download');
    const stage = this.engineDir() + '.unpack';
    try {
      await this.helper.download(ENGINE.url, tmp, { id: ID, size: ENGINE.size, sha256: ENGINE.sha256, phase: 'engine' }, signal);
      this.notify('helper:progress', { id: ID, phase: 'unpack' });
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      await unzip(tmp, stage);
      const exe = findFile(stage, 'sd-cli.exe', 3);
      if (!exe) throw err('bad_package');
      fs.rmSync(this.engineDir(), { recursive: true, force: true });
      fs.mkdirSync(path.dirname(this.engineDir()), { recursive: true });
      fs.renameSync(path.dirname(exe), this.engineDir());
      for (const d of fs.readdirSync(path.join(this.dir, 'engine'))) {
        if (d !== ENGINE.tag) fs.rmSync(path.join(this.dir, 'engine', d), { recursive: true, force: true });
      }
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
    this.stopDraw();
    // Готовые картинки человек мог ещё не сохранить: их не трогаем.
    for (const d of ['engine', 'models', 'job']) fs.rmSync(path.join(this.dir, d), { recursive: true, force: true });
    return this.list();
  }

  // ---------- рисование ----------

  // Рисует одну картинку. Ответ: { id, width, height, seconds }.
  async draw({ prompt, shape }) {
    if (!this.installed()) throw err('images_not_installed');
    if (this.proc) throw err('images_busy');
    const text = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
    if (!text) throw err('images_no_prompt');
    const gpu = this.settings().imagesGpu !== false;
    let [w, h] = SHAPES[shape] || SHAPES.square;
    // На процессоре картинка поменьше: иначе ждать слишком долго.
    if (!gpu) [w, h] = [Math.round((w * 0.75) / 64) * 64, Math.round((h * 0.75) / 64) * 64];
    const jobDir = path.join(this.dir, 'job');
    fs.mkdirSync(jobDir, { recursive: true });
    fs.mkdirSync(this.outDir(), { recursive: true });
    fs.writeFileSync(path.join(jobDir, 'prompt.txt'), text, 'utf8');
    const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + crypto.randomBytes(3).toString('hex');
    const rel = (p) => path.relative(this.dir, p).split(path.sep).join('/');
    const args = [
      '--diffusion-model', rel(this.file(PARTS[2])),
      '--vae', rel(this.file(PARTS[0])),
      '--llm', rel(this.file(PARTS[1])),
      '--prompt-file', 'job/prompt.txt',
      '--cfg-scale', '1.0',
      '--steps', '8',
      '-H', String(h),
      '-W', String(w),
      '--seed', '-1',
      '-o', 'out/' + id + '.png',
      '-t', String(Math.max(2, Math.min(16, os.cpus().length - 2))),
    ];
    if (gpu) args.push('--offload-to-cpu', '--diffusion-fa');
    else args.push('--backend', 'cpu');
    const started = Date.now();
    this.notify('images:state', { state: 'loading' });
    let tail = '';
    await new Promise((resolve, reject) => {
      const p = spawn(this.exe(), args, { cwd: this.dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.proc = p;
      try {
        os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        /* не страшно */
      }
      const timer = setTimeout(() => p.kill(), TIMEOUT);
      let last = 0;
      const onData = (b) => {
        const s = b.toString('utf8');
        tail = (tail + s).slice(-4000);
        // Шаги рисования: "... 3/8 - 1.20s/it".
        const m = [...s.matchAll(/(\d+)\/(\d+)\s*-\s*[\d.]+\s*(?:s\/it|it\/s)/g)].pop();
        if (m && Date.now() - last > 300) {
          last = Date.now();
          this.notify('images:state', { state: 'steps', step: Number(m[1]), total: Number(m[2]) });
        }
        if (/decod|vae/i.test(s) && /decode/i.test(s)) this.notify('images:state', { state: 'decode' });
      };
      p.stdout.on('data', onData);
      p.stderr.on('data', onData);
      p.once('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      p.once('exit', (code) => {
        clearTimeout(timer);
        if (this.proc === p) this.proc = null;
        if (p.killedByUs) return reject(err('cancelled'));
        if (code === 3221225781 || code === -1073741515) return reject(err('helper_vcredist'));
        if (code !== 0) {
          if (/out of memory|failed to allocate|ErrorOutOfDeviceMemory|bad_alloc/i.test(tail)) return reject(err('images_no_memory', { detail: tail.slice(-300) }));
          return reject(err('images_failed', { detail: tail.slice(-600) }));
        }
        resolve();
      });
    }).finally(() => {
      this.proc = null;
      this.notify('images:state', { state: 'idle' });
    });
    const out = path.join(this.outDir(), id + '.png');
    if (!fs.existsSync(out)) throw err('images_failed', { detail: tail.slice(-600) });
    const info = { id, width: w, height: h, seconds: Math.round((Date.now() - started) / 1000), prompt: text, at: Date.now() };
    // Описание рядом с картинкой: для раздела "Картинки".
    try {
      fs.writeFileSync(path.join(this.outDir(), id + '.json'), JSON.stringify(info));
    } catch {
      /* без описания */
    }
    this.prune();
    return info;
  }

  stopDraw() {
    if (this.proc) {
      this.proc.killedByUs = true;
      this.proc.kill();
    }
    return true;
  }

  // Путь готовой картинки по её id. Только из своей папки.
  pathOf(id) {
    if (!/^[0-9]{14}-[0-9a-f]{6}$/.test(String(id || ''))) throw err('images_missing');
    const f = path.join(this.outDir(), id + '.png');
    if (!fs.existsSync(f)) throw err('images_missing');
    return f;
  }

  dataUrl(id) {
    return 'data:image/png;base64,' + fs.readFileSync(this.pathOf(id)).toString('base64');
  }

  prune() {
    try {
      const files = fs.readdirSync(this.outDir()).filter((f) => /\.png$/.test(f)).sort();
      for (const f of files.slice(0, Math.max(0, files.length - KEEP))) {
        fs.rmSync(path.join(this.outDir(), f), { force: true });
        fs.rmSync(path.join(this.outDir(), f.replace(/\.png$/, '.json')), { force: true });
      }
    } catch {
      /* не страшно */
    }
  }

  // Все нарисованные, новые сверху: описание и маленькая копия для сетки.
  gallery() {
    let files = [];
    try {
      files = fs.readdirSync(this.outDir()).filter((f) => /^[0-9]{14}-[0-9a-f]{6}\.png$/.test(f)).sort().reverse().slice(0, KEEP);
    } catch {
      return [];
    }
    return files.map((f) => {
      const id = f.slice(0, -4);
      const full = path.join(this.outDir(), f);
      let info = {};
      try {
        info = JSON.parse(fs.readFileSync(path.join(this.outDir(), id + '.json'), 'utf8'));
      } catch {
        /* картинка без описания */
      }
      let thumb = '';
      let width = info.width || 0;
      let height = info.height || 0;
      try {
        const img = nativeImage.createFromPath(full);
        if (!img.isEmpty()) {
          const sz = img.getSize();
          width = sz.width;
          height = sz.height;
          thumb = 'data:image/jpeg;base64,' + img.resize({ width: 320, quality: 'good' }).toJPEG(82).toString('base64');
        }
      } catch {
        /* без миниатюры */
      }
      let at = info.at || 0;
      if (!at) {
        try {
          at = fs.statSync(full).mtimeMs;
        } catch {
          /* нет */
        }
      }
      return { id, prompt: String(info.prompt || ''), width, height, seconds: info.seconds || 0, at, thumb };
    });
  }

  // Удалить картинку из папки студии (только свою, по id).
  deleteImage(id) {
    const f = this.pathOf(id);
    fs.rmSync(f, { force: true });
    fs.rmSync(f.replace(/\.png$/, '.json'), { force: true });
    return true;
  }
}

function findFile(dir, name, depth) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === name) return p;
    if (e.isDirectory() && depth > 0) {
      const f = findFile(p, name, depth - 1);
      if (f) return f;
    }
  }
  return '';
}

module.exports = { Images, ENGINE, PARTS, SHAPES };
