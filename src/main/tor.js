'use strict';
// Tor для встроенного браузера: скачивается по кнопке в Настройках или в браузере,
// работает, только пока открыта хоть одна вкладка через Tor (и ещё 2 минуты после).
//
// Что качается: Tor Expert Bundle от Tor Project (tor.exe, lyrebird для webtunnel и obfs4,
// snowflake-client, базы geoip), около 20-30 МБ, в userData/tor/bundle. Версия берётся
// свежая: downloads.json Tor Browser или список папок зеркала. Архив сверяется с
// sha256sums-signed-build.txt того же выпуска; если сумм отвечают два зеркала, они должны
// совпасть. Сайт Tor Project в России заблокирован, поэтому есть зеркала (EFF, MIT, Calyx),
// свои зеркала в data/config.json (tor.mirrors, например папка в R2 студии с той же
// раскладкой <версия>/<файл>) и ручной путь: скачать архив как угодно и указать файл.
//
// Мосты (без них Tor в России не подключается), Tor пробует все сразу:
//   - snowflake: встроенные строки из pt_config.json архива;
//   - webtunnel и obfs4: сервис Moat (bridges.torproject.org) по стране пользователя,
//     сначала напрямую, а если не открылся, то через уже подключившийся Tor. Хранятся 3 дня
//     в userData/tor/bridges.json;
//   - свои строки из настроек (бот @GetBridgesBot в Telegram, bridges.torproject.org).
// Режим torBridges: auto (всё вместе), snowflake, own (только свои), direct (без мостов).
//
// Запуск: tor.exe слушает только 127.0.0.1: SOCKS для сайтов, HTTP CONNECT и управляющий
// порт с cookie (смена выхода). __OwningControllerProcess: упадёт студия, tor закроется сам.
//
// Задел для чата студии: route() отдаёт адреса прокси, fetch() ходит через Tor отдельной
// сессией. Если однажды закроют и Cloudflare, StudioClient (client.js) можно запустить с
// fetchImpl и WebSocketImpl, которые идут через эти порты, без переделки самого клиента.

const { app, net, session } = require('electron');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const netTcp = require('net');
const path = require('path');

// Зеркала папки torbrowser/ с выпусками. Порядок: свои из config, потом эти.
const MIRRORS = [
  'https://dist.torproject.org/torbrowser/',
  'https://tor.eff.org/dist/torbrowser/',
  'https://tor.calyxinstitute.org/dist/torbrowser/',
  'https://mirrors.mit.edu/torproject/dist/torbrowser/',
];
const VERSION_JSON = 'https://aus1.torproject.org/torbrowser/update_3/release/downloads.json';
const MOAT = 'https://bridges.torproject.org/moat/circumvention/';
const PLATFORMS = {
  'win32-x64': 'windows-x86_64',
  'win32-ia32': 'windows-i686',
  'linux-x64': 'linux-x86_64',
  'linux-ia32': 'linux-i686',
};
const BRIDGES_TTL = 3 * 24 * 3600 * 1000;
const IDLE_STOP = 2 * 60 * 1000;
const MAX_ARCHIVE = 200 * 1024 * 1024;
const MODES = ['auto', 'snowflake', 'own', 'direct'];
const TRANSPORTS = ['snowflake', 'webtunnel', 'obfs4', 'meek_lite', 'conjure'];
const VERSION_RE = /^\d{1,3}\.\d{1,3}(\.\d{1,3}){0,2}$/;

const err = (code) => Object.assign(new Error(code), { code });

// Строка моста: "webtunnel [2001:db8::1]:443 FP url=https://... ver=0.0.1" и подобные.
// Без переводов строк и управляющих символов, известный транспорт или голый адрес:порт.
function cleanBridge(line) {
  let s = String(line || '').trim().replace(/^bridge\s+/i, '');
  if (!s || s.length > 1500 || /[^\x21-\x7e ]/.test(s)) return null;
  s = s.replace(/ {2,}/g, ' ');
  const parts = s.split(' ');
  // Одна кривая строка, и tor не запустится совсем ("Bridge line did not parse"), поэтому
  // адрес и отпечаток (40 hex) проверяем здесь. Дальше только ключ=значение.
  const addr = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\]):\d{1,5}$/i;
  const fp = /^[0-9a-f]{40}$/i;
  const kv = /^[a-z0-9_-]+=\S*$/i;
  if (TRANSPORTS.includes(parts[0].toLowerCase())) {
    if (!addr.test(parts[1] || '')) return null;
    let i = 2;
    if (parts[i] && !parts[i].includes('=')) {
      if (!fp.test(parts[i])) return null;
      i++;
    }
    return parts.slice(i).every((p) => kv.test(p)) ? s : null;
  }
  if (!addr.test(parts[0])) return null;
  if (parts.length === 1) return s;
  return parts.length === 2 && fp.test(parts[1]) ? s : null;
}

function parseBridges(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const b = cleanBridge(raw);
    if (b && !out.includes(b)) out.push(b);
    if (out.length >= 40) break;
  }
  return out;
}

const cmpVer = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};

function freePort() {
  return new Promise((resolve, reject) => {
    const s = netTcp.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

class Tor extends EventEmitter {
  constructor({ config, settings }) {
    super();
    this.settings = settings; // () => { torBridges, torOwn }
    this.dir = path.join(app.getPath('userData'), 'tor');
    this.bundle = path.join(this.dir, 'bundle');
    const own = (config && Array.isArray(config.mirrors) ? config.mirrors : [])
      .filter((u) => typeof u === 'string' && /^https:\/\/[^\s]+\/$/.test(u))
      .slice(0, 5);
    this.mirrors = [...own, ...MIRRORS];
    this.pinned = config && VERSION_RE.test(config.version || '') ? config.version : '';
    this.plat = PLATFORMS[process.platform + '-' + process.arch] || null;
    this.phase = 'off'; // процесс tor: off | starting | ready | error
    this.job = null; // скачивание: { phase: 'download' | 'unpack', got, total }
    this.starting = null;
    this.gen = 0; // растёт при каждой остановке: запуск, который её пережил, отменяется
    this.boot = 0;
    this.bootText = '';
    this.error = null;
    this.warns = [];
    this.proc = null;
    this.ports = null;
    this.dl = null; // AbortController скачивания
    this.wants = new Set(); // кому Tor сейчас нужен: 'browser', 'manual'
    this.idle = null;
    this.apiSes = null;
    this.stateTimer = null;
    this.refreshing = false;
  }

  // ---------- состояние ----------

  supported() {
    return !!this.plat;
  }

  exe() {
    return path.join(this.bundle, 'tor', process.platform === 'win32' ? 'tor.exe' : 'tor');
  }

  installed() {
    return fs.existsSync(this.exe());
  }

  meta() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, 'tor.json'), 'utf8'));
    } catch {
      return {};
    }
  }

  get ready() {
    return this.phase === 'ready' && !!this.ports;
  }

  info() {
    const m = this.meta();
    const cache = this.readBridges();
    return {
      supported: this.supported(),
      installed: this.installed(),
      version: m.version || '',
      verified: m.verified !== false,
      phase: this.phase,
      job: this.job ? { ...this.job } : null,
      boot: this.boot,
      bootText: this.bootText,
      error: this.error,
      warns: this.warns.slice(-6),
      mode: this.mode(),
      bridges: {
        snowflake: this.snowflakeLines().length,
        webtunnel: cache.webtunnel.length,
        obfs4: cache.obfs4.length,
        own: parseBridges(this.settings().torOwn).length,
        at: cache.at || 0,
      },
    };
  }

  mode() {
    const m = this.settings().torBridges;
    return MODES.includes(m) ? m : 'auto';
  }

  changed() {
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      this.emit('state', this.info());
    }, 100);
  }

  setPhase(phase, extra) {
    this.phase = phase;
    Object.assign(this, extra || {});
    this.changed();
  }

  // ---------- скачивание ----------

  async getText(url, signal, max = 2 * 1024 * 1024) {
    const res = await net.fetch(url, { signal, redirect: 'follow', cache: 'no-store' });
    if (!res.ok) throw err('download_failed');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > max) throw err('bad_package');
    return buf.toString('utf8');
  }

  // Свежие стабильные версии, лучшая первой. Альфы (15.0a4) не берём.
  async versions(signal) {
    if (this.pinned) return [this.pinned];
    const found = new Set();
    try {
      const j = JSON.parse(await this.getText(VERSION_JSON, AbortSignal.any([signal, AbortSignal.timeout(10000)])));
      if (VERSION_RE.test(j.version || '')) found.add(j.version);
    } catch {
      /* сайт закрыт, смотрим папки зеркал */
    }
    for (const m of this.mirrors) {
      if (found.size >= 3) break;
      try {
        const html = await this.getText(m, AbortSignal.any([signal, AbortSignal.timeout(10000)]));
        const list = [...html.matchAll(/href="(\d{1,3}\.\d{1,3}(?:\.\d{1,3}){0,2})\/"/g)].map((x) => x[1]).sort(cmpVer).reverse();
        for (const v of list.slice(0, 3)) found.add(v);
      } catch {
        /* следующее зеркало */
      }
    }
    if (signal.aborted) throw err('cancelled');
    return [...found].sort(cmpVer).reverse();
  }

  archiveName(version) {
    return `tor-expert-bundle-${this.plat}-${version}.tar.gz`;
  }

  // Суммы выпуска с двух зеркал (если отвечают оба, должны совпасть).
  async sums(version, signal) {
    const name = this.archiveName(version);
    const got = [];
    for (const m of this.mirrors) {
      if (got.length >= 2) break;
      try {
        const txt = await this.getText(m + version + '/sha256sums-signed-build.txt', AbortSignal.any([signal, AbortSignal.timeout(15000)]));
        const line = txt.split(/\r?\n/).find((l) => l.trim().endsWith(' ' + name) || l.trim().endsWith('*' + name));
        const hash = line && (line.match(/^([0-9a-f]{64})\s/i) || [])[1];
        if (hash) got.push({ hash: hash.toLowerCase(), mirror: m });
      } catch {
        if (signal.aborted) throw err('cancelled');
      }
    }
    if (!got.length) return null;
    if (got.some((g) => g.hash !== got[0].hash)) throw err('tor_hash_mismatch');
    return got[0].hash;
  }

  async install() {
    if (!this.supported()) throw err('tor_unsupported');
    if (this.dl) throw err('busy');
    this.dl = new AbortController();
    const signal = this.dl.signal;
    this.job = { phase: 'download', got: 0, total: 0 };
    this.error = null;
    this.changed();
    const tmp = path.join(this.dir, '.bundle.download');
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const versions = await this.versions(signal);
      if (!versions.length) throw err('tor_no_mirror');
      for (const version of versions) {
        const hash = await this.sums(version, signal);
        if (!hash) continue;
        if (this.installed() && this.meta().version === version && this.meta().verified !== false) {
          this.job = null;
          return { ...this.info(), upToDate: true };
        }
        for (const m of this.mirrors) {
          try {
            await this.download(m + version + '/' + this.archiveName(version), tmp, hash, signal);
          } catch (e) {
            if (e.code === 'cancelled') throw e;
            continue;
          }
          await this.unpack(tmp, { version, verified: true, mirror: m });
          return this.info();
        }
      }
      throw err('tor_no_mirror');
    } catch (e) {
      const code = signal.aborted ? 'cancelled' : e.code || 'tor_failed';
      if (code !== 'cancelled' && !this.proc) this.setPhase('error', { error: code });
      throw err(code);
    } finally {
      this.dl = null;
      this.job = null;
      this.changed();
      fs.rmSync(tmp, { force: true });
    }
  }

  // Архив скачан вручную. Суммы пробуем получить; не вышло, ставим с пометкой "не проверен"
  // (интерфейс об этом предупреждает до вызова, allowUnverified).
  async installFile(file, allowUnverified) {
    if (!this.supported()) throw err('tor_unsupported');
    if (this.dl) throw err('busy');
    const m = path.basename(file).match(/^tor-expert-bundle-([a-z0-9_-]+?)-(\d[\d.]*)\.tar\.gz$/);
    if (!m || m[1] !== this.plat) throw err('tor_bad_file');
    const version = m[2];
    if (!VERSION_RE.test(version)) throw err('tor_bad_file');
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_ARCHIVE) throw err('tor_bad_file');
    this.dl = new AbortController();
    this.job = { phase: 'unpack', got: 0, total: 0 };
    this.error = null;
    this.changed();
    try {
      let hash = null;
      try {
        hash = await this.sums(version, this.dl.signal);
      } catch (e) {
        if (e.code === 'tor_hash_mismatch') throw e;
      }
      if (!hash && !allowUnverified) throw err('tor_unverified');
      if (hash) {
        const h = crypto.createHash('sha256');
        await new Promise((resolve, reject) => fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', resolve).on('error', reject));
        if (h.digest('hex') !== hash) throw err('bad_package');
      }
      fs.mkdirSync(this.dir, { recursive: true });
      await this.unpack(file, { version, verified: !!hash, mirror: 'file' });
      return this.info();
    } catch (e) {
      if (!this.proc) this.setPhase('error', { error: e.code || 'tor_failed' });
      throw err(e.code || 'tor_failed');
    } finally {
      this.dl = null;
      this.job = null;
      this.changed();
    }
  }

  async download(url, file, sha256, signal) {
    let res;
    try {
      res = await net.fetch(url, { signal, redirect: 'follow', cache: 'no-store' });
    } catch {
      if (signal.aborted) throw err('cancelled');
      throw err('network');
    }
    if (!res.ok || !res.body) throw err('download_failed');
    const total = Number(res.headers.get('content-length')) || 0;
    if (total > MAX_ARCHIVE) throw err('bad_package');
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(file);
    let got = 0;
    let sent = 0;
    try {
      for await (const chunk of res.body) {
        got += chunk.length;
        if (got > MAX_ARCHIVE) throw err('bad_package');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        if (Date.now() - sent > 200) {
          sent = Date.now();
          this.job = { phase: 'download', got, total };
          this.changed();
        }
      }
    } catch (e) {
      if (signal.aborted) throw err('cancelled');
      throw e.code ? e : err('network');
    } finally {
      await new Promise((r) => out.end(r));
    }
    if (hash.digest('hex') !== sha256) throw err('bad_package');
  }

  async unpack(archive, meta) {
    this.job = { phase: 'unpack', got: 0, total: 0 };
    this.changed();
    const stage = path.join(this.dir, '.bundle.unpack');
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    try {
      await untarGz(archive, stage);
      const exe = path.join(stage, 'tor', process.platform === 'win32' ? 'tor.exe' : 'tor');
      if (!fs.existsSync(exe)) throw err('bad_package');
      const was = !!this.proc;
      await this.stop();
      fs.rmSync(this.bundle, { recursive: true, force: true });
      fs.renameSync(stage, this.bundle);
      fs.writeFileSync(path.join(this.dir, 'tor.json'), JSON.stringify({ ...meta, at: Date.now() }));
      this.setPhase('off', { error: null });
      if (was || this.wants.size) setTimeout(() => this.start().catch(() => {}), 0);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  cancel() {
    if (this.dl) this.dl.abort();
    return true;
  }

  async remove() {
    this.cancel();
    await this.stop();
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.setPhase('off', { error: null, warns: [] });
    return this.info();
  }

  // ---------- мосты ----------

  findFile(...names) {
    for (const n of names) {
      const p = path.join(this.bundle, 'tor', ...n);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  ptConfig() {
    const f = this.findFile(['pluggable_transports', 'pt_config.json'], ['pt_config.json']);
    try {
      return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
    } catch {
      return {};
    }
  }

  snowflakeLines() {
    const b = this.ptConfig().bridges || {};
    return (Array.isArray(b.snowflake) ? b.snowflake : []).map(cleanBridge).filter(Boolean);
  }

  readBridges() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir, 'bridges.json'), 'utf8'));
      return { at: Number(j.at) || 0, webtunnel: parseBridges((j.webtunnel || []).join('\n')), obfs4: parseBridges((j.obfs4 || []).join('\n')) };
    } catch {
      return { at: 0, webtunnel: [], obfs4: [] };
    }
  }

  country() {
    const c = String(app.getLocaleCountryCode() || '').toLowerCase();
    return /^[a-z]{2}$/.test(c) ? c : 'ru';
  }

  // Мосты под страну от Moat. fetchFn: напрямую (net.fetch) или через Tor (this.fetch).
  async askMoat(fetchFn, timeout) {
    const res = await fetchFn(MOAT + 'settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.api+json' },
      body: JSON.stringify({ country: this.country(), transports: ['webtunnel', 'obfs4', 'snowflake'] }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw err('moat_failed');
    const j = await res.json();
    if (!j || j.errors) throw err('moat_failed');
    const out = { webtunnel: [], obfs4: [] };
    for (const s of Array.isArray(j.settings) ? j.settings : []) {
      const b = s && s.bridges;
      if (!b || !out[b.type] || !Array.isArray(b.bridge_strings)) continue;
      out[b.type].push(...parseBridges(b.bridge_strings.join('\n')));
    }
    if (!out.webtunnel.length && !out.obfs4.length) throw err('moat_empty');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, 'bridges.json'), JSON.stringify({ at: Date.now(), country: this.country(), webtunnel: out.webtunnel.slice(0, 20), obfs4: out.obfs4.slice(0, 20) }));
    this.changed();
    return out;
  }

  async refreshBridges() {
    if (this.refreshing || this.mode() !== 'auto') return;
    this.refreshing = true;
    try {
      if (this.ready) await this.askMoat((u, o) => this.fetch(u, o), 60000);
      else await this.askMoat((u, o) => net.fetch(u, o), 8000);
    } catch {
      /* обойдёмся snowflake */
    } finally {
      this.refreshing = false;
    }
  }

  bridgeLines() {
    const mode = this.mode();
    if (mode === 'direct') return [];
    const own = parseBridges(this.settings().torOwn);
    if (mode === 'own') return own;
    const snow = this.snowflakeLines();
    if (mode === 'snowflake') return snow;
    const cache = this.readBridges();
    return [...own, ...cache.webtunnel, ...cache.obfs4, ...snow];
  }

  // ClientTransportPlugin из pt_config.json архива. Путь к программе относительный: tor.exe
  // запускается из своей папки, а абсолютный путь с пробелами ("Twenty Words Studio")
  // tor разрезал бы на части.
  transportLines(bridges) {
    const used = new Set(bridges.map((b) => b.split(' ')[0].toLowerCase()));
    const pts = this.ptConfig().pluggableTransports || {};
    const sep = process.platform === 'win32' ? '\\' : '/';
    const lines = [];
    for (const raw of Object.values(pts)) {
      if (typeof raw !== 'string' || /[\r\n]/.test(raw)) continue;
      const m = raw.match(/^ClientTransportPlugin\s+(\S+)\s+exec\s+\$\{pt_path\}(\S+)(.*)$/);
      if (!m || !m[1].split(',').some((t) => used.has(t))) continue;
      let prog = m[2];
      const dir = path.join(this.bundle, 'tor', 'pluggable_transports');
      if (!fs.existsSync(path.join(dir, prog)) && fs.existsSync(path.join(dir, prog + '.exe'))) prog += '.exe';
      if (!fs.existsSync(path.join(dir, prog))) continue;
      lines.push(`ClientTransportPlugin ${m[1]} exec pluggable_transports${sep}${prog}${m[3]}`);
    }
    return lines;
  }

  // ---------- запуск ----------

  want(who, on) {
    if (on) this.wants.add(who);
    else this.wants.delete(who);
    clearTimeout(this.idle);
    if (on) {
      if (this.installed() && !this.proc && !this.dl) this.start().catch(() => {});
    } else if (!this.wants.size && this.proc) {
      this.idle = setTimeout(() => {
        if (!this.wants.size) this.stop();
      }, IDLE_STOP);
    }
  }

  start() {
    if (this.proc) return Promise.resolve(this.info());
    if (!this.starting) this.starting = this.launch().finally(() => (this.starting = null));
    return this.starting;
  }

  async launch() {
    if (!this.installed()) throw err('tor_not_installed');
    const gen = this.gen;
    this.setPhase('starting', { boot: 0, bootText: '', error: null, warns: [] });
    try {
      const cache = this.readBridges();
      // Первый запуск без webtunnel: коротко спрашиваем Moat напрямую, вдруг открыт.
      if (this.mode() === 'auto' && !cache.at) await this.refreshBridges();
      const bridges = this.bridgeLines();
      if (this.mode() !== 'direct' && !bridges.length) throw err(this.mode() === 'own' ? 'tor_no_own_bridges' : 'tor_no_bridges');
      const [socks, http, control] = [await freePort(), await freePort(), await freePort()];
      if (gen !== this.gen) throw err('cancelled');
      const data = path.join(this.dir, 'data');
      fs.mkdirSync(data, { recursive: true });
      const rc = [
        `SocksPort 127.0.0.1:${socks}`,
        `HTTPTunnelPort 127.0.0.1:${http}`,
        `ControlPort 127.0.0.1:${control}`,
        'CookieAuthentication 1',
        `__OwningControllerProcess ${process.pid}`,
        'ClientOnly 1',
        'AvoidDiskWrites 1',
        'Log notice stdout',
      ];
      if (bridges.length) {
        // Мост без своей программы-транспорта tor не примет, такие строки отбрасываем.
        const plugins = this.transportLines(bridges);
        const have = new Set(plugins.flatMap((l) => l.split(' ')[1].split(',')));
        const usable = bridges.filter((x) => {
          const kind = x.split(' ')[0].toLowerCase();
          return !TRANSPORTS.includes(kind) || have.has(kind);
        });
        if (!usable.length) throw err('tor_no_bridges');
        rc.push('UseBridges 1', ...plugins, ...usable.map((x) => 'Bridge ' + x));
      }
      const torrc = path.join(this.dir, 'torrc');
      fs.writeFileSync(torrc, rc.join('\n') + '\n');
      const tordir = path.join(this.bundle, 'tor');
      const args = ['-f', torrc, '--defaults-torrc', path.join(this.dir, 'torrc-defaults-none'), 'DataDirectory', data, 'CookieAuthFile', path.join(data, 'control_auth_cookie')];
      const geo = path.join(this.bundle, 'data');
      if (fs.existsSync(path.join(geo, 'geoip'))) args.push('GeoIPFile', path.join(geo, 'geoip'), 'GeoIPv6File', path.join(geo, 'geoip6'));
      fs.writeFileSync(path.join(this.dir, 'torrc-defaults-none'), '');
      const env = { ...process.env };
      if (process.platform === 'linux') env.LD_LIBRARY_PATH = tordir + (env.LD_LIBRARY_PATH ? ':' + env.LD_LIBRARY_PATH : '');
      const proc = spawn(this.exe(), args, { cwd: tordir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.proc = proc;
      this.ports = { socks, http, control };
      let buf = '';
      const onData = (chunk) => {
        buf += chunk.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          this.onLine(buf.slice(0, i).trim());
          buf = buf.slice(i + 1);
        }
        if (buf.length > 8000) buf = '';
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      proc.on('error', () => {
        if (this.proc !== proc) return;
        this.proc = null;
        this.ports = null;
        this.setPhase('error', { error: 'tor_failed' });
      });
      proc.on('exit', () => {
        if (this.proc !== proc) return;
        this.proc = null;
        this.ports = null;
        this.setPhase('error', { error: 'tor_exited' });
        this.emit('down');
      });
      return this.info();
    } catch (e) {
      if (e.code !== 'cancelled') this.setPhase('error', { error: e.code || 'tor_failed' });
      throw e.code ? e : err('tor_failed');
    }
  }

  onLine(line) {
    if (!line) return;
    const b = line.match(/Bootstrapped (\d{1,3})%[^:]*:\s*(.*)$/);
    if (b) {
      this.boot = Math.min(100, Number(b[1]));
      this.bootText = b[2].slice(0, 200);
      if (this.boot >= 100 && this.phase !== 'ready') {
        this.setPhase('ready');
        this.apiSession();
        this.emit('ready', this.ports);
        const c = this.readBridges();
        if (Date.now() - c.at > BRIDGES_TTL) setTimeout(() => this.refreshBridges(), 5000);
      } else this.changed();
      return;
    }
    const w = line.match(/\[(warn|err)\]\s*(.*)$/);
    if (w) {
      this.warns.push(w[2].slice(0, 300));
      if (this.warns.length > 20) this.warns.shift();
      this.changed();
    }
  }

  stop() {
    clearTimeout(this.idle);
    this.gen++;
    const p = this.proc;
    this.proc = null;
    this.ports = null;
    this.setPhase('off', { boot: 0, bootText: '' });
    if (!p) return Promise.resolve();
    this.emit('down');
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 3000);
      p.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      try {
        p.kill();
      } catch {
        resolve();
      }
    });
  }

  // Новые мосты или режим: Tor читает их только при запуске.
  async restartIfRunning() {
    if (!this.proc) return this.info();
    await this.stop();
    return this.start();
  }

  // Другой выход: SIGNAL NEWNYM по управляющему порту. Новые соединения пойдут по новым цепочкам.
  newIdentity() {
    if (!this.ready) return Promise.reject(err('tor_not_ready'));
    const cookie = fs.readFileSync(path.join(this.dir, 'data', 'control_auth_cookie')).toString('hex');
    return new Promise((resolve, reject) => {
      const sock = netTcp.connect(this.ports.control, '127.0.0.1');
      let got = '';
      const done = (e) => {
        clearTimeout(t);
        sock.destroy();
        if (e) reject(e);
        else {
          this.emit('newnym');
          resolve(true);
        }
      };
      const t = setTimeout(() => done(err('tor_failed')), 5000);
      sock.on('error', () => done(err('tor_failed')));
      sock.on('data', (d) => {
        got += d.toString('utf8');
        const lines = got.split('\r\n').filter(Boolean);
        if (lines.some((l) => /^5\d\d/.test(l))) return done(err('tor_failed'));
        if (lines.filter((l) => l.startsWith('250')).length >= 2) done();
      });
      sock.write(`AUTHENTICATE ${cookie}\r\nSIGNAL NEWNYM\r\n`);
    });
  }

  // ---------- задел для чата: свои запросы через Tor ----------

  apiSession() {
    if (!this.apiSes) this.apiSes = session.fromPartition('tw-tor-api');
    const rules = this.ports ? `socks5://127.0.0.1:${this.ports.socks}` : 'socks5://127.0.0.1:9';
    return this.apiSes.setProxy({ proxyRules: rules, proxyBypassRules: '<-loopback>' }).then(() => this.apiSes);
  }

  route() {
    return this.ready ? { socks: `socks5h://127.0.0.1:${this.ports.socks}`, http: `http://127.0.0.1:${this.ports.http}` } : null;
  }

  async fetch(url, opts) {
    if (!this.ready) throw err('tor_not_ready');
    const ses = await this.apiSession();
    return ses.fetch(url, opts);
  }
}

// tar.exe есть в Windows 10 (1803) и новее. Пути с ".." и абсолютные он не пишет.
function untarGz(file, dest) {
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const bin = process.platform === 'win32' && fs.existsSync(sys) ? sys : 'tar';
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['-xzf', file, '-C', dest], { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => reject(err('tor_unpack')));
    p.on('exit', (code) => (code === 0 ? resolve() : reject(err('tor_unpack'))));
  });
}

module.exports = { Tor, parseBridges, cleanBridge, MODES };
