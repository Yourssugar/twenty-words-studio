// Мост для звонков. WebRTC в окне подключается к coturn как к обычному TURN-серверу
// по TCP на 127.0.0.1:<порт>, а этот модуль перекладывает байты в WebSocket
// /api/calls/turn на сервере, тот дальше в coturn. Так звук через сервер идёт тем же
// путём, что и чат (Cloudflare Tunnel), и на домашнем роутере ничего открывать не нужно.
//
// Порт открыт только на время звонка и только для этого компьютера. Сервер пускает
// в мост, только пока у человека идёт звонок, а coturn ещё и проверяет временный пароль.
// Модуль не знает про Electron: его можно проверить обычным node.

const net = require('net');

const PENDING_MAX = 256 * 1024; // пока WebSocket открывается, копим не больше этого
const BUFFERED_MAX = 2 * 1024 * 1024; // столько не ушло в сеть: соединение мёртвое

class TurnBridge {
  /** wsUrl(): адрес wss://.../api/calls/turn, token(): токен входа. */
  constructor({ WebSocketImpl, wsUrl, token }) {
    this.WebSocket = WebSocketImpl;
    this.wsUrl = wsUrl;
    this.token = token;
    this.server = null;
    this.port = 0;
    this.socks = new Set();
    this.starting = null;
  }

  /** Запустить (если ещё не запущен) и вернуть порт. */
  start() {
    if (this.server && this.port) return Promise.resolve(this.port);
    if (this.starting) return this.starting;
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
    let ws;
    try {
      ws = new this.WebSocket(this.wsUrl());
    } catch {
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
      ws.send(JSON.stringify({ t: 'auth', token: this.token() }));
      open = true;
      for (const b of pending) ws.send(b);
      pending = [];
      pendingBytes = 0;
    };
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') return;
      sock.write(Buffer.from(e.data));
    };
    ws.onerror = () => {};
    ws.onclose = () => sock.destroy();
    sock.on('data', (b) => {
      if (!open) {
        pendingBytes += b.length;
        if (pendingBytes > PENDING_MAX) return close();
        pending.push(b);
        return;
      }
      if (ws.bufferedAmount > BUFFERED_MAX) return close();
      ws.send(b);
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      this.socks.delete(sock);
      close();
    });
  }
}

module.exports = { TurnBridge };
