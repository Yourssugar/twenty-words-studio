// Соединения к серверу студии через SOCKS-порт Tor для fetch и WebSocket из Node.
//
// fetch и WebSocket в главном процессе это undici, встроенный в Node. Отдельный пакет
// undici ставить не хочется (его версия разойдётся со встроенной), поэтому класс Agent
// берём у глобального диспетчера: в его опцию connect отдаём свой сокет, уже
// прокинутый через Tor. Имя сайта уходит в Tor как есть (SOCKS5, тип адреса 3), DNS
// тоже идёт через Tor.

const net = require('net');
const tls = require('tls');

const SOCKS_ERRORS = {
  1: 'socks_failure',
  2: 'socks_not_allowed',
  3: 'socks_net_unreachable',
  4: 'socks_host_unreachable',
  5: 'socks_refused',
  6: 'socks_ttl',
  7: 'socks_command',
  8: 'socks_address',
};

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

/** TCP до host:port через SOCKS5 на 127.0.0.1:socksPort. Ответ: готовый сокет. */
function socksConnect(socksPort, host, port, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const name = Buffer.from(String(host), 'utf8');
    if (!name.length || name.length > 255) return reject(fail('socks_address'));
    const sock = net.connect({ host: '127.0.0.1', port: socksPort });
    let buf = Buffer.alloc(0);
    let step = 0;
    const done = (err) => {
      clearTimeout(timer);
      sock.removeAllListeners('data');
      sock.removeListener('error', onError);
      sock.removeListener('close', onClose);
      if (err) {
        sock.destroy();
        reject(err);
      } else {
        sock.setTimeout(0);
        resolve(sock);
      }
    };
    const onError = () => done(fail('socks_connect'));
    const onClose = () => done(fail('socks_closed'));
    const timer = setTimeout(() => done(fail('socks_timeout')), timeout);
    sock.on('error', onError);
    sock.on('close', onClose);
    sock.on('connect', () => sock.write(Buffer.from([5, 1, 0])));
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (step === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) return done(fail('socks_auth'));
        buf = buf.subarray(2);
        step = 1;
        const req = Buffer.alloc(7 + name.length);
        req[0] = 5;
        req[1] = 1; // CONNECT
        req[2] = 0;
        req[3] = 3; // имя сайта, адрес ищет Tor
        req[4] = name.length;
        name.copy(req, 5);
        req.writeUInt16BE(Number(port), 5 + name.length);
        sock.write(req);
      }
      if (step === 1) {
        if (buf.length < 5) return;
        if (buf[0] !== 5) return done(fail('socks_proto'));
        if (buf[1] !== 0) return done(fail(SOCKS_ERRORS[buf[1]] || 'socks_' + buf[1]));
        const atyp = buf[3];
        const len = atyp === 1 ? 4 : atyp === 4 ? 16 : atyp === 3 ? 1 + buf[4] : -1;
        if (len < 0) return done(fail('socks_proto'));
        const need = 4 + len + 2;
        if (buf.length < need) return;
        const rest = buf.subarray(need);
        done(null);
        // Байты сервера, пришедшие вместе с ответом SOCKS, возвращаем в поток.
        if (rest.length) sock.unshift(rest);
      }
    });
  });
}

/** Класс Agent встроенного undici. Нет его: null, тогда через Tor не пойти. */
function undiciAgentClass() {
  // Встроенный undici грузится лениво, при первом обращении к WebSocket или вызове fetch:
  // до этого глобального диспетчера нет.
  if (typeof globalThis.WebSocket !== 'function') return null;
  const g = globalThis[Symbol.for('undici.globalDispatcher.1')];
  const C = g && g.constructor;
  return C && C.name === 'Agent' ? C : null;
}

/**
 * Диспетчер undici, который открывает соединения через Tor. getPort() отдаёт текущий
 * SOCKS-порт или 0, если Tor сейчас не готов. tlsExtra: только для проверок (свой ca).
 */
function torDispatcher(getPort, { tlsExtra } = {}) {
  const Agent = undiciAgentClass();
  if (!Agent) return null;
  return new Agent({
    keepAliveTimeout: 20000,
    connect(opts, cb) {
      const port = getPort();
      if (!port) return cb(fail('tor_not_ready'));
      const https = opts.protocol === 'https:' || opts.protocol === 'wss:';
      const dport = Number(opts.port) || (https ? 443 : 80);
      socksConnect(port, opts.hostname, dport).then(
        (sock) => {
          if (!https) return cb(null, sock);
          // http/1.1: WebSocket открывается только через Upgrade в HTTP/1.1.
          // host нужен для сверки сертификата, servername (SNI) по правилам бывает только у имени.
          const t = tls.connect({ socket: sock, host: opts.hostname, servername: opts.servername || (net.isIP(opts.hostname) ? undefined : opts.hostname), ALPNProtocols: ['http/1.1'], ...tlsExtra });
          const onErr = (e) => cb(e);
          t.once('error', onErr);
          t.once('secureConnect', () => {
            t.removeListener('error', onErr);
            cb(null, t);
          });
        },
        (e) => cb(e)
      );
    },
  });
}

module.exports = { socksConnect, torDispatcher, undiciAgentClass };
