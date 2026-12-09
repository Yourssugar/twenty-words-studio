'use strict';
// Жалобы на сообщения, предупреждения и запрет писать (мьют), вкладка жалоб в Админке.
// Сервер: moderation.go. Жалобу видят только админы, автор не знает, кто пожаловался.

const MOD = { muted: 0, timer: 0, open: 0, queue: [], showing: false, tab: 'open', users: new Map() };

const COMPLAINT_REASONS = [
  ['spam', tr('Спам или реклама')],
  ['abuse', tr('Оскорбления, травля')],
  ['adult', tr('Непристойное, 18+')],
  ['other', tr('Другое')],
];
const REASON_LABEL = Object.fromEntries(COMPLAINT_REASONS);

const MUTE_CHOICES = [
  [1, tr('на 1 час')],
  [24, tr('на сутки')],
  [168, tr('на неделю')],
];

function untilLabel(ms) {
  const d = new Date(ms);
  const t = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return tr('до ') + t;
  return tr('до ') + d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) + ', ' + t;
}

// Коротко для таблицы: "до 18:30" или "до 9.12 18:30".
function untilShort(ms) {
  const d = new Date(ms);
  const t = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return tr('до ') + t;
  return tr('до {0}.{1} {2}', d.getDate(), String(d.getMonth() + 1).padStart(2, '0'), t);
}

function mutedText() {
  return MOD.muted > Date.now()
    ? tr('Модератор запретил вам писать в чат {0}. Читать можно.', untilLabel(MOD.muted))
    : tr('Модератор запретил вам писать в чат.');
}

// ---------- мьют у себя ----------

function setMuted(until) {
  MOD.muted = until > Date.now() ? until : 0;
  clearTimeout(MOD.timer);
  if (MOD.muted) MOD.timer = setTimeout(() => setMuted(0), Math.min(MOD.muted - Date.now() + 1000, 2 ** 31 - 1));
  drawMuted();
}

function drawMuted() {
  const on = MOD.muted > Date.now();
  let bar = $('composer-muted');
  if (!bar) {
    bar = h('div', { class: 'composer-muted', id: 'composer-muted', role: 'status' });
    $('composer').before(bar);
  }
  bar.hidden = !on;
  bar.textContent = on ? mutedText() : '';
  $('composer').classList.toggle('is-muted', on);
  $('composer-text').disabled = on;
}

// ---------- жалоба ----------

async function complainMessage(m) {
  let reason = 'abuse';
  const radios = COMPLAINT_REASONS.map(([v, label]) => {
    const r = h('input', { type: 'radio', name: 'complaint-reason', value: v, checked: v === reason });
    r.addEventListener('change', () => (reason = v));
    return h('label', { class: 'check' }, r, h('span', { text: label }));
  });
  const comment = h('textarea', { rows: 3, maxlength: 500, placeholder: tr('Что не так. Можно не писать.') });
  const body = h('div', { class: 'col gap-s' },
    h('p', { class: 'muted small', text: tr('Жалобу увидят только админы. Автор не узнает, кто пожаловался. Копия сообщения сохранится, даже если его удалят.') }),
    ...radios,
    comment,
  );
  if (!(await modal({ title: tr('Пожаловаться на сообщение'), body, ok: tr('Отправить') }))) return;
  try {
    await call(studio.moderation.complain(m.id, reason, comment.value.trim()));
    toast(tr('Жалоба отправлена. Админы посмотрят.'));
  } catch (err) {
    toast(err.code === 'already_reported' ? tr('Вы уже жаловались на это сообщение.') : errText(err.code));
  }
}

// ---------- предупреждения и запреты, которые пришли мне ----------

async function loadNotices() {
  try {
    const r = await call(studio.moderation.notices());
    setMuted(r.muted || 0);
    for (const n of r.notices || []) showNotice(n);
  } catch {
    /* старый сервер без модерации: ничего не показываем */
  }
}

function showNotice(n) {
  if (MOD.queue.some((x) => x.id === n.id)) return;
  MOD.queue.push(n);
  if (!MOD.showing) nextNotice();
}

async function nextNotice() {
  const n = MOD.queue.shift();
  if (!n) {
    MOD.showing = false;
    return;
  }
  MOD.showing = true;
  if (n.kind === 'mute') setMuted(n.until);
  if (n.kind === 'unmute') setMuted(0);
  const note = n.text ? h('p', {}, h('b', { text: tr('От модератора: ') }), n.text) : null;
  if (n.kind === 'unmute') {
    toast(tr('Запрет писать в чат снят.'));
  } else if (n.kind === 'warn') {
    await modal({
      title: tr('Предупреждение'),
      body: h('div', {}, note, h('p', { class: 'muted small', text: tr('Если нарушение повторится, модератор может запретить писать или заблокировать аккаунт.') })),
      ok: tr('Понятно'),
      single: true,
    });
  } else if (n.kind === 'mute') {
    await modal({
      title: tr('Запрет писать в чат'),
      body: h('div', {},
        h('p', { text: n.until > Date.now() ? tr('Писать в чат нельзя {0}. Читать чат и личные сообщения можно.', untilLabel(n.until)) : tr('Запрет уже закончился.') }),
        note),
      ok: tr('Понятно'),
      single: true,
    });
  }
  studio.moderation.seen(n.id).catch(() => {});
  nextNotice();
}

// ---------- события ----------

studio.chat.onEvent((ev) => {
  switch (ev.t) {
    case 'ready':
      setMuted(ev.muted || 0);
      setComplaintsBadge(ev.complaints || 0);
      loadNotices();
      break;
    case 'notice':
      showNotice(ev.n);
      break;
    case 'complaints':
      setComplaintsBadge(ev.open);
      if (S.view === 'admin') loadComplaints();
      break;
    case 'unsent':
    case 'error':
      if (ev.code === 'muted') setMuted(ev.until || MOD.muted);
      break;
  }
});

function setComplaintsBadge(n) {
  MOD.open = n || 0;
  const b = $('badge-admin');
  if (!b) return;
  b.hidden = !MOD.open;
  b.textContent = MOD.open > 99 ? '99+' : MOD.open;
}

// ---------- Админка: жалобы ----------

function modName(id) {
  const u = MOD.users.get(id) || S.users.get(id);
  return u ? u.name : tr('удалённый человек');
}

function complaintRoom(room) {
  if (room.startsWith('dm:')) return tr('личные сообщения');
  return typeof roomTitle === 'function' ? roomTitle(room) : room;
}

async function loadComplaints() {
  const card = $('admin-complaints-card');
  if (!card || !S.me || S.me.role !== 'admin') return;
  card.hidden = false;
  for (const b of card.querySelectorAll('[data-ctab]')) b.classList.toggle('is-on', b.dataset.ctab === MOD.tab);
  const box = $('admin-complaints');
  try {
    const [users, data] = await Promise.all([
      call(studio.admin.users()),
      MOD.tab === 'log' ? call(studio.admin.modlog()) : call(studio.admin.complaints(MOD.tab)),
    ]);
    MOD.users = new Map(users.map((u) => [u.id, u]));
    box.innerHTML = '';
    if (MOD.tab === 'log') {
      box.append(renderModLog(data));
      return;
    }
    setComplaintsBadge(data.open);
    const list = data.complaints || [];
    if (!list.length) {
      box.append(h('p', { class: 'muted', text: MOD.tab === 'open' ? tr('Открытых жалоб нет.') : tr('Решённых жалоб пока нет. Они хранятся полгода.') }));
      return;
    }
    for (const c of list) box.append(renderComplaint(c));
  } catch (err) {
    box.innerHTML = '';
    box.append(h('p', { class: 'muted', text: err.code === 'not_found' || err.code === 'http_404' ? tr('Сервер ещё старый: жалобы появятся после обновления до 0.10.0.') : errText(err.code) }));
  }
}

function renderComplaint(c) {
  const when = (ts) => (ts ? new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  const copy = h('div', { class: 'complaint-copy' });
  if (c.text) copy.append(h('div', { class: 'complaint-text', text: c.text }));
  if (c.sticker && typeof stickerView === 'function') copy.append(stickerView(c.sticker));
  if (c.voiceText) copy.append(h('div', { class: 'muted small', text: tr('Голосовое, расшифровка: ') + c.voiceText }));
  const files = h('div', { class: 'complaint-files' });
  (c.files || []).forEach((kind, n) => {
    if (kind === 'image') {
      const img = h('img', { class: 'complaint-img', alt: tr('картинка из сообщения') });
      files.append(img);
      call(studio.admin.complaintFile(c.id, n)).then((url) => (img.src = url), () => img.replaceWith(h('span', { class: 'muted small', text: tr('картинка не загрузилась') })));
    } else if (kind === 'voice') {
      const btn = h('button', { class: 'btn btn-s', type: 'button', text: tr('Прослушать голосовое') });
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const audio = h('audio', { controls: true, src: await call(studio.admin.complaintFile(c.id, n)) });
          btn.replaceWith(audio);
          audio.play().catch(() => {});
        } catch (err) {
          btn.disabled = false;
          toast(errText(err.code));
        }
      };
      files.append(btn);
    }
  });
  if (files.childElementCount) copy.append(files);
  if (!copy.childElementCount) copy.append(h('div', { class: 'muted small', text: tr('пустое сообщение') }));

  const head = h('div', { class: 'complaint-head' },
    h('span', { class: 'tag', text: REASON_LABEL[c.reason] || c.reason }),
    h('span', {}, tr('Автор: '), h('b', { text: modName(c.author) })),
    h('span', { class: 'muted small', text: `${complaintRoom(c.room)}, ${when(c.msgTs)}` }),
  );
  const meta = h('div', { class: 'muted small' },
    tr('Пожаловался: {0}, {1}', modName(c.reporter), when(c.created)),
    c.others ? tr('. Ещё жалоб на это сообщение: {0}', c.others) : '',
    c.msgGone ? tr('. Сообщение уже удалено, это копия.') : '');
  const el = h('div', { class: 'complaint' }, head, copy, meta,
    c.comment ? h('div', { class: 'complaint-comment' }, h('b', { text: tr('Комментарий: ') }), c.comment) : null);

  if (c.status === 'open') el.append(complaintActions(c));
  else el.append(h('div', { class: 'complaint-result small' }, tr('Решение: {0}. {1}, {2}', resultLabel(c.result), modName(c.resolvedBy), when(c.resolvedAt))));
  return el;
}

function resultLabel(r) {
  if (!r || r === 'dismiss') return tr('без мер');
  return r.split(',').map((p) => {
    if (p === 'delete') return tr('сообщение удалено');
    if (p === 'warn') return tr('предупреждение');
    if (p === 'block') return tr('блокировка');
    if (p.startsWith('mute:')) {
      const hrs = Number(p.slice(5));
      const m = MUTE_CHOICES.find((x) => x[0] === hrs);
      return tr('запрет писать ') + (m ? m[1] : hrs + tr(' ч'));
    }
    return p;
  }).join(', ');
}

function complaintActions(c) {
  const del = h('input', { type: 'checkbox', checked: !c.msgGone, disabled: c.msgGone });
  const action = h('select', {},
    h('option', { value: 'none', text: tr('Без мер к автору') }),
    h('option', { value: 'warn', text: tr('Предупредить') }),
    ...MUTE_CHOICES.map(([hrs, label]) => h('option', { value: 'mute:' + hrs, text: tr('Запретить писать ') + label })),
    h('option', { value: 'block', text: tr('Заблокировать аккаунт') }),
  );
  const note = h('input', { maxlength: 500, placeholder: tr('Пояснение для автора: он увидит его в предупреждении или запрете') });
  const go = h('button', { class: 'btn btn-accent btn-s', type: 'button', text: tr('Решить') });
  go.onclick = async () => {
    const [kind, hrs] = action.value.split(':');
    if (kind === 'warn' && !note.value.trim()) {
      toast(tr('Напишите, за что предупреждение: автор увидит этот текст.'));
      note.focus();
      return;
    }
    if (kind === 'block' && !(await modal({ title: tr('Блокировка: {0}', modName(c.author)), body: tr('Человек сразу выйдет из приложения и не сможет войти, пока блокировку не снимут в списке людей.'), ok: tr('Заблокировать'), danger: true }))) return;
    go.disabled = true;
    try {
      await call(studio.admin.complaintResolve(c.id, { delete: del.checked, action: kind, hours: Number(hrs) || 0, note: note.value.trim() }));
      toast(tr('Жалоба закрыта.'));
      loadComplaints();
      if (kind === 'block' || kind === 'mute') loadAdmin();
    } catch (err) {
      go.disabled = false;
      toast(errText(err.code));
    }
  };
  return h('div', { class: 'complaint-actions' },
    h('label', { class: 'check' }, del, h('span', { text: c.msgGone ? tr('сообщение уже удалено') : tr('удалить сообщение') })),
    action, note, go);
}

const MOD_ACTIONS = {
  delete: tr('удалил сообщение'),
  warn: tr('предупредил'),
  mute: tr('запретил писать'),
  unmute: tr('снял запрет писать'),
  block: tr('заблокировал'),
  dismiss: tr('закрыл жалобу без мер'),
};

function renderModLog(list) {
  if (!list.length) return h('p', { class: 'muted', text: tr('Действий пока не было.') });
  const tb = h('tbody');
  for (const e of list) {
    let what = MOD_ACTIONS[e.action] || e.action;
    if (e.action === 'mute' && e.until) what += ' ' + untilLabel(e.until);
    tb.append(h('tr', {},
      h('td', { class: 'small', text: new Date(e.created).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }),
      h('td', { text: modName(e.mod) }),
      h('td', { text: what }),
      h('td', { text: modName(e.user) }),
      h('td', { class: 'small', text: (e.complaint ? tr('жалоба №{0}. ', e.complaint) : '') + (e.note || '') }),
    ));
  }
  return h('table', { class: 'table' },
    h('thead', {}, h('tr', {}, h('th', { text: tr('Когда') }), h('th', { text: tr('Кто') }), h('th', { text: tr('Что сделал') }), h('th', { text: tr('С кем') }), h('th', { text: tr('Пояснение') }))),
    tb);
}

for (const b of document.querySelectorAll('[data-ctab]')) {
  b.addEventListener('click', () => {
    MOD.tab = b.dataset.ctab;
    loadComplaints();
  });
}

// ---------- Админка: запрет и предупреждение из списка людей ----------

function modUserButtons(u) {
  return [
    h('button', { class: 'btn btn-s', text: u.muted ? tr('Снять запрет') : tr('Запрет писать'), onclick: () => (u.muted ? unmuteUser(u) : muteUserDialog(u)) }),
    h('button', { class: 'btn btn-s', text: tr('Предупредить'), onclick: () => warnUserDialog(u) }),
  ];
}

async function muteUserDialog(u) {
  let hours = 24;
  const choices = MUTE_CHOICES.map(([v, label]) => {
    const r = h('input', { type: 'radio', name: 'mute-hours', value: String(v), checked: v === hours });
    r.addEventListener('change', () => (hours = v));
    return h('label', { class: 'check' }, r, h('span', { text: label }));
  });
  const note = h('input', { maxlength: 500, placeholder: tr('За что. Человек увидит это пояснение.') });
  const body = h('div', { class: 'col gap-s' },
    h('p', { class: 'muted small', text: tr('Человек сможет читать чат, но не сможет писать, ставить реакции и отправлять картинки и голосовые.') }),
    ...choices, note);
  if (!(await modal({ title: tr('Запрет писать: {0}', u.name), body, ok: tr('Запретить') }))) return;
  try {
    await call(studio.admin.mute(u.id, hours, note.value.trim()));
    toast(tr('{0}: запрет писать {1}', u.name, untilLabel(Date.now() + hours * 3600 * 1000)));
    loadAdmin();
  } catch (err) {
    toast(errText(err.code));
  }
}

async function unmuteUser(u) {
  try {
    await call(studio.admin.mute(u.id, 0, ''));
    toast(tr('{0} снова может писать.', u.name));
    loadAdmin();
  } catch (err) {
    toast(errText(err.code));
  }
}

async function warnUserDialog(u) {
  const note = h('textarea', { rows: 3, maxlength: 500, placeholder: tr('Текст предупреждения') });
  setTimeout(() => note.focus());
  if (!(await modal({ title: tr('Предупреждение: {0}', u.name), body: h('div', { class: 'col gap-s' }, h('p', { class: 'muted small', text: tr('Человек увидит этот текст окном в приложении, сразу или при следующем входе.') }), note), ok: tr('Отправить') }))) return;
  if (!note.value.trim()) {
    toast(tr('Пустое предупреждение не отправлено.'));
    return;
  }
  try {
    await call(studio.admin.warn(u.id, note.value.trim()));
    toast(tr('Предупреждение отправлено.'));
    loadComplaints();
  } catch (err) {
    toast(errText(err.code));
  }
}
