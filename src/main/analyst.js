// Аналитик: большая модель на этом компьютере, которая читает документы доверенной
// папки, ищет в них по смыслу, сравнивает и отвечает развёрнуто. Скачивается по желанию
// (около 38 ГБ) и рассчитан на сильный ПК: 32 ГБ памяти, видеокарта от 8 ГБ.
//
//   Модель: Qwen4 35B-A3B (Apache 2.0), GGUF Q4_K_M от bartowski. Из 35B на каждое слово
//   работает около 3B, поэтому отвечает быстро и на процессоре. Таблица n-грамм (около
//   20 ГБ) остаётся на диске и читается по кусочку (--lazy-mode).
//   Поиск по смыслу: Qwen3 Embedding 0.6B (Apache 2.0).
//   PDF: pdf.js от Mozilla (Apache 2.0).
// Движок тот же llama-server, что у помощника. Сколько слоёв уйдёт на видеокарту,
// llama.cpp решает сам по свободной видеопамяти (--fit).
//
// Файлы Аналитик только читает. Единственное, что он может записать: новый отчёт в папку
// "Отчёты Аналитика" внутри доверенной папки, и только после подтверждения человеком
// (подтверждение спрашивает интерфейс). Существующие файлы не перезаписываются никогда.

const { utilityProcess } = require('electron');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { unzip } = require('./helper');
const { supported: docSupported } = require('./docs-text');

const MODEL = {
  file: 'Qwen4-35B-A3B-Q4_K_M.gguf',
  url: 'https://huggingface.co/bartowski/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M.gguf',
  size: 37308182816,
  sha256: 'e460b427a02773d2efb8f7c267460763333991ef46fb7e6db632894f7a2da3e7',
  license: 'Apache 2.0',
};
const EMBED = {
  file: 'Qwen3-Embedding-0.6B-Q8_0.gguf',
  url: 'https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/main/Qwen3-Embedding-0.6B-Q8_0.gguf',
  size: 639150592,
  sha256: '06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439',
};
const PDFJS = {
  tag: 'v6.5.438',
  url: 'https://github.com/mozilla/pdf.js/releases/download/v6.5.438/pdfjs-6.5.438-legacy-dist.zip',
  size: 6911254,
  sha256: '55138aa33b5f1f6f68809895338b947f395f344eb6381d424b2420d6daa6a844',
};
// Что нужно компьютеру. Меньше памяти: модель не поместится и Windows начнёт сбрасывать её на диск.
// Рекомендуемое: 32 ГБ и видеокарта от 8 ГБ. Минимум: 24 ГБ без видеокарты, медленно.
// Windows показывает 32 ГБ как 31.8, поэтому сравниваем с запасом.
const NEED = { ramGb: 32, minRamGb: 24, vramGb: 8, diskGb: 40, slack: 1.5 };
const CTX = 32768;
const REPORTS = 'Отчёты Аналитика';
const ID = 'analyst';

const err = (code, extra) => Object.assign(new Error(code), { code }, extra || {});

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// Свободное место на диске, где лежит папка (ГБ). Не вышло узнать: null.
function freeDiskGb(dir) {
  try {
    const st = fs.statfsSync(dir);
    return (st.bavail * st.bsize) / 1073741824;
  } catch {
    return null;
  }
}

// Один llama-server: запуск по требованию, выгрузка после простоя.
class Server {
  constructor({ helper, name, args, idleSec, onState }) {
    this.helper = helper;
    this.name = name;
    this.args = args; // () => аргументы
    this.idleSec = idleSec;
    this.onState = onState || (() => {});
    this.proc = null;
    this.port = 0;
    this.key = '';
    this.starting = null;
    this.idle = null;
    this.busy = 0;
    this.stderr = [];
  }

  url() {
    return `http://127.0.0.1:${this.port}`;
  }

  async ensure() {
    this.touch();
    if (this.starting) await this.starting;
    if (this.proc) return;
    this.starting = this.start().finally(() => {
      this.starting = null;
    });
    await this.starting;
  }

  async start() {
    this.port = await freePort();
    this.key = crypto.randomBytes(18).toString('hex');
    const args = ['--host', '127.0.0.1', '--port', String(this.port), '--api-key', this.key, '--no-webui', ...this.args()];
    this.stderr = [];
    this.onState('loading');
    const p = spawn(this.helper.engineExe(), args, { cwd: this.helper.engineDir(), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    this.proc = p;
    let exitCode = null;
    p.stderr.on('data', (d) => {
      this.stderr.push(String(d));
      if (this.stderr.length > 60) this.stderr.splice(0, this.stderr.length - 60);
    });
    p.once('exit', (code) => {
      exitCode = code;
      if (this.proc === p) {
        this.proc = null;
        this.onState('stopped');
      }
    });
    p.once('error', () => {
      if (this.proc === p) this.proc = null;
    });
    try {
      if (p.pid) os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* приоритет не поменялся: не страшно */
    }
    // Большая модель с диска грузится долго: до пяти минут.
    const until = Date.now() + 300000;
    while (Date.now() < until) {
      if (this.proc !== p) {
        if (exitCode === 3221225781 || exitCode === -1073741515) throw err('helper_vcredist');
        const tail = this.stderr.join('').slice(-800);
        if (/out of memory|failed to allocate|unable to allocate|ErrorOutOfDeviceMemory/i.test(tail)) throw err('analyst_no_memory', { detail: tail.slice(-300) });
        throw err('helper_start_failed', { detail: tail.slice(-600) });
      }
      try {
        const r = await fetch(this.url() + '/health', { signal: AbortSignal.timeout(2000) });
        if (r.ok) {
          this.onState('ready');
          this.touch();
          return;
        }
      } catch {
        /* ещё грузится */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    await this.stop();
    throw err('helper_start_failed');
  }

  touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.busy) return this.touch();
      this.stop();
    }, this.idleSec * 1000);
  }

  stop() {
    clearTimeout(this.idle);
    const p = this.proc;
    this.proc = null;
    if (!p) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 4000);
      p.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      p.kill();
      this.onState('stopped');
    });
  }
}

class Analyst {
  constructor({ helper, files, settings, notify }) {
    this.helper = helper; // движок, скачивание с проверкой sha256
    this.files = files; // доверенная папка (HelperFiles): обход и проверка путей
    this.settings = settings;
    this.notify = notify;
    this.dir = path.join(helper.dir, 'analyst');
    this.ctrl = null;
    this.requests = new Set();
    this.worker = null;
    this.waits = new Map();
    this.seq = 0;
    this.indexRoot = '';
    this.building = null;
    this.indexState = null;
    const threads = Math.max(2, Math.min(12, os.cpus().length - 2));
    this.chat = new Server({
      helper,
      name: 'chat',
      idleSec: 300,
      onState: (s) => this.notify('analyst:state', { state: s }),
      args: () => {
        const a = ['-m', this.file(MODEL), '-c', String(CTX), '-np', '1', '-t', String(threads), '--cache-ram', '0', '--jinja', '--lazy-mode', 'on', '--fit', 'on'];
        // Видеокарту можно запретить: тогда всё в обычной памяти, медленнее.
        if (this.settings().analystGpu === false) a.push('-dev', 'none', '-ngl', '0');
        return a;
      },
    });
    this.embed = new Server({
      helper,
      name: 'embed',
      idleSec: 120,
      args: () => {
        const a = ['-m', this.file(EMBED), '--embedding', '--pooling', 'last', '-c', '8192', '-b', '8192', '-ub', '8192', '-np', '1', '-t', String(threads), '--fit', 'off'];
        // Маленькая модель целиком на видеокарте (около 0,7 ГБ): так индекс строится в разы быстрее.
        if (this.settings().analystGpu === false) a.push('-dev', 'none', '-ngl', '0');
        else a.push('-ngl', '99');
        return a;
      },
    });
  }

  file(x) {
    return path.join(this.dir, x.file);
  }

  ready(x) {
    try {
      return fs.statSync(this.file(x)).size === x.size;
    } catch {
      return false;
    }
  }

  pdfDir() {
    return path.join(this.dir, 'pdfjs', PDFJS.tag);
  }

  pdfReady() {
    return fs.existsSync(path.join(this.pdfDir(), 'build', 'pdf.mjs'));
  }

  installed() {
    return this.helper.engineReady() && this.ready(MODEL) && this.ready(EMBED) && this.pdfReady();
  }

  // Хватает ли компьютера. Видеопамять знает llama.cpp (--list-devices), её проверяет помощник.
  async check() {
    const ramGb = os.totalmem() / 1073741824;
    let devices = (this.helper.devices || []).map((d) => ({ name: d.name, gb: d.total / 1024 }));
    if (!devices.length) devices = await gpuFromRegistry();
    devices.sort((a, b) => b.gb - a.gb);
    const vramGb = devices.length ? devices[0].gb : 0;
    fs.mkdirSync(this.dir, { recursive: true });
    const disk = freeDiskGb(this.dir);
    const left = (this.ready(MODEL) ? 0 : MODEL.size) + (this.ready(EMBED) ? 0 : EMBED.size);
    return {
      ramGb: Math.round(ramGb * 10) / 10,
      vramGb: devices.length ? Math.round(vramGb * 10) / 10 : null,
      gpuName: devices.length ? devices[0].name : '',
      cpus: os.cpus().length,
      diskGb: disk === null ? null : Math.round(disk),
      needDiskGb: Math.ceil(left / 1073741824) + 2,
      need: NEED,
      ramOk: ramGb >= NEED.ramGb - NEED.slack,
      ramMin: ramGb >= NEED.minRamGb - NEED.slack,
      vramOk: devices.length ? vramGb >= NEED.vramGb - 0.5 : null,
      diskOk: disk === null ? null : disk >= left / 1073741824 + 2,
    };
  }

  list() {
    return {
      supported: this.helper.supported(),
      installed: this.installed(),
      busy: !!this.ctrl,
      size: (this.helper.engineReady() ? 0 : 37 * 1048576) + (this.ready(MODEL) ? 0 : MODEL.size) + (this.ready(EMBED) ? 0 : EMBED.size) + (this.pdfReady() ? 0 : PDFJS.size),
      total: MODEL.size + EMBED.size + PDFJS.size,
      license: MODEL.license,
      running: !!this.chat.proc,
      ctx: CTX,
      reports: REPORTS,
      index: this.indexState,
    };
  }

  // ---------- скачивание ----------

  async install() {
    if (!this.helper.supported()) throw err('helper_unsupported');
    if (this.ctrl) throw err('busy');
    if (os.totalmem() / 1073741824 < NEED.minRamGb - NEED.slack) throw err('analyst_low_ram');
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      if (!this.helper.engineReady()) await this.helper.installEngine(ID, ctrl.signal);
      if (this.helper.devices === null) await this.helper.scanDevices().catch(() => {});
      if (!this.pdfReady()) await this.installPdf(ctrl.signal);
      for (const x of [EMBED, MODEL]) {
        if (this.ready(x)) continue;
        const part = this.file(x) + '.part';
        await this.helper.download(x.url, part, { id: ID, size: x.size, sha256: x.sha256, resume: true, phase: x === MODEL ? 'download' : 'embed' }, ctrl.signal);
        fs.renameSync(part, this.file(x));
      }
    } finally {
      this.ctrl = null;
    }
    return this.list();
  }

  async installPdf(signal) {
    const tmp = path.join(this.dir, '.pdfjs.download');
    const stage = path.join(this.dir, '.pdfjs.unpack');
    try {
      await this.helper.download(PDFJS.url, tmp, { id: ID, size: PDFJS.size, sha256: PDFJS.sha256, phase: 'engine' }, signal);
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      await unzip(tmp, stage);
      if (!fs.existsSync(path.join(stage, 'build', 'pdf.mjs'))) throw err('bad_package');
      fs.rmSync(path.join(this.dir, 'pdfjs'), { recursive: true, force: true });
      fs.mkdirSync(this.pdfDir(), { recursive: true });
      // Нужны только сам pdf.js, шрифты и таблицы кодировок. Просмотрщик не нужен.
      for (const part of [['build', 'pdf.mjs'], ['build', 'pdf.worker.mjs'], ['LICENSE']]) {
        fs.mkdirSync(path.join(this.pdfDir(), ...part.slice(0, -1)), { recursive: true });
        fs.copyFileSync(path.join(stage, ...part), path.join(this.pdfDir(), ...part));
      }
      for (const d of [['web', 'cmaps'], ['web', 'standard_fonts']]) {
        if (fs.existsSync(path.join(stage, ...d))) fs.cpSync(path.join(stage, ...d), path.join(this.pdfDir(), ...d), { recursive: true });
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
    await this.stop();
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.indexState = null;
    return this.list();
  }

  // ---------- процесс индекса ----------

  call(msg) {
    if (!this.worker) {
      const w = utilityProcess.fork(path.join(__dirname, 'analyst-worker.js'), [], { serviceName: 'TW Studio analyst', stdio: 'ignore' });
      this.worker = w;
      w.once('spawn', () => {
        try {
          os.setPriority(w.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          /* не страшно */
        }
      });
      w.on('message', (m) => {
        if (!m) return;
        if (m.t === 'progress') {
          this.indexState = { ...(this.indexState || {}), building: true, done: m.done, total: m.total, rel: m.rel };
          this.notify('analyst:index', this.indexState);
          return;
        }
        const p = this.waits.get(m.id);
        if (!p) return;
        this.waits.delete(m.id);
        if (m.t === 'done') p.resolve(m.data);
        else p.reject(err(m.error || 'analyst_failed'));
      });
      w.once('exit', () => {
        if (this.worker === w) {
          this.worker = null;
          this.indexRoot = '';
        }
        for (const [, p] of this.waits) p.reject(err('analyst_failed'));
        this.waits.clear();
      });
    }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waits.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id });
    });
  }

  // Индекс своей доверенной папки: у каждой папки свой файл.
  async openIndex() {
    const root = this.files.root();
    if (this.indexRoot === root && this.worker) return root;
    const hash = crypto.createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 16);
    const st = await this.call({ t: 'open', file: path.join(this.dir, 'index', hash + '.json'), pdfDir: this.pdfDir() });
    this.indexRoot = root;
    this.indexState = { ...st, building: false };
    return root;
  }

  async embedCfg() {
    await this.embed.ensure();
    return { url: this.embed.url(), key: this.embed.key };
  }

  docs() {
    return this.files.walk().filter((e) => !e.dir && docSupported(e.full) && !e.rel.startsWith(REPORTS + '/'));
  }

  // Обновить индекс: новые и изменённые документы, удалённые убрать. Можно звать часто.
  async index() {
    if (!this.installed()) throw err('analyst_not_installed');
    if (this.building) return this.building;
    this.building = (async () => {
      await this.openIndex();
      this.files.forget();
      const files = this.docs().map((e) => ({ rel: e.rel, full: e.full, size: e.size, mtime: e.mtime }));
      this.indexState = { ...(this.indexState || {}), building: true, done: 0, total: 0 };
      this.notify('analyst:index', this.indexState);
      this.embed.busy++;
      try {
        const r = await this.call({ t: 'build', files, embed: await this.embedCfg() });
        const st = await this.call({ t: 'stats' });
        this.indexState = { ...st, building: false, at: Date.now(), last: r };
      } finally {
        this.embed.busy--;
        this.embed.touch();
      }
      this.notify('analyst:index', this.indexState);
      return this.indexState;
    })().catch((e) => {
      this.indexState = { ...(this.indexState || {}), building: false, error: e.code || 'analyst_failed' };
      this.notify('analyst:index', this.indexState);
      throw e;
    }).finally(() => {
      this.building = null;
    });
    return this.building;
  }

  stopIndex() {
    if (this.worker) this.worker.postMessage({ t: 'cancel' });
    return true;
  }

  async state() {
    if (!this.installed()) return null;
    try {
      await this.openIndex();
    } catch (e) {
      return { error: e.code || 'analyst_failed' };
    }
    return this.indexState;
  }

  async search(query, k) {
    if (!this.installed()) throw err('analyst_not_installed');
    await this.openIndex();
    this.embed.busy++;
    try {
      return await this.call({ t: 'search', query: String(query || '').slice(0, 500), k, embed: await this.embedCfg() });
    } finally {
      this.embed.busy--;
      this.embed.touch();
    }
  }

  // Текст документа частями по 12 000 знаков: part с 1.
  async read(name, part) {
    if (!this.installed()) throw err('analyst_not_installed');
    await this.openIndex();
    const full = this.files.resolve(name, 'file');
    if (!docSupported(full)) throw err('helper_not_text', { detail: this.files.rel(full) });
    const text = await this.call({ t: 'read', full });
    const size = 12000;
    const parts = Math.max(1, Math.ceil(text.length / size));
    const p = Math.max(1, Math.min(parts, Number(part) || 1));
    return { rel: this.files.rel(full), part: p, parts, chars: text.length, text: text.slice((p - 1) * size, p * size) };
  }

  docList(folder, query) {
    const q = String(query || '').toLowerCase().replace(/ё/g, 'е');
    const f = String(folder || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return this.docs()
      .filter((e) => (!f || e.rel.startsWith(f + '/')) && (!q || e.rel.toLowerCase().replace(/ё/g, 'е').includes(q)))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 200)
      .map((e) => ({ rel: e.rel, size: e.size, mtime: e.mtime }));
  }

  // ---------- разговор ----------

  async complete({ messages, tools, maxTokens, think }) {
    if (!this.installed()) throw err('analyst_not_installed');
    this.chat.busy++;
    try {
      await this.chat.ensure();
      const body = {
        messages,
        tools: tools && tools.length ? tools : undefined,
        tool_choice: tools && tools.length ? 'auto' : undefined,
        // Рекомендации Qwen: с рассуждениями теплее, без них спокойнее.
        temperature: think ? 1.0 : 0.7,
        top_p: think ? 0.95 : 0.8,
        top_k: 20,
        min_p: 0,
        presence_penalty: think ? 0 : 1.0,
        max_tokens: Math.max(64, Math.min(think ? 12000 : 6000, maxTokens || 3000)),
        chat_template_kwargs: { enable_thinking: !!think },
        stream: false,
        cache_prompt: true,
      };
      const ctrl = new AbortController();
      this.requests.add(ctrl);
      const timer = setTimeout(() => ctrl.abort(), 15 * 60000);
      try {
        let res;
        try {
          res = await fetch(this.chat.url() + '/v1/chat/completions', {
            method: 'POST',
            signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.chat.key },
            body: JSON.stringify(body),
          });
        } catch (e) {
          if (e.name === 'AbortError') throw err('cancelled');
          throw err('helper_failed');
        }
        const j = await res.json().catch(() => null);
        if (!res.ok || !j || !j.choices || !j.choices[0]) {
          const code = j && j.error && /context|exceed/i.test(String(j.error.message || '')) ? 'helper_too_long' : 'helper_failed';
          throw err(code);
        }
        const msg = j.choices[0].message || {};
        return {
          content: typeof msg.content === 'string' ? msg.content.slice(0, 60000) : '',
          tool_calls: (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).slice(0, 6).map((c) => ({
            id: String(c.id || crypto.randomBytes(6).toString('hex')),
            type: 'function',
            function: { name: String(c.function && c.function.name || ''), arguments: String(c.function && c.function.arguments || '{}') },
          })),
          finish: j.choices[0].finish_reason || '',
          usage: j.usage || null,
          timings: j.timings ? { tps: Math.round((j.timings.predicted_per_second || 0) * 10) / 10 } : null,
        };
      } finally {
        clearTimeout(timer);
        this.requests.delete(ctrl);
      }
    } finally {
      this.chat.busy--;
      this.chat.touch();
    }
  }

  abort() {
    for (const c of this.requests) c.abort();
    return true;
  }

  // Новый файл отчёта. Имя чистится, существующий файл не перезаписывается: добавляется номер.
  saveReport(name, content) {
    const root = this.files.root();
    let base = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Отчёт';
    base = base.replace(/\.(md|txt)$/i, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base = 'Отчёт ' + base;
    const dir = path.join(root, REPORTS);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.realpathSync(dir) !== dir) throw err('helper_outside');
    let full = path.join(dir, base + '.md');
    for (let n = 2; fs.existsSync(full); n++) full = path.join(dir, `${base} (${n}).md`);
    fs.writeFileSync(full, String(content || '').slice(0, 300000), { flag: 'wx' });
    this.files.forget();
    return { rel: this.files.rel(full) };
  }

  async stop() {
    this.abort();
    this.stopIndex();
    await Promise.all([this.chat.stop(), this.embed.stop()]);
    if (this.worker) {
      this.worker.kill();
      this.worker = null;
      this.indexRoot = '';
    }
  }
}

// Видеопамять до скачивания движка: из реестра Windows (там честное число, а не
// урезанное до 4 ГБ, как в Win32_VideoController). Ответ: [{ name, gb }].
function gpuFromRegistry() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  const ps = "Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | " +
    "Where-Object { $_.'HardwareInformation.qwMemorySize' } | ForEach-Object { $_.DriverDesc + '|' + $_.'HardwareInformation.qwMemorySize' }";
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15000 }, (e, out) => {
      const list = [];
      for (const line of String(out || '').split(/\r?\n/)) {
        const [name, mem] = line.split('|');
        const gb = Number(mem) / 1073741824;
        if (name && gb > 0.5) list.push({ name: name.trim().slice(0, 80), gb: Math.round(gb * 10) / 10 });
      }
      resolve(list);
    });
  });
}

module.exports = { Analyst, MODEL, EMBED, PDFJS, NEED, REPORTS, gpuFromRegistry };
