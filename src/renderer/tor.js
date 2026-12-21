'use strict';
// Карточка Tor в Настройках, вкладка "Приложение": скачать, подключить, мосты.
// Сам Tor живёт в главном процессе (src/main/tor.js), вкладки через него открывает
// встроенный браузер. Здесь только состояние и кнопки.

const TORS = { info: null, own: null, busy: false, warnsOpen: false, route: null };

const TOR_ERRORS = {
  tor_unsupported: tr('Tor для этой системы студия не скачивает.'),
  tor_no_mirror: tr('Ни сайт Tor Project, ни зеркала не открылись. Скачайте архив Tor другим путём и укажите его кнопкой "Указать скачанный архив".'),
  tor_hash_mismatch: tr('Зеркала дали разные контрольные суммы. Tor не установлен, попробуйте позже.'),
  bad_package: tr('Архив не совпал с контрольной суммой Tor Project. Скачайте его ещё раз.'),
  tor_unpack: tr('Не удалось распаковать Tor.'),
  tor_bad_file: tr('Нужен архив вида tor-expert-bundle-windows-x86_64-<версия>.tar.gz, без переименования.'),
  tor_not_installed: tr('Tor ещё не скачан.'),
  tor_no_bridges: tr('Нет мостов: в архиве Tor не нашлось snowflake, а webtunnel получить не удалось. Добавьте свои мосты ниже.'),
  tor_no_own_bridges: tr('Выбран режим "только свои мосты", а список пуст.'),
  tor_exited: tr('Tor неожиданно закрылся.'),
  tor_failed: tr('Tor не запустился.'),
  tor_not_ready: tr('Tor ещё подключается.'),
  network: tr('Нет связи с сайтом Tor Project и зеркалами.'),
  download_failed: tr('Скачать не получилось. Попробуйте ещё раз.'),
  busy: tr('Tor уже скачивается.'),
};
const torErrText = (code) => TOR_ERRORS[code] || errText(code);
const torMb = (n) => (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + tr(' МБ');

async function torLoad() {
  try {
    TORS.info = await call(studio.tor.info());
  } catch {
    TORS.info = null;
  }
  renderTorSettings();
}

async function torRun(promise, okText) {
  TORS.busy = true;
  renderTorSettings();
  try {
    const r = await call(promise);
    if (r && typeof r === 'object' && 'phase' in r) TORS.info = r;
    if (r && r.upToDate) toast(tr('Tor уже последней версии.'));
    else if (okText) toast(okText);
    return r;
  } catch (err) {
    if (err.code !== 'cancelled') toast(torErrText(err.code));
    throw err;
  } finally {
    TORS.busy = false;
    renderTorSettings();
  }
}

async function torPickFile() {
  try {
    await torRun(studio.tor.pickFile());
  } catch (err) {
    if (err.code !== 'tor_unverified') return;
    const yes = await modal({
      title: tr('Поставить Tor без проверки?'),
      body: tr('Контрольные суммы Tor Project сейчас недоступны, поэтому сверить архив не с чем. Ставьте, только если архив скачан с сайта Tor Project или его зеркала, или его прислал человек, которому вы доверяете.'),
      ok: tr('Поставить'),
    });
    if (yes) await torRun(studio.tor.installPicked(), tr('Tor установлен.')).catch(() => {});
  }
}

function torStatus(t) {
  if (t.job && t.job.phase === 'download') return t.job.total ? tr('Скачиваю: {0} из {1}', torMb(t.job.got), torMb(t.job.total)) : tr('Ищу свежую версию и зеркало...');
  if (t.job) return tr('Распаковываю...');
  if (!t.installed) return tr('Не скачан');
  const ver = t.version ? tr('версия {0}', t.version) + (t.verified ? '' : tr(', без проверки суммы')) : '';
  const st = {
    off: tr('выключен'),
    starting: tr('подключается: {0}%', t.boot) + (t.bootText ? ' (' + t.bootText + ')' : ''),
    ready: tr('подключён'),
    error: tr('ошибка: ') + torErrText(t.error),
  }[t.phase] || t.phase;
  return [tr('Скачан'), ver, st].filter(Boolean).join(', ');
}

function renderTorSettings() {
  const box = $('tor-settings');
  if (!box) return;
  const t = TORS.info;
  box.innerHTML = '';
  box.append(h('p', { class: 'muted small', text: tr('Второй браузер студии рядом с обычным: все его вкладки идут через сеть Tor, так открываются YouTube и другие сайты, которые у провайдера закрыты или замедлены. Кнопка "Tor-браузер" слева, под "Браузером". Tor скачивается отдельно (около 25 МБ с сайта Tor Project или зеркал) и работает, только пока нужен: открыт Tor-браузер или сервер студии недоступен напрямую. Минусы: медленнее обычного, видео обычно 360-480p, часть сайтов просит капчу или не пускает выходы Tor. Это не Tor Browser от Tor Project: для анонимности тот лучше, здесь задача открыть заблокированное.') }));
  if (!t) return;
  if (!t.supported) {
    box.append(h('p', { class: 'muted small', text: TOR_ERRORS.tor_unsupported }));
    return;
  }

  box.append(h('div', { class: 'row between tor-status' },
    h('span', { text: tr('Tor: ') + torStatus(t) }),
    t.phase === 'starting' ? h('div', { class: 'tor-progress' }, (() => {
      const s = h('span');
      s.style.width = Math.max(3, t.boot) + '%';
      return s;
    })()) : null));
  if (t.phase === 'error' && t.error) box.append(h('p', { class: 'small', text: torErrText(t.error) }));

  const acts = h('div', { class: 'row gap-s wrap' });
  const btn = (text, onclick, cls = '') => acts.append(h('button', { class: 'btn btn-s ' + cls, type: 'button', text, disabled: TORS.busy && !t.job, onclick }));
  if (t.job) btn(tr('Отмена'), () => studio.tor.cancel());
  else if (!t.installed) {
    btn(tr('Скачать Tor'), () => torRun(studio.tor.install(), tr('Tor скачан.')).catch(() => {}), 'btn-accent');
    btn(tr('Указать скачанный архив'), torPickFile);
  } else {
    if (t.phase === 'ready' || t.phase === 'starting') btn(tr('Остановить'), () => torRun(studio.tor.stop()).catch(() => {}));
    else btn(tr('Подключить'), () => torRun(studio.tor.start()).catch(() => {}), 'btn-accent');
    btn(tr('Открыть Tor-браузер'), () => studio.browser.open(undefined, true));
    if (t.phase === 'ready') btn(tr('Другой выход'), () => torRun(studio.tor.newnym(), tr('Tor сменил выход.')).catch(() => {}));
    btn(tr('Обновить Tor'), () => torRun(studio.tor.install(), tr('Tor обновлён.')).catch(() => {}));
    btn(tr('Удалить'), async () => {
      if (!(await modal({ title: tr('Удалить Tor?'), body: tr('Файлы Tor и полученные мосты удалятся с компьютера. Вкладки Tor перестанут открываться, пока Tor не скачан снова.'), ok: tr('Удалить'), danger: true }))) return;
      torRun(studio.tor.remove()).catch(() => {});
    }, 'btn-danger-ghost');
  }
  box.append(acts);

  box.append(renderServerRoute(t));

  // Мосты
  const b = t.bridges;
  const counts = [
    tr('snowflake: {0}', b.snowflake),
    tr('webtunnel: {0}', b.webtunnel),
    tr('obfs4: {0}', b.obfs4),
    tr('свои: {0}', b.own),
  ].join(' · ');
  box.append(h('div', { class: 'field' }, h('span', { text: tr('Мосты') }),
    segOf([['auto', tr('Авто')], ['snowflake', tr('Только Snowflake')], ['own', tr('Только свои')], ['direct', tr('Без мостов')]], t.mode, async (v) => {
      await saveLook({ torBridges: v });
      torLoad();
    }),
    h('p', { class: 'muted small', text: {
      auto: tr('Snowflake из архива Tor, webtunnel и obfs4 для вашей страны от сервиса Tor Project (обновляются раз в 3 дня) и ваши мосты. Tor пробует все и работает через те, что ответили. Для России это лучший вариант.'),
      snowflake: tr('Только Snowflake: мосты на обычных браузерах добровольцев. Работает почти везде, но медленнее.'),
      own: tr('Только мосты из списка ниже.'),
      direct: tr('Без мостов, напрямую к сети Tor. Подходит, только если Tor у вашего провайдера не заблокирован.'),
    }[t.mode] }),
    h('p', { class: 'muted small', text: tr('Есть сейчас: ') + counts + (b.at ? tr('. Мосты от Tor Project получены ') + new Date(b.at).toLocaleDateString('ru-RU') : '') })));

  const area = h('textarea', { rows: '4', spellcheck: 'false', class: 'tor-own', placeholder: 'webtunnel [2001:db8::1]:443 0123456789ABCDEF0123456789ABCDEF01234567 url=https://... ver=0.0.1' });
  area.value = TORS.own ?? '';
  area.addEventListener('input', () => (TORS.own = area.value));
  const ownInfo = h('span', { class: 'muted small' });
  box.append(h('div', { class: 'field' }, h('span', { text: tr('Свои мосты, по одному в строке') }), area,
    h('p', { class: 'muted small', text: tr('Где взять: бот @GetBridgesBot в Telegram, сайт bridges.torproject.org (если открывается) или письмо на bridges@torproject.org с почты Gmail или Riseup. Лучше всего в России работают webtunnel, потом obfs4.') }),
    h('div', { class: 'row gap-s' },
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Сохранить мосты'), onclick: async () => {
        const r = await call(studio.tor.checkBridges(area.value));
        await saveLook({ torOwn: area.value });
        ownInfo.textContent = r.count ? tr('Сохранено мостов: {0}.', r.count) + (t.phase === 'ready' || t.phase === 'starting' ? tr(' Tor перезапускается с ними.') : '') : tr('Ни одной строки моста не распознано.');
        torLoad();
      } }),
      ownInfo)));

  if (t.warns && t.warns.length) {
    const det = h('details', { class: 'tor-log' }, h('summary', { text: tr('Последние предупреждения Tor') }),
      h('pre', { class: 'small', text: t.warns.join('\n') }));
    det.open = TORS.warnsOpen;
    det.addEventListener('toggle', () => (TORS.warnsOpen = det.open));
    box.append(det);
  }
}

// Запасной путь к серверу (main/serverroute.js): чат, файлы и звонки через Tor, когда Cloudflare закрыт.
function renderServerRoute(t) {
  const r = TORS.route;
  const wrap = h('div', { class: 'field' }, h('span', { text: tr('Связь с сервером студии через Tor') }));
  if (!r) return wrap;
  wrap.append(segOf([['auto', tr('Когда нужно')], ['always', tr('Всегда')], ['off', tr('Никогда')]], r.mode, async (v) => {
    await saveLook({ serverTor: v });
    torRouteLoad();
  }));
  wrap.append(h('p', { class: 'muted small', text: {
    auto: tr('Обычно чат, файлы и звонки идут к серверу напрямую через Cloudflare. Если Cloudflare перестал открываться, студия сама переходит на Tor и раз в 3 минуты проверяет, не открылся ли он снова. Через Tor медленнее, звонки идут с большой задержкой.'),
    always: tr('Всё общение с сервером студии всегда через Tor. Медленнее, звонки с большой задержкой. Нужно, если Cloudflare открывается, но работает с перебоями.'),
    off: tr('Только напрямую через Cloudflare, даже если он закрыт.'),
  }[r.mode] }));
  let now;
  if (r.via === 'tor') now = tr('Сейчас: через Tor, с {0}.', new Date(r.since).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }));
  else if (r.waiting) now = tr('Сервер напрямую не отвечает, подключаю Tor: {0}%.', r.boot || 0);
  else if (r.blocked && !r.torInstalled) now = tr('Сервер напрямую не отвечает. Скачайте Tor выше, и студия подключится через него.');
  else if (r.blocked) now = tr('Сервер напрямую не отвечает.');
  else now = tr('Сейчас: напрямую.');
  wrap.append(h('div', { class: 'row gap-s' },
    h('span', { class: 'small', text: now }),
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Проверить сейчас'), disabled: !t || TORS.busy, onclick: async () => {
      const res = await torRun(studio.tor.routeCheck()).catch(() => null);
      if (res) toast(res.direct ? tr('Сервер отвечает напрямую.') : tr('Напрямую сервер не отвечает.'));
      torRouteLoad();
    } })));
  return wrap;
}

function torRouteShow(info) {
  TORS.route = info;
  if (typeof S !== 'undefined') {
    S.serverVia = info && info.via;
    if (typeof setStatus === 'function' && S.status) setStatus(S.status);
  }
}

async function torRouteLoad() {
  try {
    torRouteShow(await call(studio.tor.route()));
  } catch {
    /* старый main без запасного пути */
  }
  renderTorSettings();
}

studio.tor.onRoute((info) => {
  torRouteShow(info);
  if (document.activeElement && document.activeElement.classList.contains('tor-own')) return;
  renderTorSettings();
});

studio.tor.onState((info) => {
  TORS.info = info;
  // Пока человек печатает мосты, карточку не перерисовываем: textarea потеряла бы фокус.
  if (document.activeElement && document.activeElement.classList.contains('tor-own')) return;
  renderTorSettings();
});

// Кнопка слева. Значок рисуем здесь: в общем наборе значков app.js луковицы нет.
$('rail-torbrowser-ico').innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="14" r="7.5"/><circle cx="12" cy="14" r="4.5"/><circle cx="12" cy="14" r="1.5"/><path d="M12 6.5V3M12 4.5l2.5-1.5"/></svg>';
$('rail-torbrowser').addEventListener('click', () => call(studio.browser.open(undefined, true)).catch(() => {}));

studio.tor.onOpenSettings(() => {
  if (typeof openSettings === 'function') openSettings('app', 'tor-card');
});

(async () => {
  try {
    const s = await call(studio.settings.get());
    TORS.own = s.torOwn || '';
  } catch {
    TORS.own = '';
  }
  torLoad();
  torRouteLoad();
})();
