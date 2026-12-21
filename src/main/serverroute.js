// Запасной путь к серверу студии через Tor.
//
// Обычно чат, файлы и звонки идут к серверу напрямую, через Cloudflare. Если Cloudflare
// закрыт (провайдер рвёт соединения или не пускает TLS), студия сама переходит на Tor:
// те же адреса, те же запросы, только соединение открывается через SOCKS-порт tor.exe
// (torlink.js). Сайт сервера видит выход Tor, Cloudflare пропускает его дальше в туннель.
//
// Когда переходить. Любая сетевая ошибка прямого запроса или WebSocket, не успевшего
// открыться, только повод проверить: GET /api/health напрямую. Не ответил, и сбои идут
// уже FAIL_FOR, значит прямой путь закрыт. Нет интернета вообще: Tor тоже не
// подключится, тогда через TOR_WAIT возвращаемся к прямому и пробуем Tor не раньше
// чем через RETRY_TOR.
//
// Когда возвращаться. Пока идём через Tor, раз в BACK_EVERY проверяем /api/health
// напрямую. Ответил: снова напрямую, Tor отпускаем (он остановится сам, если не нужен
// Tor-браузеру).
//
// Режим (настройка serverTor): auto, always (всегда через Tor), off (никогда).
// Tor не скачан: в auto ничего не делаем, только показываем в настройках, что прямой
// путь закрыт и Tor помог бы.

const { EventEmitter } = require('events');
const { torDispatcher } = require('./torlink');

const FAIL_FOR = 30 * 1000;
const PROBE_TIMEOUT = 10 * 1000;
const TOR_WAIT = 4 * 60 * 1000;
const RETRY_TOR = 5 * 60 * 1000;
const BACK_EVERY = 3 * 60 * 1000;
const TICK = 10 * 1000;
const MODES = ['auto', 'always', 'off'];

class ServerRoute extends EventEmitter {
  constructor({ tor, mode, base, timing }) {
    super();
    this.tor = tor;
    this.modeOf = mode; // () => 'auto' | 'always' | 'off'
    this.baseOf = base; // () => 'https://...' адрес сервера
    this.tm = { failFor: FAIL_FOR, probe: PROBE_TIMEOUT, torWait: TOR_WAIT, retryTor: RETRY_TOR, back: BACK_EVERY, tick: TICK, ...timing };
    this.via = 'direct'; // каким путём идут соединения сейчас
    this.want = false; // решили идти через Tor, ждём, пока он подключится
    this.failSince = 0; // первый сбой прямого пути после последнего успеха
    this.blocked = false; // проверка подтвердила: напрямую сервер не отвечает
    this.wantSince = 0;
    this.noTorUntil = 0;
    this.lastBack = 0;
    this.since = 0; // когда перешли на Tor
    this.probing = null;
    this.dispatcher = null;
    if (tor) {
      tor.on('ready', () => this.onTorReady());
      tor.on('down', () => this.changed());
      tor.on('state', () => this.changed());
    }
    this.timer = setInterval(() => this.tick(), this.tm.tick);
    if (this.timer.unref) this.timer.unref();
    // Сразу после запуска: в режиме always Tor нужен с первой секунды.
    setTimeout(() => this.tick(), 0);
  }

  mode() {
    const m = this.modeOf ? this.modeOf() : 'auto';
    return MODES.includes(m) ? m : 'auto';
  }

  torUsable() {
    return !!(this.tor && this.tor.supported() && this.tor.installed());
  }

  info() {
    return {
      mode: this.mode(),
      via: this.via,
      waiting: this.want && this.via !== 'tor',
      blocked: this.blocked,
      torInstalled: this.torUsable(),
      since: this.since,
      boot: this.tor ? this.tor.boot : 0,
    };
  }

  changed() {
    this.emit('state', this.info());
  }

  agent() {
    if (!this.dispatcher) this.dispatcher = torDispatcher(() => (this.tor && this.tor.ready ? this.tor.ports.socks : 0));
    return this.dispatcher;
  }

  // ---------- fetch и WebSocket для StudioClient и звонков ----------

  /** fetch с выбором пути. Ответ сервера (любой статус) считается успехом пути. */
  fetch(url, opts) {
    if (this.via === 'tor') return fetch(url, { ...opts, dispatcher: this.agent() });
    return fetch(url, opts).then(
      (res) => {
        this.directOk();
        return res;
      },
      (e) => {
        // Таймаут тоже сбой: при блокировке соединение чаще всего просто висит. Ложный
        // сбой (отменили запрос сами) ни на что не влияет: решение принимает проверка.
        this.directFail();
        throw e;
      }
    );
  }

  /** Конструктор WebSocket с выбором пути: new route.WebSocket(url). */
  get WebSocket() {
    if (!this.wsClass) {
      const route = this;
      this.wsClass = function RoutedWebSocket(url, protocols) {
        if (route.via === 'tor') return new WebSocket(url, { protocols: protocols || [], dispatcher: route.agent() });
        const ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
        let opened = false;
        ws.addEventListener('open', () => {
          opened = true;
          route.directOk();
        });
        ws.addEventListener('close', () => {
          if (!opened) route.directFail();
        });
        return ws;
      };
      Object.assign(this.wsClass, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    }
    return this.wsClass;
  }

  directOk() {
    this.failSince = 0;
    if (this.blocked) {
      this.blocked = false;
      this.changed();
    }
  }

  directFail() {
    if (!this.failSince) this.failSince = Date.now();
  }

  // ---------- решения ----------

  /** Ответил ли сервер напрямую. Нужен настоящий /api/health, а не страница-заглушка. */
  async probeDirect() {
    const base = this.baseOf();
    if (!base) return false;
    if (this.probing) return this.probing;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.tm.probe);
    this.probing = fetch(base + '/api/health', { signal: ctl.signal, redirect: 'error', headers: { Accept: 'application/json' } })
      .then(async (res) => {
        if (!res.ok) return false;
        const j = await res.json();
        return !!(j && typeof j.version === 'string');
      })
      .catch(() => false)
      .finally(() => {
        clearTimeout(t);
        this.probing = null;
      });
    return this.probing;
  }

  // Проверка идёт по таймеру и по кнопкам: два прохода сразу решали бы одно и то же дважды.
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.decide();
    } finally {
      this.ticking = false;
    }
  }

  async decide() {
    const mode = this.mode();
    const now = Date.now();
    if (mode === 'off' || !this.torUsable()) {
      if (this.via === 'tor' || this.want) this.useDirect();
      if (mode !== 'off' && this.failSince && now - this.failSince >= this.tm.failFor && !this.blocked) {
        // Tor не скачан, но покажем, что он бы помог.
        if (!(await this.probeDirect())) {
          this.blocked = true;
          this.changed();
        }
      }
      return;
    }
    if (mode === 'always') {
      if (!this.want) this.useTor();
      return;
    }
    // auto
    if (this.via === 'tor') {
      // tor.exe упал: поднимаем снова, не чаще раза в минуту.
      if (!this.tor.proc && !this.tor.starting && now - (this.restartAt || 0) >= 60000) {
        this.restartAt = now;
        this.tor.start().catch(() => {});
      }
      if (now - this.lastBack >= this.tm.back) {
        this.lastBack = now;
        if (await this.probeDirect()) {
          this.blocked = false;
          this.useDirect();
        }
      }
      return;
    }
    if (this.want) {
      // Tor так и не подключился: скорее всего интернета нет совсем. Отпускаем.
      if (now - this.wantSince >= this.tm.torWait) {
        this.noTorUntil = now + this.tm.retryTor;
        this.useDirect();
      }
      return;
    }
    if (!this.failSince || now - this.failSince < this.tm.failFor || now < this.noTorUntil) return;
    if (await this.probeDirect()) {
      this.directOk();
      return;
    }
    this.blocked = true;
    this.useTor();
  }

  useTor() {
    this.want = true;
    this.wantSince = Date.now();
    this.tor.want('server', true); // он же запускает tor.exe
    if (this.tor.ready) this.onTorReady();
    else this.changed();
  }

  onTorReady() {
    if (!this.want || this.via === 'tor') return;
    this.via = 'tor';
    this.since = Date.now();
    this.lastBack = Date.now();
    this.emit('switch', 'tor');
    this.changed();
  }

  useDirect() {
    const was = this.via;
    this.want = false;
    this.via = 'direct';
    this.since = 0;
    this.failSince = 0;
    if (this.tor) this.tor.want('server', false);
    if (was === 'tor') this.emit('switch', 'direct');
    this.changed();
  }

  /** Настройку поменяли: решить сразу, не ждать следующей проверки. */
  modeChanged() {
    if (this.mode() !== 'always' && this.want && !this.blocked) this.useDirect();
    this.tick();
  }

  /** Проверить прямой путь сейчас (кнопка в настройках). */
  async checkNow() {
    const ok = await this.probeDirect();
    if (ok) {
      this.blocked = false;
      if (this.mode() === 'auto' && this.via === 'tor') this.useDirect();
    } else if (this.mode() !== 'off') {
      this.blocked = true;
      if (this.mode() === 'auto' && this.torUsable() && !this.want) {
        this.noTorUntil = 0;
        this.useTor();
      }
    }
    this.changed();
    return { direct: ok, ...this.info() };
  }
}

module.exports = { ServerRoute, ROUTE_MODES: MODES };
