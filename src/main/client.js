// Связь с сервером tw-studio. Модуль не знает про Electron: fetch, WebSocket и
// хранилище токена передаются снаружи, поэтому его можно проверить обычным node.
//
// События (EventEmitter):
//   'event'  (ev)      любое сообщение сервера по WebSocket (msg, presence, user, ...)
//   'status' (status)  'offline' | 'connecting' | 'online'
//   'signedOut' ()     сервер не принял токен: нужно войти заново
//   'rulesRequired' () сначала нужно принять правила команды (ответ 451 или закрытие чата 4003)
//
// Плохой интернет (мобильный, в дороге):
//   - раз в 15 с клиент шлёт ping; если 45 с от сервера ничего нет, соединение
//     считается мёртвым и открывается заново, не дожидаясь, пока это заметит система;
//   - переподключение через 1, 2, 4, 8, 15 с и дальше каждые 15 с, пока статус 'reconnecting';
//   - сообщения чата ('send' с cid) встают в очередь и уходят, когда связь есть. Пока сервер
//     не подтвердил cid (событие ack), после каждого переподключения сообщение уходит снова,
//     а сервер по cid отбрасывает повторы. Если сервер отказал насовсем, приходит событие
//     {t:'unsent', cid, room, code}.
//   - очередь сохраняется через queueStore ({ load(): [obj], save([obj]) }), если он передан:
//     неотправленное переживает перезапуск приложения.
//
// Короткие соединения (hop.js, setHop): провайдер пропускает через соединение только
// limit байт. Тогда, получив 60% запаса, клиент открывает новое соединение с
// {rotate:true}, на его ready тихо переключается (наружу ready не уходит, сервер не шлёт
// sync), а старое ещё 2 с дослушивает. События, пришедшие по обоим, отбрасываются по
// тексту. Соединение замолчало (в любом режиме): 'frozen' (полученные байты) и
// переподключение.

const { EventEmitter } = require('events');

const SEND_TYPES = new Set(['send', 'edit', 'delete', 'read', 'typing', 'react']);

const PING_EVERY = 15000; // ping, чтобы и мы, и сервер видели живое соединение
const DEAD_AFTER = 45000; // столько тишины от сервера: соединение мёртвое
const OPEN_TIMEOUT = 20000; // от попытки подключения до ready
const PROBE_TIMEOUT = 8000; // проверка связи после сна или смены сети
const HOP_PING = 3000; // в режиме коротких соединений замёрзшее видно быстрее
const HOP_DEAD = 10000;
const HOP_SHARE = 0.6; // столько запаса тратим, потом открываем новое
const OLD_LINGER = 2000; // старое соединение после смены ещё слушаем
const DUP_WINDOW = 5000;
const RETRY_MAX = 15000;
const QUEUE_MAX = 100;
// Ошибки, после которых сообщение стоит отправить ещё раз чуть позже.
const RETRY_CODES = new Set(['rate_limited', 'server']);

class ServerError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/** Адрес сервера: https для всех, http только для своего компьютера. */
function normalizeServerUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return null;
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return u.origin;
}

class StudioClient extends EventEmitter {
  constructor({ fetchImpl, WebSocketImpl, tokenStore, queueStore, serverUrl, device, timing }) {
    super();
    this.fetch = fetchImpl;
    this.WebSocket = WebSocketImpl;
    this.tokens = tokenStore; // { load(): string|null, save(token), clear() }
    this.device = device || 'Twenty Words Studio';
    this.base = normalizeServerUrl(serverUrl);
    this.token = this.tokens.load();
    this.ws = null;
    this.status = 'offline';
    this.retry = 0;
    this.timer = null;
    this.wanted = false;
    this.lastSeen = 0; // когда сервер в последний раз что-то прислал
    this.beat = null;
    this.conn = 0; // номер соединения: сообщения из очереди уходят по разу на каждое
    this.queue = new Map(); // cid -> { obj, conn }
    this.queueStore = queueStore || null;
    this.hop = 0; // запас соединения в байтах, 0: обычный режим
    this.rx = 0; // получено по текущему соединению
    this.rot = null; // новое соединение, которое ещё не прислало ready
    this.rotAfter = 0; // смена не удалась: следующая попытка не раньше
    this.rotations = 0;
    this.seen = new Map(); // текст события -> соединение, пока живы два
    this.overlapUntil = 0;
    this.lastHello = null; // {t:'call',op:'hello'}: новому соединению повторяем
    if (this.queueStore && this.token) {
      for (const obj of this.queueStore.load() || []) if (obj && obj.t === 'send' && obj.cid) this.queue.set(obj.cid, { obj, conn: 0 });
    }
    // Паузы можно укоротить в проверках, в приложении всегда значения по умолчанию.
    this.tm = { ping: PING_EVERY, dead: DEAD_AFTER, open: OPEN_TIMEOUT, probe: PROBE_TIMEOUT, retryMax: RETRY_MAX, beat: 5000, ...timing };
  }

  setServer(url) {
    const base = normalizeServerUrl(url);
    if (!base) throw new ServerError('bad_server_url');
    if (base !== this.base) {
      this.disconnect();
      this.base = base;
      this.forget();
    }
    return base;
  }

  get signedIn() {
    return !!this.token;
  }

  forget() {
    this.token = null;
    this.tokens.clear();
    this.queue.clear();
    this.saveQueue();
  }

  saveQueue() {
    if (!this.queueStore) return;
    try {
      this.queueStore.save([...this.queue.values()].map((q) => q.obj));
    } catch {
      /* диск недоступен: очередь живёт в памяти */
    }
  }

  /**
   * raw: тело как есть (Buffer), тогда type задаёт Content-Type. extra: свои заголовки.
   */
  async request(method, path, body, { auth = true, timeout = 15000, raw: rawBody, type, extra } = {}) {
    if (!this.base) throw new ServerError('bad_server_url');
    const headers = { Accept: 'application/json', ...extra };
    if (rawBody !== undefined) headers['Content-Type'] = type || 'application/octet-stream';
    else if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      if (!this.token) throw new ServerError('unauthorized', 401);
      headers.Authorization = 'Bearer ' + this.token;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await this.fetch(this.base + path, {
        method,
        headers,
        body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
        redirect: 'error',
      });
    } catch (err) {
      throw new ServerError(err.name === 'AbortError' ? 'timeout' : 'network');
    } finally {
      clearTimeout(t);
    }
    let raw;
    try {
      raw = await res.text();
    } catch {
      // Заголовки пришли, а тело оборвалось ("terminated"): это обрыв связи, не ответ сервера.
      throw new ServerError('network');
    }
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      /* не JSON */
    }
    if (!res.ok) {
      const code = (data && data.error) || 'http_' + res.status;
      if (res.status === 401 && auth) this.signOutLocal();
      if (res.status === 451) this.emit('rulesRequired');
      const err = new ServerError(code, res.status);
      if (data && Number.isInteger(data.item)) err.item = data.item; // номер вложения отчёта с ошибкой
      throw err;
    }
    return data;
  }

  /** GET картинки или другого файла: Buffer и тип. */
  async fetchBytes(path, { timeout = 30000 } = {}) {
    if (!this.base) throw new ServerError('bad_server_url');
    if (!this.token) throw new ServerError('unauthorized', 401);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await this.fetch(this.base + path, { headers: { Authorization: 'Bearer ' + this.token }, signal: ctrl.signal, redirect: 'error' });
      if (!res.ok) {
        let data = null;
        try {
          data = await res.json();
        } catch {
          /* пусто */
        }
        if (res.status === 401) this.signOutLocal();
        if (res.status === 451) this.emit('rulesRequired');
        throw new ServerError((data && data.error) || 'http_' + res.status, res.status);
      }
      return { bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || '' };
    } catch (err) {
      if (err instanceof ServerError) throw err;
      throw new ServerError(err.name === 'AbortError' ? 'timeout' : 'network');
    } finally {
      clearTimeout(t);
    }
  }

  /**
   * POST с ответом потоком NDJSON: каждая строка JSON уходит в onEvent.
   * Если stall мс не пришло ни строчки, поток считается оборванным. Обрыв связи
   * (в том числе "terminated" посреди ответа) приходит как ServerError 'network' или
   * 'stalled', а отмена через signal как AbortError.
   */
  async stream(path, body, onEvent, signal, { stall = 45000 } = {}) {
    if (!this.base) throw new ServerError('bad_server_url');
    if (!this.token) throw new ServerError('unauthorized', 401);
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    let stalled = false;
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        ctrl.abort();
      }, stall);
    };
    const lost = (err) => {
      if (err instanceof ServerError) return err;
      if (signal && signal.aborted) {
        const e = new Error('aborted');
        e.name = 'AbortError';
        return e;
      }
      return new ServerError(stalled ? 'stalled' : 'network');
    };
    arm();
    try {
      let res;
      try {
        res = await this.fetch(this.base + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson', Authorization: 'Bearer ' + this.token },
          body: JSON.stringify(body),
          signal: ctrl.signal,
          redirect: 'error',
        });
      } catch (err) {
        throw lost(err);
      }
      if (!res.ok) {
        let data = null;
        try {
          data = await res.json();
        } catch {
          /* пусто */
        }
        if (res.status === 401) this.signOutLocal();
        if (res.status === 451) this.emit('rulesRequired');
        throw new ServerError((data && data.error) || 'http_' + res.status, res.status);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (err) {
          throw lost(err);
        }
        if (chunk.done) break;
        arm();
        buf += dec.decode(chunk.value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          try {
            onEvent(JSON.parse(line));
          } catch {
            /* битая строка */
          }
        }
      }
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  signOutLocal() {
    const had = !!this.token;
    this.disconnect();
    this.forget();
    if (had) this.emit('signedOut');
  }

  async login(login, password) {
    const r = await this.request('POST', '/api/login', { login, password, device: this.device }, { auth: false });
    this.token = r.token;
    this.tokens.save(r.token);
    return r.user;
  }

  async register(code, login, name, password) {
    const body = { code, password, device: this.device };
    if (login) body.login = login;
    if (name) body.name = name;
    const r = await this.request('POST', '/api/register', body, { auth: false });
    this.token = r.token;
    this.tokens.save(r.token);
    return r.user;
  }

  /** Новый пароль по коду из письма ("Забыли пароль?"). Сервер сразу выдаёт сессию. */
  async resetByMail(login, code, password) {
    const r = await this.request('POST', '/api/password/reset', { login, code, password, device: this.device }, { auth: false });
    this.token = r.token;
    this.tokens.save(r.token);
    return r.user;
  }

  async logout() {
    try {
      if (this.token) await this.request('POST', '/api/logout', {});
    } catch {
      /* всё равно выходим локально */
    }
    this.disconnect();
    this.forget();
  }

  // ---------- WebSocket ----------

  setStatus(s) {
    if (this.status !== s) {
      this.status = s;
      this.emit('status', s);
    }
  }

  connect() {
    this.wanted = true;
    if (!this.token || !this.base || this.ws) return;
    clearTimeout(this.timer);
    this.setStatus(this.retry ? 'reconnecting' : 'connecting');
    const url = this.base.replace(/^http/, 'ws') + '/api/ws';
    let ws;
    try {
      ws = new this.WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.lastSeen = Date.now();
    // Через плохую сеть соединение может зависнуть ещё до ready: тогда пробуем заново.
    this.timer = setTimeout(() => {
      if (this.ws === ws && this.status !== 'online') this.drop();
    }, this.tm.open);
    this.rx = 0;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token: this.token }));
    this.attach(ws);
  }

  attach(ws) {
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.lastSeen = Date.now();
      this.rx += typeof e.data === 'string' ? Buffer.byteLength(e.data) : e.data.byteLength || 0;
      if (this.isDup(ws, e.data)) return;
      let ev;
      try {
        ev = JSON.parse(e.data);
      } catch {
        return;
      }
      this.onServerEvent(ev);
      if (this.hop && !this.rot && this.ws === ws && this.status === 'online' && this.rx >= this.hop * HOP_SHARE && Date.now() >= this.rotAfter) this.rotate();
    };
    ws.onerror = () => {};
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopBeat();
      this.cancelRotate();
      if (e.code === 4003) {
        // Чат закрыт до согласия с правилами. Снова подключит приложение после согласия.
        clearTimeout(this.timer);
        this.setStatus('offline');
        this.emit('rulesRequired');
        return;
      }
      if (e.code === 1008) {
        // Сервер не принял токен: вход закрыт, заблокирован или удалён.
        clearTimeout(this.timer);
        this.setStatus('offline');
        this.signOutLocal();
        return;
      }
      this.scheduleReconnect();
    };
  }

  /** Событие уже пришло по другому соединению (пока их два). */
  isDup(ws, raw) {
    if (!this.rot && Date.now() >= this.overlapUntil) {
      if (this.seen.size) this.seen.clear();
      return false;
    }
    if (typeof raw !== 'string') return false;
    const prev = this.seen.get(raw);
    if (prev && prev !== ws) {
      this.seen.delete(raw);
      return true;
    }
    this.seen.set(raw, ws);
    return false;
  }

  /** Короткие соединения: limit байт на соединение, 0 выключить. */
  setHop(limit) {
    const v = limit > 0 ? Math.floor(limit) : 0;
    if (v === this.hop) return;
    this.hop = v;
    if (!v) this.cancelRotate();
    if (this.ws && this.status === 'online') this.startBeat();
  }

  /** Открыть новое соединение, пока старое живо. */
  rotate() {
    if (!this.base || !this.token) return;
    let ws;
    try {
      ws = new this.WebSocket(this.base.replace(/^http/, 'ws') + '/api/ws');
    } catch {
      this.rotAfter = Date.now() + 3000;
      return;
    }
    const rot = { ws, rx: 0 };
    this.rot = rot;
    rot.timer = setTimeout(() => this.cancelRotate(rot), this.tm.open);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token: this.token, rotate: true }));
    ws.onmessage = (e) => {
      if (this.rot !== rot) return;
      rot.rx += typeof e.data === 'string' ? Buffer.byteLength(e.data) : e.data.byteLength || 0;
      let ev;
      try {
        ev = JSON.parse(e.data);
      } catch {
        return;
      }
      if (ev.t === 'ready') this.swap(rot);
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (this.rot === rot) this.cancelRotate(rot);
    };
  }

  cancelRotate(rot = this.rot) {
    if (!rot || this.rot !== rot) return;
    this.rot = null;
    clearTimeout(rot.timer);
    rot.ws.onopen = rot.ws.onmessage = rot.ws.onclose = null;
    try {
      rot.ws.close();
    } catch {
      /* уже закрыт */
    }
    this.rotAfter = Date.now() + 3000;
  }

  swap(rot) {
    clearTimeout(rot.timer);
    this.rot = null;
    const old = this.ws;
    this.ws = rot.ws;
    this.rx = rot.rx;
    this.lastSeen = Date.now();
    this.rotations++;
    this.overlapUntil = Date.now() + DUP_WINDOW;
    this.attach(rot.ws);
    if (this.lastHello) this.raw(this.lastHello);
    this.startBeat();
    // Сервер мог отправить что-то по старому до того, как узнал про новое.
    if (old) {
      old.onclose = null;
      old.onmessage = (e) => {
        if (this.isDup(old, e.data)) return;
        let ev;
        try {
          ev = JSON.parse(e.data);
        } catch {
          return;
        }
        if (ev.t !== 'pong' && ev.t !== 'ready') this.onServerEvent(ev);
      };
      setTimeout(() => {
        old.onmessage = null;
        try {
          old.close(1000);
        } catch {
          /* уже закрыт */
        }
      }, OLD_LINGER);
    }
    // Неподтверждённое из очереди уходит ещё раз: сервер отбросит повторы по cid.
    this.conn++;
    this.flush();
  }

  onServerEvent(ev) {
    switch (ev.t) {
      case 'pong':
        return; // нужен только для lastSeen
      case 'ready':
        this.me = ev.me && ev.me.id;
        clearTimeout(this.timer);
        this.retry = 0;
        this.conn++;
        this.setStatus('online');
        this.startBeat();
        this.emit('event', ev);
        this.flush();
        return;
      case 'ack':
        if (this.queue.delete(ev.cid)) this.saveQueue();
        break;
      case 'msg':
        if (ev.m && ev.m.cid && ev.m.user === this.me && this.queue.delete(ev.m.cid)) this.saveQueue();
        break;
      case 'error': {
        const q = ev.ref && this.queue.get(ev.ref);
        if (!q) break;
        if (RETRY_CODES.has(ev.code)) {
          // Сервер занят или просит подождать: отправим ещё раз через несколько секунд.
          q.conn = -1;
          setTimeout(() => this.flush(), 3000 + Math.floor(Math.random() * 2000));
          return;
        }
        this.queue.delete(ev.ref);
        this.saveQueue();
        this.emit('event', { t: 'unsent', cid: ev.ref, room: q.obj.room, code: ev.code, until: ev.until });
        return;
      }
    }
    this.emit('event', ev);
  }

  startBeat() {
    this.stopBeat();
    let lastPing = Date.now();
    const hop = !!this.hop;
    const dead = hop ? Math.min(this.tm.dead, HOP_DEAD) : this.tm.dead;
    const ping = hop ? Math.min(this.tm.ping, HOP_PING) : this.tm.ping;
    this.beat = setInterval(
      () => {
        const ws = this.ws;
        if (!ws || this.status !== 'online') return;
        const now = Date.now();
        if (now - this.lastSeen > dead) {
          this.emit('frozen', this.rx);
          this.drop();
          return;
        }
        if (now - lastPing >= ping) {
          lastPing = now;
          this.raw({ t: 'ping' });
        }
      },
      hop ? Math.min(this.tm.beat, 1000) : this.tm.beat,
    );
  }

  stopBeat() {
    clearInterval(this.beat);
    this.beat = null;
  }

  /** Бросить текущее соединение (оно мёртвое или зависло) и подключиться заново. */
  drop() {
    const ws = this.ws;
    this.ws = null;
    this.stopBeat();
    this.cancelRotate();
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = null;
      try {
        ws.close();
      } catch {
        /* уже закрыт */
      }
    }
    this.scheduleReconnect();
  }

  /**
   * Сеть могла смениться (сон, другая вышка, Wi-Fi): если связи нет, подключиться сразу,
   * без ожидания паузы; если есть, проверить её пингом.
   */
  nudge() {
    if (!this.wanted || !this.token) return;
    if (!this.ws) {
      clearTimeout(this.timer);
      this.retry = Math.min(this.retry, 1);
      this.connect();
      return;
    }
    if (this.status !== 'online') return;
    const ws = this.ws;
    const asked = Date.now();
    this.raw({ t: 'ping' });
    setTimeout(() => {
      if (this.ws === ws && this.lastSeen < asked) this.drop();
    }, this.tm.probe);
  }

  scheduleReconnect() {
    this.ws = null;
    this.stopBeat();
    this.cancelRotate();
    clearTimeout(this.timer);
    if (!this.wanted || !this.token) {
      this.setStatus('offline');
      return;
    }
    this.setStatus('reconnecting');
    const delay = Math.min(this.tm.retryMax, 1000 * 2 ** this.retry++) + Math.floor(Math.random() * 500);
    this.timer = setTimeout(() => this.connect(), delay);
  }

  disconnect() {
    this.wanted = false;
    clearTimeout(this.timer);
    this.stopBeat();
    this.cancelRotate();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(1000);
      } catch {
        /* уже закрыт */
      }
    }
    this.retry = 0;
    this.setStatus('offline');
  }

  raw(obj) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  /** Отправить из очереди всё, что ещё не уходило по текущему соединению. */
  flush() {
    if (this.status !== 'online') return;
    for (const q of this.queue.values()) {
      if (q.conn === this.conn) continue;
      if (!this.raw(q.obj)) return;
      q.conn = this.conn;
    }
  }

  /** Сообщения, которые ждут подтверждения сервера (для показа "отправляется"). */
  pending() {
    return [...this.queue.values()].map((q) => q.obj);
  }

  /**
   * Убрать сообщение из очереди (человек нажал "убрать" у неотправленного).
   * Раньше называлось drop(cid) и затирало drop() выше: мёртвое соединение тогда
   * не переподключалось само, пока система не заметит обрыв.
   */
  unqueue(cid) {
    if (this.queue.delete(cid)) this.saveQueue();
  }

  /** Сигналы звонка: только сразу, без очереди (через минуту они уже никому не нужны). */
  sendCall(obj) {
    if (!obj || obj.t !== 'call') return false;
    if (obj.op === 'hello') this.lastHello = obj;
    if (this.status !== 'online') return false;
    return this.raw(obj);
  }

  /**
   * Отправка в чат. Новое сообщение ('send' с cid) ставится в очередь и уйдёт, когда будет
   * связь: тогда ответ true, даже если сейчас её нет. Остальное (правка, прочитано, печатает)
   * уходит только сразу: false, если нет связи.
   */
  send(obj) {
    if (!obj || !SEND_TYPES.has(obj.t)) return false;
    if (obj.t === 'send' && obj.cid) {
      if (!this.queue.has(obj.cid)) {
        if (this.queue.size >= QUEUE_MAX) return false;
        this.queue.set(obj.cid, { obj, conn: 0 });
        this.saveQueue();
      }
      this.flush();
      if (this.status !== 'online') this.nudge();
      return true;
    }
    if (this.status !== 'online') return false;
    return this.raw(obj);
  }
}

module.exports = { StudioClient, ServerError, normalizeServerUrl };
