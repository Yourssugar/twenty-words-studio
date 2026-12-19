// Мост для звонков. WebRTC в окне подключается к coturn как к обычному TURN-серверу
// по TCP на 127.0.0.1:<порт>, а этот модуль перекладывает байты в WebSocket
// /api/calls/turn на сервере, тот дальше в coturn. Так звук через сервер идёт тем же
// путём, что и чат (Cloudflare Tunnel), и на домашнем роутере ничего открывать не нужно.
//
// Порт открыт только на время звонка и только для этого компьютера. Сервер пускает
// в мост, только пока у человека идёт звонок, а coturn ещё и проверяет временный пароль.
// Модуль не знает про Electron: его можно проверить обычным node.
//
// Короткие соединения (hop(): запас байт на соединение, hop.js). Мост тогда идёт по
// цепочке WebSocket: новое открывается заранее, сервер держит соединение с coturn и
// по смещениям докачивает то, что не дошло (протокол в hop.go на сервере). Если
// соединение замёрзло раньше, чем его сменили, через ~2.5 с открывается следующее.

const net = require('net');

const PENDING_MAX = 256 * 1024; // пока WebSocket открывается, копим не больше этого
const BUFFERED_MAX = 2 * 1024 * 1024; // столько не ушло в сеть: соединение мёртвое
const HOP_FRAME = 4096;
const HOP_NEXT = 0.5; // столько запаса потрачено: открываем следующее
const HOP_QUIET = 1000; // ничего не пришло: спросить сервер {"p":1}
const HOP_FROZEN = 2500; // ничего не пришло и на вопрос: соединение замёрзло
const HOP_HELLO = 8000; // новое соединение не ответило: пробуем ещё
const HOP_GIVEUP = 18000; // без связи с мостом столько: сервер его уже закрыл (20 с)
const HOP_UNACKED = 1024 * 1024;

function frame(off, body) {
  const b = Buffer.allocUnsafe(8 + body.length);
  b.writeBigUInt64BE(BigInt(off), 0);
  body.copy(b, 8);
  return b;
}

class TurnBridge {
  /** wsUrl(): адрес wss://.../api/calls/turn, token(): токен входа. */
  constructor({ WebSocketImpl, wsUrl, token, hop, onFrozen }) {
    this.WebSocket = WebSocketImpl;
    this.hop = hop || (() => 0);
    this.onFrozen = onFrozen || (() => {});
    this.wsUrl = wsUrl;
    this.token = token;
    this.server = null;
    this.port = 0;
    this.socks = new Set();
    this.starting = null;
    this.stats = TurnBridge.emptyStats();
  }

  // Для отчёта "почему не соединилось" (настройки, карточка "Звонки"). Живёт до
  // следующего звонка: stop() его не сбрасывает.
  static emptyStats() {
    return { conns: 0, wsOpen: 0, wsErrors: 0, closes: [], up: 0, down: 0, lastError: '', hop: 0, hops: 0, frozen: 0, resent: 0 };
  }

  /** Запустить (если ещё не запущен) и вернуть порт. */
  start() {
    if (this.server && this.port) return Promise.resolve(this.port);
    if (this.starting) return this.starting;
    this.stats = TurnBridge.emptyStats();
    this.starting = new Promise((resolve, reject) => {
      const srv = net.createServer((sock) => this.pipe(sock));
      srv.on('error', (err) => {
        this.starting = null;
        reject(err);
      });
      srv.listen(0, '127.0.0.1', () => {
        this.server = srv;
        this.port = srv.address().port;
        this.starting = null;
        resolve(this.port);
      });
    });
    return this.starting;
  }

  stop() {
    if (this.server) this.server.close();
    this.server = null;
    this.port = 0;
    for (const s of this.socks) s.destroy();
    this.socks.clear();
  }

  pipe(sock) {
    // Подключаться может только этот компьютер, но проверим ещё раз.
    if (!['127.0.0.1', '::ffff:127.0.0.1'].includes(sock.remoteAddress)) {
      sock.destroy();
      return;
    }
    this.socks.add(sock);
    sock.setNoDelay(true);
    const st = this.stats;
    st.conns++;
    const budget = this.hop();
    if (budget > 0) {
      st.hop = budget;
      this.hopPipe(sock, budget);
      return;
    }
    let ws;
    try {
      ws = new this.WebSocket(this.wsUrl());
    } catch (err) {
      st.lastError = String((err && err.message) || err).slice(0, 200);
      sock.destroy();
      return;
    }
    ws.binaryType = 'arraybuffer';
    let open = false;
    let pending = [];
    let pendingBytes = 0;
    const close = () => {
      try {
        ws.close();
      } catch {
        /* уже закрыт */
      }
      sock.destroy();
    };
    ws.onopen = () => {
      st.wsOpen++;
      ws.send(JSON.stringify({ t: 'auth', token: this.token() }));
      open = true;
      for (const b of pending) ws.send(b);
      pending = [];
      pendingBytes = 0;
    };
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') return;
      st.down += e.data.byteLength;
      sock.write(Buffer.from(e.data));
    };
    ws.onerror = (e) => {
      st.wsErrors++;
      const msg = e && (e.message || (e.error && e.error.message));
      if (msg) st.lastError = String(msg).slice(0, 200);
    };
    ws.onclose = (e) => {
      if (st.closes.length < 10) st.closes.push(`${e.code}${e.reason ? ' ' + String(e.reason).slice(0, 60) : ''}`);
      sock.destroy();
    };
    sock.on('data', (b) => {
      if (!open) {
        pendingBytes += b.length;
        if (pendingBytes > PENDING_MAX) return close();
        pending.push(b);
        return;
      }
      if (ws.bufferedAmount > BUFFERED_MAX) {
        st.lastError = 'buffered';
        return close();
      }
      st.up += b.length;
      ws.send(b);
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      this.socks.delete(sock);
      close();
    });
  }
}

TurnBridge.prototype.hopPipe = function hopPipe(sock, budget) {
  const st = this.stats;
  let sid = '';
  let recv = 0; // от сервера получено столько байт потока
  let sent = []; // отправлено, но сервер ещё не подтвердил: [{off, b}]
  let total = 0; // от Chromium всего байт
  let cur = null; // соединение, через которое идёт поток
  let next = null; // открывается на смену
  let alone = 0; // с какого момента нет рабочего соединения
  let done = false;
  let lastAck = 0;
  let ackedVal = 0;

  const finish = (why) => {
    if (done) return;
    done = true;
    if (why) st.lastError = why;
    clearInterval(watch);
    for (const c of [cur, next]) {
      if (!c) continue;
      if (c.ready && why === '') c.send(JSON.stringify({ t: 'bye' }));
      c.close();
    }
    cur = next = null;
    sock.destroy();
  };

  const open = () => {
    let ws;
    try {
      ws = new this.WebSocket(this.wsUrl());
    } catch (err) {
      st.lastError = String((err && err.message) || err).slice(0, 200);
      return null;
    }
    ws.binaryType = 'arraybuffer';
    const c = {
      ws,
      ready: false,
      rx: 0,
      tx: 0,
      at: Date.now(),
      lastRx: Date.now(),
      asked: 0,
      send(b) {
        if (ws.readyState !== 1) return;
        this.tx += typeof b === 'string' ? Buffer.byteLength(b) : b.length;
        ws.send(b);
      },
      close() {
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        try {
          ws.close();
        } catch {
          /* уже закрыт */
        }
      },
    };
    ws.onopen = () => {
      st.wsOpen++;
      c.send(JSON.stringify({ t: 'auth', token: this.token(), hop: sid ? { sid, recv } : {} }));
    };
    ws.onerror = (e) => {
      st.wsErrors++;
      const msg = e && (e.message || (e.error && e.error.message));
      if (msg) st.lastError = String(msg).slice(0, 200);
    };
    ws.onclose = (e) => {
      if (st.closes.length < 10) st.closes.push(`${e.code}${e.reason ? ' ' + String(e.reason).slice(0, 60) : ''}`);
      if (e.code === 4004 || e.code === 1008) return finish('hop ' + e.code);
      if (c === next) next = null;
      if (c === cur) {
        cur = null;
        if (!alone) alone = Date.now();
        if (!next) next = open();
      }
    };
    ws.onmessage = (e) => {
      const n = typeof e.data === 'string' ? Buffer.byteLength(e.data) : e.data.byteLength;
      c.rx += n;
      c.lastRx = Date.now();
      c.asked = 0;
      if (typeof e.data === 'string') {
        let m;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        if (m.t === 'hop') return hello(c, m);
        if (m.t === 'end') return finish('end');
        if (typeof m.a === 'number') acked(m.a);
        return;
      }
      if (c !== cur) return;
      const b = Buffer.from(e.data);
      if (b.length < 8) return;
      const off = Number(b.readBigUInt64BE(0));
      const body = b.subarray(8);
      if (off <= recv && off + body.length > recv) {
        const tail = body.subarray(recv - off);
        recv += tail.length;
        st.down += tail.length;
        sock.write(tail);
      }
      used(c);
    };
    return c;
  };

  // Сервер подтвердил n байт: из буфера на повтор их можно убрать.
  const acked = (n) => {
    while (sent.length && sent[0].off + sent[0].b.length <= n) sent.shift();
  };

  const hello = (c, m) => {
    if (sid && m.sid !== sid) return finish('hop sid');
    sid = m.sid;
    acked(m.recv);
    const old = cur;
    cur = c;
    c.ready = true;
    if (c === next) next = null;
    if (old && old !== c) old.close();
    if (alone) alone = 0;
    // Всё, что сервер не получил, шлём заново по новому соединению.
    for (const s of sent) {
      if (s.off + s.b.length <= m.recv) continue;
      const b = s.off < m.recv ? s.b.subarray(m.recv - s.off) : s.b;
      const off = Math.max(s.off, m.recv);
      if (old) st.resent += b.length;
      c.send(frame(off, b));
    }
    if (old) st.hops++;
  };

  // Запас текущего соединения: на половине открываем следующее.
  const used = (c) => {
    // Запас мог уменьшиться посреди звонка (соединение замёрзло раньше): берём свежий.
    const now = this.hop();
    if (now > 0 && now !== budget) budget = st.hop = now;
    if (c === cur && !next && Math.max(c.rx, c.tx) >= budget * HOP_NEXT) next = open();
  };

  const watch = setInterval(() => {
    const now = Date.now();
    if (cur && cur.ready) {
      const quiet = now - cur.lastRx;
      if (quiet >= HOP_FROZEN && cur.asked) {
        // Замёрзло раньше, чем мы его сменили: запас меньше, чем думали.
        st.frozen++;
        // Совсем рано замёрзшее похоже на плохую связь, а не на предел: запас не трогаем.
        if (cur.rx >= budget * 0.3) this.onFrozen(cur.rx);
        cur.close();
        cur = null;
        if (!alone) alone = now;
        if (!next) next = open();
      } else if (quiet >= HOP_QUIET && !cur.asked) {
        cur.asked = now;
        cur.send(JSON.stringify({ p: 1 }));
      } else if (now - lastAck >= 1000 && ackedVal !== recv) {
        lastAck = now;
        ackedVal = recv;
        cur.send(JSON.stringify({ a: recv }));
      }
    }
    if (next && !next.ready && now - next.at > HOP_HELLO) {
      next.close();
      next = open();
    }
    if (!cur && !next) next = open();
    if (alone && now - alone > HOP_GIVEUP) finish('hop timeout');
  }, 250);

  next = open();
  if (!next) {
    finish('hop open');
    return;
  }
  alone = Date.now();

  sock.on('data', (b) => {
    if (done) return;
    for (let i = 0; i < b.length; i += HOP_FRAME) {
      const part = Buffer.from(b.subarray(i, i + HOP_FRAME));
      sent.push({ off: total, b: part });
      if (cur && cur.ready) {
        if (cur.ws.bufferedAmount > BUFFERED_MAX) return finish('buffered');
        cur.send(frame(total, part));
        used(cur);
      }
      total += part.length;
    }
    st.up += b.length;
    if (total - (sent.length ? sent[0].off : total) > HOP_UNACKED) finish('unacked');
  });
  sock.on('error', () => {});
  sock.on('close', () => {
    this.socks.delete(sock);
    finish('');
  });
};

module.exports = { TurnBridge };
