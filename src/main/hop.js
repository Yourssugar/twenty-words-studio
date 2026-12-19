// Обход замедления Cloudflare в России ("короткие соединения").
//
// С лета 2025 года многие российские провайдеры, особенно мобильные, пропускают через
// каждое соединение с Cloudflare только первые ~16 КБ, потом оно замирает без ошибки.
// Чат и мост звонка в таком режиме меняют соединение заранее, пока запас не кончился
// (client.js, turnbridge.js). Здесь проверка: скачать 64 КБ новым соединением и
// посмотреть, на скольких байтах поток встал.
//
// Настройка callHop: 'auto' (по проверке), 'on' (всегда), 'off'.

const http = require('http');
const https = require('https');

const PROBE_SIZE = 64 * 1024;
const LIMIT_MIN = 4 * 1024;
const LIMIT_MAX = 48 * 1024;
const LIMIT_DEFAULT = 12 * 1024; // "всегда", а проверка замедления не нашла

/**
 * Скачать /api/hop/probe отдельным соединением (agent: false: общий пул fetch мог
 * отдать уже замёрзшее). Ответ { bytes, stalled, ms } или { error }.
 */
function probe(base, token, { stall = 3000, timeout = 15000 } = {}) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(base + '/api/hop/probe');
    } catch {
      resolve({ error: 'bad_url' });
      return;
    }
    const lib = url.protocol === 'https:' ? https : http;
    const started = Date.now();
    let bytes = 0;
    let done = false;
    let stallTimer = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(stallTimer);
      clearTimeout(all);
      req.destroy();
      resolve({ ...r, ms: Date.now() - started });
    };
    const arm = (ms = stall) => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => finish(bytes ? { bytes, stalled: true } : { error: 'timeout' }), ms);
    };
    const all = setTimeout(() => finish(bytes ? { bytes, stalled: true } : { error: 'timeout' }), timeout);
    const req = lib.get(url, { agent: false, headers: { Authorization: 'Bearer ' + token, 'Cache-Control': 'no-store' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        finish({ error: 'http_' + res.statusCode });
        return;
      }
      arm();
      res.on('data', (b) => {
        bytes += b.length;
        arm();
        if (bytes >= PROBE_SIZE) finish({ bytes, stalled: false });
      });
      res.on('end', () => finish({ bytes, stalled: bytes < PROBE_SIZE }));
      res.on('error', () => finish(bytes ? { bytes, stalled: true } : { error: 'network' }));
    });
    req.on('error', () => finish({ error: 'network' }));
    // До заголовков: соединение и TLS на мобильном бывают долгими.
    arm(10000);
  });
}

class HopState {
  constructor({ mode = 'auto', onChange } = {}) {
    this.mode = mode;
    this.onChange = onChange || (() => {});
    this.result = null; // последняя проверка
    this.at = 0;
    this.limit = 0; // запас соединения в байтах, 0: короткие соединения не нужны
    this.probing = null;
  }

  setMode(mode) {
    this.mode = ['auto', 'on', 'off'].includes(mode) ? mode : 'auto';
    this.update();
  }

  /** Байт на соединение или 0, если режим выключен. */
  get budget() {
    return this.limit;
  }

  update() {
    let limit = 0;
    const r = this.result;
    const measured = r && r.stalled && r.bytes ? Math.max(LIMIT_MIN, Math.min(LIMIT_MAX, r.bytes)) : 0;
    if (this.mode === 'on') limit = measured || this.limit || LIMIT_DEFAULT;
    else if (this.mode === 'auto') limit = measured;
    if (this.frozenAt && limit) limit = Math.min(limit, this.frozenAt);
    if (this.mode === 'off') limit = 0;
    const changed = limit !== this.limit;
    this.limit = limit;
    if (changed) this.onChange(this.info());
  }

  /** Соединение замёрзло на at байтах: дальше меняем раньше. */
  frozen(at) {
    if (!this.limit || !(at > 0)) return;
    const v = Math.max(LIMIT_MIN, Math.floor(at * 0.9));
    if (this.frozenAt && this.frozenAt <= v) return;
    this.frozenAt = v;
    this.update();
  }

  /** Проверить, если давно не проверяли. maxAge 0: проверить сейчас. */
  check(base, token, maxAge = 20 * 60 * 1000) {
    if (!base || !token) return Promise.resolve(this.info());
    if (this.probing) return this.probing;
    if (this.result && Date.now() - this.at < maxAge) return Promise.resolve(this.info());
    this.probing = probe(base, token).then((r) => {
      this.probing = null;
      if (!r.error) {
        this.result = r;
        this.at = Date.now();
        this.frozenAt = 0;
      } else if (!this.result) {
        this.lastError = r.error;
      }
      this.update();
      this.onChange(this.info());
      return this.info();
    });
    return this.probing;
  }

  info() {
    const r = this.result;
    return {
      mode: this.mode,
      limit: this.limit,
      checked: r ? this.at : 0,
      bytes: r ? r.bytes : 0,
      throttled: !!(r && r.stalled),
      ms: r ? r.ms : 0,
      error: r ? '' : this.lastError || '',
    };
  }
}

module.exports = { probe, HopState, PROBE_SIZE, LIMIT_MIN };
