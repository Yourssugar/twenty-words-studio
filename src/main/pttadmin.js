// Клавиша "говорить" в играх и программах, запущенных от администратора.
//
// Windows не отдаёт нажатия в окне администратора обычной программе (UIPI), поэтому
// перехват из pttkey.js там молчит. По настройке "callPttAdmin" студия запускает
// себя же второй раз, от администратора, с ключом --ptt-helper. Это не окно и не
// вторая студия: процесс без окон, в котором работает только PttKey. Windows
// спрашивает разрешение (UAC) один раз за запуск студии.
//
// Связь: студия слушает 127.0.0.1 на случайном порту и передаёт помощнику порт и
// одноразовый токен в аргументах. Помощник подключается сам и первой строкой шлёт
// токен. Дальше строки JSON: студия шлёт {"key": "..."} (пустая строка: не слушать),
// помощник отвечает {"down": true/false}. Ничего другого помощник не умеет: ни
// нажимать клавиши, ни читать файлы. Закрылось соединение (студию закрыли, упала):
// помощник выходит сам.

const net = require('net');
const crypto = require('crypto');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const CONNECT_MS = 20000; // после "Да" в окне UAC помощник должен подключиться за это время

function lines(sock, fn) {
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', (chunk) => {
    buf += chunk;
    if (buf.length > 64 * 1024) return sock.destroy();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let msg = null;
      try {
        msg = JSON.parse(line);
      } catch {
        return sock.destroy();
      }
      if (msg && typeof msg === 'object') fn(msg);
    }
  });
}

const writeLine = (sock, obj) => sock && !sock.destroyed && sock.write(JSON.stringify(obj) + '\n');

// Запуск от администратора через PowerShell Start-Process -Verb RunAs: другого способа
// поднять права у Electron нет. Возвращает код выхода PowerShell: не 0, если человек
// нажал "Нет" в окне UAC.
function launchElevated(exe, args) {
  const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
  // Start-Process склеивает массив аргументов через пробел без кавычек, а в пути
  // разработческой папки есть пробел ("tw studio"). Поэтому одна строка с кавычками.
  const argLine = args.map((a) => (/[\s"]/.test(a) ? '"' + a.replace(/"/g, '') + '"' : a)).join(' ');
  const cmd = `Start-Process -FilePath ${q(exe)} -ArgumentList ${q(argLine)} -Verb RunAs -WindowStyle Hidden -ErrorAction Stop`;
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFile(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { windowsHide: true, timeout: 120000 }, (err) => {
      resolve(err ? (typeof err.code === 'number' ? err.code : 1) : 0);
    });
  });
}

class AdminKey {
  /**
   * exe, args: чем запускать себя (process.execPath и, в разработке, папка приложения).
   * onChange(down): как у PttKey. onStatus(status): off, starting, on, declined, failed.
   * launch(exe, args): для тестов, по умолчанию launchElevated.
   */
  constructor({ exe, args, onChange, onStatus, launch }) {
    this.exe = exe;
    this.args = args || [];
    this.onChange = onChange;
    this.onStatus = onStatus || (() => {});
    this.launch = launch || launchElevated;
    this.status = 'off';
    this.sock = null;
    this.server = null;
    this.timer = null;
    this.down = false;
    this.spec = '';
  }

  get connected() {
    return !!this.sock && !this.sock.destroyed && this.status === 'on';
  }

  setStatus(st) {
    if (this.status === st) return;
    this.status = st;
    this.onStatus(st);
  }

  /** Запустить помощника (окно UAC). Уже работает или запускается: ничего не делает. */
  start() {
    if (this.status === 'on' || this.status === 'starting') return;
    this.setStatus('starting');
    const token = crypto.randomBytes(24).toString('hex');
    const srv = net.createServer((sock) => {
      sock.setNoDelay(true);
      let authed = false;
      const kill = setTimeout(() => sock.destroy(), 5000);
      lines(sock, (msg) => {
        if (!authed) {
          clearTimeout(kill);
          if (msg.hello !== token || this.sock) return sock.destroy();
          authed = true;
          this.accept(sock);
          return;
        }
        if (typeof msg.down === 'boolean') this.change(msg.down);
      });
      sock.on('error', () => {});
    });
    srv.on('error', () => this.fail('failed'));
    this.server = srv;
    srv.listen(0, '127.0.0.1', async () => {
      const port = srv.address().port;
      const code = await this.launch(this.exe, [...this.args, '--ptt-helper', `--ptt-port=${port}`, `--ptt-token=${token}`]);
      if (this.server !== srv || this.status !== 'starting') return;
      if (code !== 0) return this.fail('declined');
      this.timer = setTimeout(() => this.fail('failed'), CONNECT_MS);
    });
  }

  accept(sock) {
    clearTimeout(this.timer);
    if (this.server) this.server.close();
    this.server = null;
    this.sock = sock;
    sock.on('close', () => {
      if (this.sock !== sock) return;
      this.sock = null;
      this.change(false);
      this.setStatus('off');
    });
    this.setStatus('on');
    writeLine(sock, { key: this.spec });
  }

  fail(st) {
    clearTimeout(this.timer);
    if (this.server) this.server.close();
    this.server = null;
    this.setStatus(st);
  }

  change(down) {
    if (this.down === down) return;
    this.down = down;
    this.onChange(down);
  }

  /** Какую клавишу слушать (пустая строка: никакую). Помощник при этом остаётся. */
  set(spec) {
    this.spec = spec || '';
    if (!this.spec) this.change(false);
    if (this.connected) writeLine(this.sock, { key: this.spec });
  }

  /** Закрыть помощника: он выходит, как только закрылось соединение. */
  stop() {
    clearTimeout(this.timer);
    if (this.server) this.server.close();
    this.server = null;
    if (this.sock) this.sock.destroy();
    this.sock = null;
    this.change(false);
    this.setStatus('off');
  }
}

// Сам помощник: тот же exe с --ptt-helper. Вызывается из main.js до всего остального.
function runPttHelper(app, argv, makeKey) {
  const arg = (name) => {
    const a = argv.find((x) => x.startsWith(`--${name}=`));
    return a ? a.slice(name.length + 3) : '';
  };
  const port = parseInt(arg('ptt-port'), 10);
  const token = arg('ptt-token');
  // Своя папка данных: основная студия в это время работает со своей.
  app.setPath('userData', path.join(os.tmpdir(), 'tw-studio-ptt'));
  app.disableHardwareAcceleration();
  if (!(port > 0 && port < 65536) || !/^[0-9a-f]{48}$/.test(token)) {
    app.exit(2);
    return;
  }
  app.whenReady().then(() => {
    const sock = net.connect(port, '127.0.0.1');
    const key = makeKey((down) => writeLine(sock, { down }));
    sock.setNoDelay(true);
    sock.on('connect', () => writeLine(sock, { hello: token }));
    lines(sock, (msg) => {
      if (typeof msg.key === 'string') key.set(msg.key);
    });
    const bye = () => {
      key.stop();
      app.exit(0);
    };
    sock.on('close', bye);
    sock.on('error', bye);
  });
}

module.exports = { AdminKey, runPttHelper, launchElevated };
