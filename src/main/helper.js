// Голосовой помощник: маленькая модель на этом компьютере, которая понимает просьбы
// ("открой чат с Богданом", "напиши в рабочую зону...", "запусти игру") и вызывает
// для них инструменты студии.
//
// Модель и движок не входят в установщик: их скачивает тот, кому помощник нужен
// (Профиль, "Голосовой помощник").
//   Движок: llama-server из llama.cpp (лицензия MIT), сборка Vulkan для Windows x64. В ней же
//   обычная работа на процессоре, видеокарта подключается, только если это разрешили.
//   Модели: Qwen3.5 2B и 4B в GGUF Q4_K_M (лицензия Apache 2.0, можно и в коммерческих проектах).
// llama-server работает отдельной программой на 127.0.0.1 со случайным портом и ключом.
// Запускается, когда помощника позвали, и закрывается после минуты без дела (настройка),
// чтобы не занимать память в играх. Приоритет процесса ниже обычного.
//
// Здесь только загрузка, запуск модели и действия на компьютере. Что сказал человек
// и какие инструменты вызвать, решает интерфейс (src/renderer/helper.js), а всё, что
// делается на компьютере (программы, папки), ещё раз проверяется здесь.

const { app, dialog, shell } = require('electron');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { tr } = require('./i18n');

// Сборка llama.cpp. Размер и sha256 берутся из GitHub API для этого тега. Если API
// недоступен, проверяем по записанному здесь sha256.
const ENGINE = {
  tag: 'b13145',
  asset: 'llama-b13145-bin-win-vulkan-x64.zip',
  sha256: 'fb1c536678ac01fb08246789acf1d80010ff6be6b805fd429e0f13e64db8f0f9',
  size: 37 * 1048576, // примерно, для полоски загрузки, если GitHub API не ответил
};
const ENGINE_API = 'https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/' + ENGINE.tag;
const ENGINE_URL = `https://github.com/ggml-org/llama.cpp/releases/download/${ENGINE.tag}/${ENGINE.asset}`;

// layers: слоёв в модели, по ним считается, сколько поместится в разрешённую видеопамять.
// ram: сколько примерно занимает в памяти вместе с контекстом ctx.
// writer: модели можно читать и менять файлы доверенной папки (2B только находит и открывает).
const MODELS = [
  {
    id: 'qwen35-2b',
    name: '2B', // в интерфейсе без названия модели: пока это тест
    file: 'Qwen3.5-2B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf',
    size: 1280835840,
    sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
    layers: 24,
    ram: 2.0,
    ctx: 6144, // инструментов стало много: их описание занимает около 2000 токенов
    writer: false,
    license: 'Apache 2.0',
  },
  {
    id: 'qwen35-4b',
    name: '4B',
    file: 'Qwen3.5-4B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf',
    size: 2740937888,
    sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
    layers: 32,
    ram: 3.7,
    ctx: 8192, // правка файла: файл и его новая версия должны поместиться вместе
    writer: true,
    license: 'Apache 2.0',
  },
];

const VRAM_OVERHEAD = 220 * 1048576; // буферы видеокарты, когда на неё ушёл хотя бы один слой
const err = (code, extra) => Object.assign(new Error(code), { code }, extra || {});

// Папки, где помощник может создавать папки.
const PLACES = { desktop: 'desktop', documents: 'documents', downloads: 'downloads' };
const BAD_NAME = /[<>:"|?*\u0000-\u001f]/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

class Helper {
  constructor({ notify, settings }) {
    this.notify = notify; // (канал, данные) -> интерфейс
    this.settings = settings; // () -> настройки студии
    this.dir = path.join(app.getPath('userData'), 'helper');
    this.busy = new Map(); // id загрузки -> AbortController
    this.proc = null;
    this.port = 0;
    this.key = '';
    this.loaded = ''; // какая модель и сколько слоёв на видеокарте: 'id:слои'
    this.starting = null;
    this.idle = null;
    this.requests = new Set(); // AbortController текущих запросов к модели
    this.stderr = [];
    this.devices = null; // видеокарты, которые видит llama.cpp
    this.lastFolder = '';
    this.killOrphan();
  }

  // ---------- что скачано ----------

  engineDir() {
    return path.join(this.dir, 'engine', ENGINE.tag);
  }

  engineExe() {
    return path.join(this.engineDir(), 'llama-server.exe');
  }

  engineReady() {
    return fs.existsSync(this.engineExe());
  }

  model(id) {
    const m = MODELS.find((x) => x.id === id);
    if (!m) throw err('not_found');
    return m;
  }

  modelFile(m) {
    return path.join(this.dir, 'models', m.file);
  }

  installed(m) {
    try {
      return fs.statSync(this.modelFile(m)).size === m.size;
    } catch {
      return false;
    }
  }

  current() {
    const want = this.settings().helperModel;
    const m = MODELS.find((x) => x.id === want && this.installed(x));
    return m || MODELS.find((x) => this.installed(x)) || null;
  }

  supported() {
    return process.platform === 'win32' && process.arch === 'x64';
  }

  list() {
    const cur = this.current();
    return {
      supported: this.supported(),
      engine: this.engineReady(),
      engineSize: ENGINE.size,
      engineTag: ENGINE.tag,
      running: !!this.proc,
      current: cur ? cur.id : null,
      devices: this.devices,
      models: MODELS.map((m) => ({
        id: m.id,
        name: tr(m.name),
        size: m.size,
        ram: m.ram,
        layers: m.layers,
        writer: m.writer,
        license: m.license,
        installed: this.installed(m),
        busy: this.busy.has(m.id),
      })),
    };
  }

  // ---------- скачивание ----------

  async install(id) {
    const m = this.model(id);
    if (!this.supported()) throw err('helper_unsupported');
    if (this.busy.has(id)) throw err('busy');
    const ctrl = new AbortController();
    this.busy.set(id, ctrl);
    try {
      fs.mkdirSync(path.join(this.dir, 'models'), { recursive: true });
      if (!this.engineReady()) await this.installEngine(id, ctrl.signal);
      const part = this.modelFile(m) + '.part';
      await this.download(m.url, part, { id, size: m.size, sha256: m.sha256, resume: true }, ctrl.signal);
      fs.renameSync(part, this.modelFile(m));
      this.scanDevices().catch(() => {});
      return this.list();
    } finally {
      this.busy.delete(id);
    }
  }

  async installEngine(id, signal) {
    let url = ENGINE_URL;
    let sha256 = ENGINE.sha256;
    let size = ENGINE.size;
    let exact = false;
    // Точные размер и sha256 сборки знает GitHub.
    try {
      const res = await fetch(ENGINE_API, { signal, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TwentyWordsStudio' } });
      if (res.ok) {
        const rel = await res.json();
        const a = (rel.assets || []).find((x) => x.name === ENGINE.asset);
        if (a && /^sha256:[0-9a-f]{64}$/.test(a.digest || '') && a.size > 0) {
          sha256 = a.digest.slice(7);
          size = a.size;
          exact = true;
          if (/^https:\/\/github\.com\//.test(a.browser_download_url || '')) url = a.browser_download_url;
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') throw err('cancelled');
      /* нет связи с API: проверим по записанному sha256 */
    }
    const tmp = path.join(this.dir, '.engine.download');
    const stage = this.engineDir() + '.unpack';
    try {
      await this.download(url, tmp, { id, size, sha256, phase: 'engine', loose: !exact }, signal);
      this.notify('helper:progress', { id, phase: 'unpack' });
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      await unzip(tmp, stage);
      const exe = findFile(stage, 'llama-server.exe', 3);
      if (!exe) throw err('bad_package');
      await this.stop();
      fs.rmSync(this.engineDir(), { recursive: true, force: true });
      fs.mkdirSync(path.dirname(this.engineDir()), { recursive: true });
      fs.renameSync(path.dirname(exe), this.engineDir());
      // Старые сборки больше не нужны.
      for (const d of fs.readdirSync(path.join(this.dir, 'engine'))) {
        if (d !== ENGINE.tag) fs.rmSync(path.join(this.dir, 'engine', d), { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmp, { force: true });
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  // resume: недокачанный файл остаётся на диске, следующая попытка продолжит с того же места.
  // loose: точный размер неизвестен, проверяем только sha256.
  async download(url, file, t, signal) {
    const hash = crypto.createHash('sha256');
    let have = 0;
    if (t.resume && fs.existsSync(file)) {
      have = fs.statSync(file).size;
      if (have >= t.size) {
        fs.rmSync(file, { force: true });
        have = 0;
      } else if (have > 0) {
        this.notify('helper:progress', { id: t.id, phase: 'check', got: have, size: t.size });
        for await (const chunk of fs.createReadStream(file)) {
          if (signal.aborted) throw err('cancelled');
          hash.update(chunk);
        }
      }
    }
    let res;
    try {
      res = await fetch(url, { signal, redirect: 'follow', headers: have ? { Range: `bytes=${have}-` } : {} });
    } catch (e) {
      if (e.name === 'AbortError') throw err('cancelled');
      throw err('network');
    }
    if (have && res.status === 200) {
      // Сервер не умеет докачку: начинаем заново.
      have = 0;
      hash.destroy();
      return this.download(url, file, { ...t, resume: false }, signal);
    }
    if (!res.ok || !res.body) throw err('download_failed');
    const total = t.loose ? Number(res.headers.get('content-length')) || t.size : t.size;
    const out = fs.createWriteStream(file, { flags: have ? 'a' : 'w' });
    let got = have;
    let lastSent = 0;
    try {
      for await (const chunk of res.body) {
        got += chunk.length;
        if (got > total + 1024 && !t.loose) throw err('bad_package');
        if (got > 200 * 1048576 && t.loose) throw err('bad_package');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        const now = Date.now();
        if (now - lastSent > 200) {
          lastSent = now;
          // all/done: общий прогресс, когда подряд качается несколько файлов (картинки).
          this.notify('helper:progress', { id: t.id, phase: t.phase || 'download', got, size: total, ...(t.all ? { all: t.all, done: (t.base || 0) + got } : {}) });
        }
      }
    } catch (e) {
      if (e.name === 'AbortError' || signal.aborted) throw err('cancelled');
      if (e.code) throw e;
      throw err('network');
    } finally {
      await new Promise((r) => out.end(r));
    }
    if ((!t.loose && got !== t.size) || hash.digest('hex') !== t.sha256) {
      fs.rmSync(file, { force: true });
      throw err('bad_package');
    }
  }

  cancel(id) {
    const c = this.busy.get(id);
    if (c) c.abort();
    return true;
  }

  async remove(id) {
    const m = this.model(id);
    if (this.loaded.startsWith(m.id + ':')) await this.stop();
    fs.rmSync(this.modelFile(m), { force: true });
    fs.rmSync(this.modelFile(m) + '.part', { force: true });
    // Ни одной модели не осталось: движок тоже не нужен.
    if (!MODELS.some((x) => this.installed(x)) && !(this.keepEngine && this.keepEngine())) {
      await this.stop();
      fs.rmSync(path.join(this.dir, 'engine'), { recursive: true, force: true });
      this.devices = null;
    }
    return this.list();
  }

  // ---------- видеокарта ----------

  // llama-server --list-devices: какие видеокарты видит сборка Vulkan и сколько у них памяти.
  scanDevices() {
    if (!this.engineReady()) return Promise.resolve(null);
    return new Promise((resolve) => {
      execFile(this.engineExe(), ['--list-devices'], { cwd: this.engineDir(), windowsHide: true, timeout: 20000 }, (e, stdout, stderr) => {
        const out = [];
        for (const line of (String(stdout || '') + '\n' + String(stderr || '')).split(/\r?\n/)) {
          const m = /^\s*(Vulkan\d+):\s*(.+?)\s*\((\d+)\s*MiB,\s*(\d+)\s*MiB free\)/.exec(line);
          if (m) out.push({ id: m[1], name: m[2].slice(0, 80), total: Number(m[3]), free: Number(m[4]) });
        }
        this.devices = out;
        resolve(out);
      });
    });
  }

  // Сколько слоёв поместится в разрешённую видеопамять (МБ).
  gpuLayers(m) {
    const mb = Number(this.settings().helperVram) || 0;
    if (mb <= 0 || (this.devices && !this.devices.length)) return 0;
    const per = m.size / m.layers;
    const n = Math.floor((mb * 1048576 - VRAM_OVERHEAD) / per);
    return Math.max(0, Math.min(m.layers, n));
  }

  // ---------- запуск модели ----------

  // Модель загружена и отвечает. Если поменялась модель или видеопамять, перезапускаем.
  async ensure() {
    const m = this.current();
    if (!m) throw err('helper_no_model');
    if (!this.engineReady()) throw err('helper_no_model');
    if (this.devices === null) await this.scanDevices().catch(() => {});
    const want = m.id + ':' + this.gpuLayers(m);
    this.touch();
    if (this.starting) {
      await this.starting;
      if (this.loaded === want && this.proc) return;
    }
    if (this.proc && this.loaded === want) return;
    if (this.proc) await this.stop();
    this.starting = this.start(m, want).finally(() => {
      this.starting = null;
    });
    await this.starting;
  }

  async start(m, want) {
    const layers = this.gpuLayers(m);
    this.port = await freePort();
    this.key = crypto.randomBytes(18).toString('hex');
    const threads = Math.max(2, Math.min(6, Math.floor(os.cpus().length / 2)));
    const args = [
      '-m', this.modelFile(m),
      '--host', '127.0.0.1',
      '--port', String(this.port),
      '--api-key', this.key,
      '-c', String(m.ctx || 4096),
      '-np', '1',
      '-t', String(threads),
      '--no-webui',
      '--fit', 'off',
      '--cache-ram', '0',
      '--jinja',
      '--chat-template-kwargs', '{"enable_thinking":false}',
      '-ngl', String(layers),
    ];
    // Без видеокарты совсем: и слои, и кэш остаются в обычной памяти.
    if (!layers) args.push('-dev', 'none');
    this.notify('helper:state', { state: 'loading' });
    this.stderr = [];
    const p = spawn(this.engineExe(), args, { cwd: this.engineDir(), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    this.proc = p;
    this.loaded = want;
    p.stderr.on('data', (d) => {
      this.stderr.push(String(d));
      if (this.stderr.length > 40) this.stderr.splice(0, this.stderr.length - 40);
    });
    p.once('exit', (code) => {
      this.exitCode = code;
      if (this.proc === p) {
        this.proc = null;
        this.loaded = '';
        this.notify('helper:state', { state: 'stopped' });
      }
      fs.rmSync(this.pidFile(), { force: true });
    });
    // Программа не запустилась совсем (антивирус, нет файла): exit тогда может не прийти.
    p.once('error', () => {
      if (this.proc === p) {
        this.proc = null;
        this.loaded = '';
      }
    });
    this.exitCode = null;
    try {
      if (p.pid) {
        os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        fs.mkdirSync(this.dir, { recursive: true });
        fs.writeFileSync(this.pidFile(), String(p.pid));
      }
    } catch {
      /* приоритет не поменялся: не страшно */
    }
    // Ждём, пока модель загрузится: на медленном диске это до минуты.
    const until = Date.now() + 120000;
    while (Date.now() < until) {
      if (this.proc !== p) {
        // 0xC0000135: Windows не нашла DLL. llama.cpp нужен Microsoft Visual C++ Redistributable.
        if (this.exitCode === 3221225781 || this.exitCode === -1073741515) throw err('helper_vcredist');
        throw err('helper_start_failed', { detail: this.stderr.join('').slice(-600) });
      }
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(2000) });
        if (r.ok) {
          this.notify('helper:state', { state: 'ready', model: m.id, gpu: layers });
          this.touch();
          return;
        }
      } catch {
        /* ещё грузится */
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    await this.stop();
    throw err('helper_start_failed');
  }

  // Через минуту без дела (настройка) модель выгружается.
  touch() {
    clearTimeout(this.idle);
    const sec = Number(this.settings().helperIdle) || 60;
    this.idle = setTimeout(() => {
      if (this.requests.size) return this.touch();
      this.stop();
    }, sec * 1000);
  }

  stop() {
    clearTimeout(this.idle);
    for (const c of this.requests) c.abort();
    const p = this.proc;
    this.proc = null;
    this.loaded = '';
    if (!p) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 3000);
      p.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      p.kill();
      this.notify('helper:state', { state: 'stopped' });
    });
  }

  // Студия закрылась аварийно и llama-server остался: закрываем его при следующем запуске.
  pidFile() {
    return path.join(this.dir, 'server.pid');
  }

  killOrphan() {
    let pid = 0;
    try {
      pid = parseInt(fs.readFileSync(this.pidFile(), 'utf8'), 10);
    } catch {
      return;
    }
    fs.rmSync(this.pidFile(), { force: true });
    if (!pid || process.platform !== 'win32') return;
    execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (e, out) => {
      if (!e && /"llama-server\.exe"/i.test(String(out))) {
        try {
          process.kill(pid);
        } catch {
          /* уже закрыт */
        }
      }
    });
  }

  // ---------- запрос к модели ----------

  // Один шаг разговора: сообщения и инструменты собирает интерфейс, здесь только запрос.
  async complete({ messages, tools, maxTokens }) {
    await this.ensure();
    const body = {
      messages,
      tools: tools && tools.length ? tools : undefined,
      tool_choice: tools && tools.length ? 'auto' : undefined,
      // Для коротких команд без рассуждений (рекомендации Qwen3.5, обычный режим).
      temperature: 0.5,
      top_p: 0.8,
      top_k: 20,
      min_p: 0,
      presence_penalty: 1.0,
      // Обычный ответ до 600 токенов, правка файла у 4B до 3000.
      max_tokens: Math.max(1, Math.min(this.current() && this.current().writer ? 3000 : 600, maxTokens || 300)),
      stream: false,
      cache_prompt: true,
    };
    const ctrl = new AbortController();
    this.requests.add(ctrl);
    const timer = setTimeout(() => ctrl.abort(), 180000);
    try {
      let res;
      try {
        res = await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.key },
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
        content: typeof msg.content === 'string' ? msg.content.slice(0, 20000) : '',
        tool_calls: (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).slice(0, 4).map((c) => ({
          id: String(c.id || '').slice(0, 64) || crypto.randomBytes(6).toString('hex'),
          type: 'function',
          function: { name: String((c.function && c.function.name) || '').slice(0, 64), arguments: String((c.function && c.function.arguments) || '{}').slice(0, 12000) },
        })),
        tokens: j.timings ? { prompt: j.timings.prompt_n, gen: j.timings.predicted_n, ms: Math.round((j.timings.prompt_ms || 0) + (j.timings.predicted_ms || 0)) } : null,
      };
    } finally {
      clearTimeout(timer);
      this.requests.delete(ctrl);
      this.touch();
    }
  }

  cancelRequests() {
    for (const c of this.requests) c.abort();
    return true;
  }

  // ---------- программы и игры из списка ----------

  // Список для интерфейса. Если разрешены все установленные, к выбранным вручную
  // добавляются найденные (scanApps), без повторов по названию.
  async apps() {
    const s = this.settings();
    const own = (s.helperApps || []).map(({ id, name, path: p, appId }) => ({ id, name, file: p ? path.basename(p) : '', start: !!appId, missing: p ? !fs.existsSync(p) : false }));
    if (!s.helperAppsAll) return own;
    const seen = new Set(own.map((a) => a.name.toLowerCase()));
    const found = (await this.scanApps().catch(() => [])).filter((a) => !seen.has(a.name.toLowerCase()));
    return [...own, ...found.map((a) => ({ id: a.id, name: a.name, file: '', start: true, missing: false, all: true }))];
  }

  // Установленные программы и игры, как их видит меню Пуск (Get-StartApps: обычные программы,
  // приложения из Microsoft Store, ярлыки игр Steam). Запускаются через shell:AppsFolder.
  // id: хеш AppID, его и хранит список; сам AppID берётся только из этого списка.
  scanApps(fresh) {
    if (process.platform !== 'win32') return Promise.resolve([]);
    if (!fresh && this.scan && Date.now() - this.scan.at < 10 * 60 * 1000) return Promise.resolve(this.scan.apps);
    if (this.scanning) return this.scanning;
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress';
    this.scanning = new Promise((resolve) => {
      execFile(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (e, out) => {
        let list = [];
        try {
          const j = JSON.parse(String(out || '').trim() || '[]');
          list = Array.isArray(j) ? j : [j];
        } catch {
          list = [];
        }
        resolve(cleanStartApps(list));
      });
    }).then((apps) => {
      this.scanning = null;
      if (apps.length) this.scan = { at: Date.now(), apps };
      return apps;
    });
    return this.scanning;
  }

  async pickApp(win) {
    const r = await dialog.showOpenDialog(win, {
      title: tr('Программа или игра для помощника'),
      properties: ['openFile'],
      filters: [{ name: tr('Программы и ярлыки'), extensions: ['exe', 'lnk', 'url'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    let name = path.basename(p).replace(/\.(exe|lnk|url)$/i, '');
    // Ярлык Windows: имя из ярлыка, путь остаётся ярлыком (так запускается, как задумано).
    return { id: crypto.randomBytes(5).toString('hex'), name: name.slice(0, 60), path: p };
  }

  // Запуск только того, что человек сам отметил (или всех установленных, если он так решил).
  async openApp(id) {
    const s = this.settings();
    if (!s.helperPerms.apps) throw err('helper_no_perm');
    let a = (s.helperApps || []).find((x) => x.id === id);
    if (!a && s.helperAppsAll) a = (await this.scanApps()).find((x) => x.id === id);
    if (!a) throw err('not_found');
    if (a.appId) {
      await launchStartApp(a.appId);
      return a.name;
    }
    if (!fs.existsSync(a.path)) throw err('helper_app_missing');
    const e = await shell.openPath(a.path);
    if (e) throw err('helper_app_failed');
    return a.name;
  }

  // ---------- папки ----------

  // Новая папка внутри Рабочего стола, Документов или Загрузок. Только создание:
  // удалять и переименовывать помощник не умеет.
  createFolder(place, name) {
    if (!this.settings().helperPerms.folders) throw err('helper_no_perm');
    const key = PLACES[place];
    if (!key) throw err('bad_input');
    const raw = String(name || '').split(/[\\/]+/).map((s) => s.trim());
    if (raw.some((s) => s === '.' || s === '..')) throw err('helper_bad_name');
    const parts = raw.map((s) => s.replace(/[. ]+$/, '')).filter(Boolean);
    if (!parts.length || parts.length > 4) throw err('helper_bad_name');
    for (const p of parts) {
      if (p === '.' || p === '..' || p.length > 80 || BAD_NAME.test(p) || RESERVED.test(p)) throw err('helper_bad_name');
    }
    const base = app.getPath(key);
    const dir = path.join(base, ...parts);
    if (path.relative(base, dir).startsWith('..')) throw err('helper_bad_name');
    const existed = fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true });
    this.lastFolder = dir;
    return { path: dir, existed };
  }

  showLastFolder() {
    if (this.lastFolder && fs.existsSync(this.lastFolder)) shell.openPath(this.lastFolder);
    return true;
  }
}

// Что показывать из меню Пуск: без удаления программ, справок, сайтов и документов.
const START_SKIP = /uninstall|unins\d|удал|деинстал|readme|read me|\bhelp\b|справк|manual|руководств|documentation|документац|license|лиценз|changelog|release notes|what'?s new|website|веб-сайт|сайт|\bsupport\b|поддержк|feedback/i;
function cleanStartApps(list) {
  const out = [];
  const seen = new Set();
  for (const x of list) {
    const name = String((x && x.Name) || '').trim().slice(0, 80);
    const appId = String((x && x.AppID) || '').trim();
    if (!name || !appId || appId.length > 400 || /["\u0000-\u001f]/.test(appId) || appId.startsWith('-')) continue;
    if (START_SKIP.test(name)) continue;
    if (/^https?:/i.test(appId) || /\.(txt|pdf|chm|html?|url|rtf|md|docx?)$/i.test(appId)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: crypto.createHash('sha256').update(appId).digest('hex').slice(0, 10), name, appId });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 600);
}

function launchStartApp(appId) {
  // Ярлыки игр Steam в Пуске ведут на адрес steam://, его открывает сам Steam.
  if (/^steam:\/\/rungameid\/\d+$/i.test(appId)) return shell.openExternal(appId).catch(() => Promise.reject(err('helper_app_failed')));
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
  return new Promise((resolve, reject) => {
    const p = spawn(exe, ['shell:AppsFolder\\' + appId], { windowsHide: true, detached: true, stdio: 'ignore' });
    p.on('error', () => reject(err('helper_app_failed')));
    p.unref();
    setTimeout(resolve, 300);
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// zip распаковывает tar.exe из Windows 10 и новее (он умеет zip).
function unzip(file, dest) {
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const bin = process.platform === 'win32' && fs.existsSync(sys) ? sys : 'tar';
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['-xf', file, '-C', dest], { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => reject(err('helper_unpack')));
    p.on('exit', (code) => (code === 0 ? resolve() : reject(err('helper_unpack'))));
  });
}

function findFile(dir, name, depth) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === name) return p;
  }
  if (depth <= 0) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const f = findFile(path.join(dir, e.name), name, depth - 1);
    if (f) return f;
  }
  return null;
}

module.exports = { cleanStartApps, Helper, MODELS, unzip };
