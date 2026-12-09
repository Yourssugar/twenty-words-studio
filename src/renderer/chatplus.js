'use strict';
// Чат команды, дополнения: ответы, реакции, свои эмодзи и стикеры, @упоминания,
// поиск, голосовые сообщения и история на диске для работы без сети.
//
// Свои эмодзи лежат в assets/emoji (emoji.json + id.webp). В тексте сообщения хранится
// код вида :tw-ok:, приложение рисует вместо него картинку. Если картинки нет (старая
// версия приложения или набор ещё не готов), виден сам код.

const EMO = { list: [], byId: new Map(), groups: [], sets: [] };

// Обычные эмодзи: быстрые реакции и вставка в текст.
const QUICK_REACTIONS = ['👍', '❤️', '😂', '🔥', '😮', '😢', '👀', '✅'];
const STD_EMOJI = ['👍', '👎', '❤️', '😂', '🤣', '😊', '😉', '😎', '🤔', '😮', '😢', '😡', '😴', '🙏', '👏', '🙌', '💪', '🤝', '👀', '🔥', '✅', '❌', '⚡', '🎉', '💯', '☕', '🍕', '🚚', '🎮', '🎧', '🎬', '📌', '📎', '⏰', '💡', '🐛', '🚀', '🤷', '🫡', '😅'];

const VM_ICON = '<svg viewBox="0 0 24 24"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/></svg>';
const VM_MAX = 5 * 60 * 1000; // голосовое не длиннее 5 минут

const CP = {
  reply: null, // сообщение, на которое отвечаем в главном чате
  picker: null, // открытая панель выбора эмодзи
  mention: null, // подсказка @: { box, items, i, start }
  cacheTimer: null,
  voiceUrls: new Map(), // id сообщения -> data:audio
  audio: null, // { el, id }
  rec: null, // запись голосового
};

studio.app.emoji().then((r) => {
  if (!r.ok || !r.data) return;
  EMO.list = r.data.list;
  EMO.byId = new Map(EMO.list.map((e) => [e.id, e]));
  EMO.groups = r.data.groups;
  EMO.sets = r.data.sets || [];
  if (S.me) renderLog();
}, () => {});

const emoUrl = (id) => '../assets/emoji/' + ((EMO.byId.get(id) || {}).file || id + '.webp');
const emoImg = (id, cls = 'emo') => {
  const e = EMO.byId.get(id);
  return h('img', { class: cls, src: emoUrl(id), alt: ':' + id + ':', title: e ? e.name : id, draggable: 'false' });
};

// ---------- текст: свои эмодзи и упоминания ----------

const RICH_RE = /:([a-z0-9-]{1,40}):|@([a-zA-Z0-9а-яА-ЯёЁ][a-zA-Z0-9а-яА-ЯёЁ_.-]*)/g;

function userByLogin(login) {
  for (const u of S.users.values()) if ((u.login || '').toLowerCase() === login) return u;
  return null;
}

// Кусок текста без ссылок: :код: -> картинка, @логин -> имя с подсветкой.
function richBits(text) {
  if (!text || (!text.includes(':') && !text.includes('@'))) return [text];
  const out = [];
  let last = 0;
  for (const m of text.matchAll(RICH_RE)) {
    let node = null;
    let len = m[0].length;
    if (m[1] && EMO.byId.has(m[1])) node = emoImg(m[1]);
    else if (m[2] && typeof S !== 'undefined' && S.users) {
      const login = m[2].replace(/[._-]+$/, '');
      len = login.length + 1;
      const low = login.toLowerCase();
      if (low === 'все' || low === 'all') node = h('span', { class: 'mention me', text: '@' + login });
      else {
        const u = userByLogin(low);
        if (u) node = h('span', { class: 'mention' + (S.me && u.id === S.me.id ? ' me' : ''), title: '@' + u.login, text: '@' + u.name });
      }
    }
    if (!node) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(node);
    last = m.index + len;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function mentionsMe(text) {
  if (!S.me || !text || !text.includes('@')) return false;
  const me = (S.me.login || '').toLowerCase();
  for (const m of text.matchAll(/@([a-z0-9а-яё][a-z0-9а-яё_.-]*)/gi)) {
    const l = m[1].replace(/[._-]+$/, '').toLowerCase();
    if (l === me || l === 'все' || l === 'all') return true;
  }
  return false;
}

// Сообщение только из 1-3 эмодзи: показываем крупно.
const EMOJI_ONLY_RE = /^(?:\s*(?::[a-z0-9-]{1,40}:|\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*)\s*){1,3}$/u;
function emojiOnly(text) {
  if (!text || !EMOJI_ONLY_RE.test(text)) return false;
  for (const m of text.matchAll(/:([a-z0-9-]{1,40}):/g)) if (!EMO.byId.has(m[1])) return false;
  return true;
}

// ---------- части сообщения ----------

function replyPreviewText(r) {
  if (r.gone) return tr('сообщение удалено');
  if (r.sticker) return tr('стикер');
  if (r.voice) return tr('голосовое сообщение');
  if (!r.text && r.images) return tr('картинка');
  return r.text || '';
}

function replyQuote(m) {
  if (!m.reply) return null;
  const r = m.reply;
  const u = S.users.get(r.user);
  return h('button', { class: 'msg-reply' + (r.gone ? ' is-gone' : ''), type: 'button', title: r.gone ? '' : tr('Показать сообщение'), onclick: () => !r.gone && jumpTo(m.room, r.id) },
    h('span', { class: 'msg-reply-name', text: u ? u.name : tr('Удалённый пользователь') }),
    h('span', { class: 'msg-reply-text' }, richBits(replyPreviewText(r))),
  );
}

function stickerView(id) {
  if (!EMO.byId.has(id)) return h('div', { class: 'muted small', text: tr('стикер :') + id + tr(': (обновите приложение, чтобы увидеть)') });
  return h('div', { class: 'msg-sticker' }, emoImg(id, 'sticker'));
}

function reactionLabel(e) {
  const m = /^:([a-z0-9-]{1,40}):$/.exec(e);
  if (m && EMO.byId.has(m[1])) return emoImg(m[1], 'emo');
  return h('span', { text: e });
}

function reactionsRow(m) {
  if (!m.reactions || !m.reactions.length) return null;
  const row = h('div', { class: 'reacts' });
  for (const r of m.reactions) {
    const mine = r.u.includes(S.me.id);
    const who = r.u.map((id) => (S.users.get(id) || { name: '?' }).name).join(', ');
    row.append(h('button', { class: 'react' + (mine ? ' is-mine' : ''), type: 'button', title: who, onclick: () => react(m, r.e, !mine) }, reactionLabel(r.e), h('span', { class: 'react-n', text: r.u.length })));
  }
  row.append(h('button', { class: 'react react-add', type: 'button', title: tr('Своя реакция'), text: '+', onclick: (e) => openReactPicker(m, e.currentTarget) }));
  return row;
}

async function react(m, e, on) {
  if (!(await call(studio.chat.send({ t: 'react', id: m.id, e, on })).catch(() => false))) toast(tr('Нет связи с сервером. Реакция не отправлена.'));
}

// ---------- голосовые: показ и проигрывание ----------

const clipDur = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

function voiceView(m) {
  const v = m.voice;
  const playing = CP.audio && CP.audio.id === m.id;
  const btn = h('button', { class: 'vm-play' + (playing && !CP.audio.el.paused ? ' is-on' : ''), type: 'button', title: tr('Слушать') });
  btn.innerHTML = playing && !CP.audio.el.paused ? '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>';
  const fill = h('i');
  const bar = h('div', { class: 'vm-bar' }, fill);
  const time = h('span', { class: 'vm-time', text: clipDur(v.dur) });
  const box = h('div', { class: 'vm', dataset: { vm: m.id } }, btn, bar, time);
  btn.addEventListener('click', () => voiceToggle(m));
  bar.addEventListener('click', (e) => {
    if (!CP.audio || CP.audio.id !== m.id || !CP.audio.el.duration) return voiceToggle(m);
    const r = bar.getBoundingClientRect();
    CP.audio.el.currentTime = ((e.clientX - r.left) / r.width) * CP.audio.el.duration;
  });
  const out = [box];
  if (v.state === 'wait') out.push(h('div', { class: 'vm-text muted small', text: tr('расшифровка...') }));
  else if (v.text) out.push(h('div', { class: 'vm-text' }, linkify(v.text)));
  return out;
}

async function voiceToggle(m) {
  if (CP.audio && CP.audio.id === m.id) {
    if (CP.audio.el.paused) CP.audio.el.play();
    else CP.audio.el.pause();
    return;
  }
  if (CP.audio) CP.audio.el.pause();
  let url = CP.voiceUrls.get(m.id);
  if (!url) {
    try {
      url = await call(studio.chat.voiceGet(m.id));
    } catch (err) {
      toast(err.code === 'network' || err.code === 'timeout' ? tr('Нет связи, голосовое не загрузилось.') : errText(err.code));
      return;
    }
    CP.voiceUrls.set(m.id, url);
    if (CP.voiceUrls.size > 40) CP.voiceUrls.delete(CP.voiceUrls.keys().next().value);
  }
  if (typeof sayStop === 'function') sayStop();
  const el = new Audio(url);
  CP.audio = { el, id: m.id };
  const draw = () => {
    for (const box of document.querySelectorAll('[data-vm="' + m.id + '"]')) {
      const on = CP.audio && CP.audio.id === m.id && !el.paused;
      const b = box.querySelector('.vm-play');
      b.classList.toggle('is-on', on);
      b.innerHTML = on ? '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>';
      const d = el.duration && Number.isFinite(el.duration) ? el.duration : m.voice.dur / 1000;
      box.querySelector('.vm-bar i').style.width = Math.min(100, (el.currentTime / (d || 1)) * 100) + '%';
      box.querySelector('.vm-time').textContent = on || el.currentTime ? clipDur(el.currentTime * 1000) : clipDur(m.voice.dur);
    }
  };
  el.addEventListener('timeupdate', draw);
  el.addEventListener('play', draw);
  el.addEventListener('pause', draw);
  el.addEventListener('ended', () => {
    el.currentTime = 0;
    draw();
  });
  el.play().catch(() => toast(tr('Не получилось проиграть запись.')));
}

// ---------- действия у сообщения ----------

function startReply(m) {
  CP.reply = m;
  drawReplyBar();
  $('composer-text').focus();
}

function drawReplyBar() {
  const bar = $('composer-reply');
  bar.innerHTML = '';
  const m = CP.reply;
  bar.hidden = !m || m.room !== S.room;
  if (bar.hidden) return;
  const u = S.users.get(m.user);
  const text = m.sticker ? tr('стикер') : m.voice ? tr('голосовое сообщение') : m.text || (m.images && m.images.length ? tr('картинка') : '');
  bar.append(
    h('div', { class: 'reply-bar-body' }, h('span', { class: 'msg-reply-name', text: tr('Ответ ') + (u ? u.name : '') }), h('span', { class: 'msg-reply-text' }, richBits(text.length > 160 ? text.slice(0, 160) + '...' : text))),
    h('button', { class: 'mini', type: 'button', title: tr('Не отвечать (Esc)'), text: 'x', onclick: cancelReply }),
  );
}

function cancelReply() {
  CP.reply = null;
  drawReplyBar();
}

// Дойти до сообщения: открыть комнату и подгружать историю, пока оно не найдётся.
async function jumpTo(room, id) {
  if (S.view !== 'chat') setView('chat');
  if (S.room !== room) await openRoom(room);
  for (let i = 0; i < 20; i++) {
    const list = S.msgs.get(room);
    if (list && list.has(id)) break;
    if (!S.more.get(room) || !list || !list.size) break;
    await loadHistory(room, Math.min(...list.keys()));
  }
  renderLog();
  const row = $('log').querySelector('.msg[data-id="' + id + '"]');
  if (!row) {
    toast(tr('Сообщение не найдено. Возможно, его удалили.'));
    return;
  }
  row.scrollIntoView({ block: 'center' });
  row.classList.add('is-flash');
  setTimeout(() => row.classList.remove('is-flash'), 1600);
}

// ---------- панель эмодзи и стикеров ----------

function closePicker() {
  if (!CP.picker) return;
  CP.picker.remove();
  CP.picker = null;
  document.removeEventListener('pointerdown', pickerOutside, true);
}

function pickerOutside(e) {
  if (CP.picker && !CP.picker.contains(e.target) && !e.target.closest('.emoji-btn')) closePicker();
}

function placePicker(box, anchor) {
  document.body.append(box);
  const r = anchor.getBoundingClientRect();
  const bw = box.offsetWidth;
  const bh = box.offsetHeight;
  box.style.left = Math.max(8, Math.min(window.innerWidth - bw - 8, r.right - bw)) + 'px';
  box.style.top = (r.top - bh - 6 > 8 ? r.top - bh - 6 : Math.min(window.innerHeight - bh - 8, r.bottom + 6)) + 'px';
  CP.picker = box;
  document.addEventListener('pointerdown', pickerOutside, true);
}

// Поле поиска по названиям внутри панели.
function emoMatch(e, q) {
  if (!q) return true;
  q = q.toLowerCase();
  return e.id.includes(q) || e.name.toLowerCase().includes(q) || e.keys.some((k) => k.toLowerCase().includes(q));
}

// mode: 'text' (вставить в поле), 'react' (реакция на сообщение), 'sticker' сразу открыть стикеры.
function openPicker(anchor, { onEmoji, onSticker, tab = 'emoji' }) {
  if (CP.picker) {
    closePicker();
    return;
  }
  const box = h('div', { class: 'emo-picker' });
  const search = h('input', { class: 'emo-search', placeholder: tr('Поиск'), maxlength: '30' });
  const tabs = h('div', { class: 'emo-tabs' });
  const grid = h('div', { class: 'emo-grid' });
  let cur = onSticker ? tab : 'emoji';
  let stickerSet = localStorage.getItem('tw:sticker-set') || '';
  const draw = () => {
    grid.innerHTML = '';
    grid.className = 'emo-grid' + (cur === 'sticker' ? ' is-stickers' : '');
    const q = search.value.trim();
    if (cur === 'emoji') {
      const own = EMO.list.filter((e) => e.kind === 'emoji' && emoMatch(e, q));
      for (const e of own) grid.append(h('button', { class: 'emo-cell', type: 'button', title: e.name, onclick: () => onEmoji(':' + e.id + ':') }, emoImg(e.id)));
      if (!q) for (const ch of STD_EMOJI) grid.append(h('button', { class: 'emo-cell emo-std', type: 'button', text: ch, onclick: () => onEmoji(ch) }));
    } else {
      // Наборы стикеров (Тви, Юна): переключатель над сеткой. При поиске ищем во всех.
      const sets = EMO.sets.filter((t) => EMO.list.some((e) => e.set === t.id));
      if (!sets.some((t) => t.id === stickerSet)) stickerSet = sets[0] ? sets[0].id : '';
      if (sets.length > 1 && !q) {
        const row = h('div', { class: 'emo-sets' });
        for (const t of sets) row.append(h('button', { class: 'emo-set' + (t.id === stickerSet ? ' is-on' : ''), type: 'button', text: tr(t.name), onclick: () => {
          stickerSet = t.id;
          localStorage.setItem('tw:sticker-set', t.id);
          draw();
        } }));
        grid.append(row);
      }
      const list = EMO.list.filter((e) => emoMatch(e, q) && (q || sets.length < 2 || e.set === stickerSet));
      for (const e of list) grid.append(h('button', { class: 'emo-cell emo-big', type: 'button', title: e.name, onclick: () => onSticker(e.id) }, emoImg(e.id, 'sticker')));
      if (!list.length) grid.append(h('div', { class: 'muted small emo-empty', text: EMO.list.length ? tr('Ничего не нашлось.') : tr('Набор стикеров появится в следующем обновлении приложения.') }));
    }
  };
  if (onSticker) {
    for (const [id, name] of [['emoji', tr('Эмодзи')], ['sticker', tr('Стикеры')]]) {
      tabs.append(h('button', { class: 'emo-tab' + (cur === id ? ' is-on' : ''), type: 'button', text: name, onclick: (e) => {
        cur = id;
        for (const b of tabs.children) b.classList.toggle('is-on', b === e.currentTarget);
        draw();
      } }));
    }
  }
  search.addEventListener('input', draw);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePicker();
  });
  box.append(onSticker ? tabs : null, search, grid);
  draw();
  placePicker(box, anchor);
  setTimeout(() => search.focus(), 20);
}

function openReactPicker(m, anchor) {
  if (CP.picker) closePicker();
  const box = h('div', { class: 'emo-picker emo-quick' });
  const row = h('div', { class: 'emo-grid' });
  for (const ch of QUICK_REACTIONS) row.append(h('button', { class: 'emo-cell emo-std', type: 'button', text: ch, onclick: () => (closePicker(), toggleReact(m, ch)) }));
  for (const e of EMO.list.filter((x) => x.kind === 'emoji').slice(0, 16)) {
    row.append(h('button', { class: 'emo-cell', type: 'button', title: e.name, onclick: () => (closePicker(), toggleReact(m, ':' + e.id + ':')) }, emoImg(e.id)));
  }
  row.append(h('button', { class: 'emo-cell emo-more', type: 'button', title: tr('Все эмодзи'), text: '...', onclick: () => {
    closePicker();
    openPicker(anchor, { onEmoji: (e) => (closePicker(), toggleReact(m, e)) });
  } }));
  box.append(row);
  placePicker(box, anchor);
}

function toggleReact(m, e) {
  const cur = (S.msgs.get(m.room) || new Map()).get(m.id) || m;
  const r = (cur.reactions || []).find((x) => x.e === e);
  react(cur, e, !(r && r.u.includes(S.me.id)));
}

// Вставка в поле ввода туда, где курсор.
function insertAtCursor(ta, text) {
  const a = ta.selectionStart ?? ta.value.length;
  const b = ta.selectionEnd ?? ta.value.length;
  const before = ta.value.slice(0, a);
  const pre = before && !/\s$/.test(before) && text.startsWith(':') ? ' ' : '';
  ta.value = before + pre + text + ta.value.slice(b);
  const pos = (before + pre + text).length;
  ta.focus();
  ta.setSelectionRange(pos, pos);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

async function sendSticker(room, id) {
  closePicker();
  const reply = CP.reply && CP.reply.room === room ? CP.reply.id : 0;
  const cid = newCid();
  CHAT_PENDING.set(cid, { cid, room, text: '', sticker: id, reply, ts: Date.now(), failed: '' });
  const ok = await call(studio.chat.send({ t: 'send', room, sticker: id, reply, cid })).catch(() => false);
  if (!ok) {
    CHAT_PENDING.delete(cid);
    toast(tr('Слишком много неотправленных сообщений. Подождите, пока вернётся связь.'));
    return;
  }
  if (reply) cancelReply();
  redrawRoom(room);
}

// ---------- подсказка @ ----------

function mentionQuery(ta) {
  const pos = ta.selectionStart;
  const before = ta.value.slice(0, pos);
  const m = /(^|[\s(])@([a-zA-Zа-яА-ЯёЁ0-9_.-]{0,24})$/.exec(before);
  return m ? { start: pos - m[2].length - 1, q: m[2].toLowerCase() } : null;
}

function closeMention() {
  if (CP.mention) CP.mention.box.remove();
  CP.mention = null;
}

function drawMention(ta) {
  const mq = mentionQuery(ta);
  if (!mq || !S.me) return closeMention();
  const users = [...S.users.values()].filter((u) => u.id !== S.me.id && (!mq.q || u.login.toLowerCase().startsWith(mq.q) || u.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(mq.q))));
  const items = users.slice(0, 6).map((u) => ({ login: u.login, label: u.name, sub: '@' + u.login, user: u }));
  if (!mq.q || tr('все').startsWith(mq.q) || 'all'.startsWith(mq.q)) items.push({ login: tr('все'), label: tr('Все'), sub: tr('уведомить всех в комнате') });
  if (!items.length) return closeMention();
  if (!CP.mention) {
    CP.mention = { box: h('div', { class: 'mention-pop' }), i: 0 };
    $('composer').before(CP.mention.box);
  }
  CP.mention.items = items;
  CP.mention.start = mq.start;
  CP.mention.i = Math.min(CP.mention.i, items.length - 1);
  const box = CP.mention.box;
  box.innerHTML = '';
  items.forEach((it, i) => {
    box.append(h('button', { class: 'mention-item' + (i === CP.mention.i ? ' is-on' : ''), type: 'button', onpointerdown: (e) => (e.preventDefault(), pickMention(ta, i)) },
      it.user ? avatar(it.user, 22) : h('span', { class: 'mention-all', text: '@' }),
      h('span', { text: it.label }), h('span', { class: 'muted small', text: it.sub })));
  });
}

function pickMention(ta, i) {
  const it = CP.mention && CP.mention.items[i];
  if (!it) return;
  const pos = ta.selectionStart;
  const before = ta.value.slice(0, CP.mention.start) + '@' + it.login + ' ';
  ta.value = before + ta.value.slice(pos);
  ta.setSelectionRange(before.length, before.length);
  closeMention();
  ta.focus();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

{
  const ta = $('composer-text');
  ta.addEventListener('input', () => drawMention(ta));
  ta.addEventListener('click', () => drawMention(ta));
  ta.addEventListener('blur', () => setTimeout(closeMention, 150));
  // Перехватываем Enter и стрелки раньше обработчика отправки в app.js.
  ta.addEventListener('keydown', (e) => {
    if (CP.mention) {
      const n = CP.mention.items.length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        CP.mention.i = (CP.mention.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
        drawMention(ta);
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        pickMention(ta, CP.mention.i);
      } else if (e.key === 'Escape') {
        closeMention();
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.key === 'Escape' && CP.reply) {
      cancelReply();
      e.preventDefault();
    } else if (e.key === 'ArrowUp' && !ta.value && S.me) {
      // Стрелка вверх в пустом поле: изменить своё последнее сообщение, как в мессенджерах.
      const mine = [...(S.msgs.get(S.room) || new Map()).values()].filter((m) => m.user === S.me.id && m.text && !m.sticker && !m.voice);
      if (mine.length) {
        S.editing = mine.reduce((a, b) => (a.id > b.id ? a : b)).id;
        renderLog();
        e.preventDefault();
      }
    }
  }, true);
}

// ---------- кнопки у поля ввода ----------

{
  const form = $('composer');
  const send = form.querySelector('button[type="submit"]');
  const emo = h('button', { class: 'btn btn-ico emoji-btn', type: 'button', title: tr('Эмодзи и стикеры') });
  emo.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1 1.3 2.2 2 3.5 2s2.5-.7 3.5-2M9 9.5h.01M15 9.5h.01"/></svg>';
  emo.addEventListener('click', () => openPicker(emo, {
    onEmoji: (e) => insertAtCursor($('composer-text'), e),
    onSticker: (id) => sendSticker(S.room, id),
  }));
  const vm = h('button', { class: 'btn btn-ico vm-rec-btn', type: 'button', title: tr('Голосовое сообщение: зажмите и говорите, отпустите, чтобы отправить. Или нажмите, скажите и нажмите ещё раз. Esc отменить.') });
  vm.innerHTML = VM_ICON;
  bindVoiceRecord(vm);
  send.before(emo, vm);
  $('composer').before(h('div', { class: 'reply-bar', id: 'composer-reply', hidden: true }));
  // Поиск по чату в шапке.
  const head = document.querySelector('.view-chat .chat-head');
  const sb = h('button', { class: 'btn btn-ico btn-s chat-search-btn', type: 'button', title: tr('Поиск по чату (Ctrl+F)') });
  sb.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg>';
  sb.addEventListener('click', openSearch);
  head.append(sb);
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'f' && (e.ctrlKey || e.metaKey) && S.view === 'chat' && S.me) {
    e.preventDefault();
    openSearch();
  }
});

// ---------- голосовые: запись ----------

// Зажал и держит: запись до отпускания. Короткое нажатие: запись до второго нажатия.
function bindVoiceRecord(btn) {
  let downAt = 0;
  let fresh = false; // это нажатие начало запись
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    btn.setPointerCapture(e.pointerId);
    fresh = false;
    if (CP.rec && CP.rec.state === 'rec') {
      vmStop(false);
      return;
    }
    if (CP.rec) return;
    downAt = Date.now();
    fresh = true;
    vmStart(btn);
  });
  btn.addEventListener('pointerup', () => {
    if (!CP.rec || !fresh || Date.now() - downAt <= 400) return;
    if (CP.rec.state === 'rec') vmStop(false);
    else CP.rec.stopOnReady = true;
  });
}

async function vmStart(btn) {
  if (typeof MIC !== 'undefined' && MIC.state !== 'idle') return;
  const room = S.room;
  const reply = CP.reply && CP.reply.room === room ? CP.reply.id : 0;
  CP.rec = { state: 'starting', btn, room, reply, chunks: [], cancel: false, stopOnReady: false };
  if (typeof sayStop === 'function') sayStop();
  if (CP.audio) CP.audio.el.pause();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    CP.rec = null;
    toast(tr('Нет доступа к микрофону. Проверьте, что он подключён и разрешён: Параметры Windows, Конфиденциальность, Микрофон.'));
    return;
  }
  const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32000 });
  Object.assign(CP.rec, { rec, stream, state: 'rec', at: Date.now() });
  rec.ondataavailable = (e) => e.data && e.data.size && CP.rec && CP.rec.chunks.push(e.data);
  rec.onstop = vmDone;
  rec.start(1000);
  vmUI();
  CP.rec.timer = setInterval(() => {
    vmUI();
    if (CP.rec && Date.now() - CP.rec.at > VM_MAX) vmStop(false);
  }, 250);
  if (CP.rec.stopOnReady) vmStop(false);
}

function vmUI() {
  const r = CP.rec;
  const strip = $('vm-strip') || h('div', { class: 'vm-strip', id: 'vm-strip' });
  if (!r || r.state !== 'rec') {
    strip.remove();
    for (const b of document.querySelectorAll('.vm-rec-btn')) {
      b.classList.remove('is-rec');
      b.innerHTML = VM_ICON;
    }
    return;
  }
  if (!strip.isConnected) {
    strip.append(h('i', { class: 'vm-dot' }), h('span', { class: 'vm-strip-time' }), h('span', { class: 'muted small', text: tr('Запись. Отпустите или нажмите ещё раз, чтобы отправить.') }),
      h('button', { class: 'mini', type: 'button', text: tr('отмена'), onclick: () => vmStop(true) }));
    $('composer').before(strip);
  }
  strip.querySelector('.vm-strip-time').textContent = clipDur(Date.now() - r.at);
  r.btn.classList.add('is-rec');
  r.btn.textContent = clipDur(Date.now() - r.at);
}

function vmStop(cancel) {
  const r = CP.rec;
  if (!r || r.state !== 'rec') return;
  r.cancel = cancel;
  r.dur = Date.now() - r.at;
  r.state = 'stopping';
  clearInterval(r.timer);
  try {
    r.rec.stop();
  } catch {
    vmDone();
  }
  for (const t of r.stream.getTracks()) t.stop();
  vmUI();
}

async function vmDone() {
  const r = CP.rec;
  CP.rec = null;
  vmUI();
  if (!r) return;
  const blob = new Blob(r.chunks, { type: 'audio/webm' });
  if (r.cancel) return;
  if (r.dur < 700 || blob.size < 400) {
    toast(tr('Слишком коротко. Зажмите кнопку и говорите, отпустите, когда закончите.'));
    return;
  }
  const cid = newCid().replace(/[^a-z0-9]/g, '');
  CHAT_PENDING.set(cid, { cid, room: r.room, text: '', voice: true, dur: r.dur, reply: r.reply, ts: Date.now(), failed: '' });
  try {
    await call(studio.chat.voice(cid, r.room, new Uint8Array(await blob.arrayBuffer()), r.dur, r.reply));
    if (r.reply && CP.reply && CP.reply.id === r.reply) cancelReply();
  } catch (err) {
    CHAT_PENDING.delete(cid);
    toast(err.code === 'queue_full' ? tr('Голосовых без связи накопилось слишком много. Подождите, пока они уйдут.') : errText(err.code));
  }
  redrawRoom(r.room);
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && CP.rec && CP.rec.state === 'rec') {
    e.preventDefault();
    vmStop(true);
  }
});

// ---------- поиск ----------

function openSearch() {
  if (document.querySelector('.chat-search')) {
    document.querySelector('.chat-search input').focus();
    return;
  }
  const input = h('input', { placeholder: tr('Что найти: слово из сообщения или расшифровки голосового'), maxlength: '100' });
  const scope = h('select', {}, h('option', { value: 'all', text: tr('Во всех чатах') }), h('option', { value: 'room', text: tr('В этой комнате') }));
  const list = h('div', { class: 'chat-search-list' });
  const close = h('button', { class: 'mini', type: 'button', title: tr('Закрыть (Esc)'), text: 'x' });
  const panel = h('div', { class: 'chat-search' }, h('div', { class: 'row gap-s' }, input, scope, close), list);
  const done = () => panel.remove();
  close.addEventListener('click', done);
  let timer = null;
  let seq = 0;
  const run = async () => {
    const q = input.value.trim();
    list.innerHTML = '';
    if (q.length < 2) return;
    const my = ++seq;
    list.append(h('div', { class: 'muted small', text: tr('Ищу...') }));
    try {
      const r = await call(studio.chat.search(q, scope.value === 'room' ? S.room : ''));
      if (my !== seq) return;
      list.innerHTML = '';
      if (!r.messages.length) list.append(h('div', { class: 'muted small', text: tr('Ничего не нашлось.') }));
      for (const m of r.messages) list.append(searchRow(m, q, done));
    } catch (err) {
      if (my !== seq) return;
      list.innerHTML = '';
      list.append(h('div', { class: 'muted small', text: err.code === 'network' || err.code === 'timeout' ? tr('Нет связи с сервером. Поиск работает только онлайн.') : errText(err.code) }));
    }
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 350);
  });
  scope.addEventListener('change', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') done();
    if (e.key === 'Enter') run();
  });
  document.querySelector('.view-chat .chat').append(panel);
  input.focus();
}

function searchRow(m, q, done) {
  const u = S.users.get(m.user) || { name: tr('Удалённый пользователь') };
  const text = m.text || (m.voice && m.voice.text ? tr('голосовое: ') + m.voice.text : '');
  const low = text.toLowerCase();
  const at = low.indexOf(q.toLowerCase());
  const from = Math.max(0, at - 50);
  const piece = (from ? '...' : '') + text.slice(from, at < 0 ? 160 : at + q.length + 90);
  const parts = [];
  const pl = piece.toLowerCase();
  const i = pl.indexOf(q.toLowerCase());
  if (i >= 0) parts.push(piece.slice(0, i), h('mark', { text: piece.slice(i, i + q.length) }), piece.slice(i + q.length));
  else parts.push(piece);
  return h('button', { class: 'search-row', type: 'button', onclick: () => {
    done();
    jumpTo(m.room, m.id);
  } },
    h('div', { class: 'search-head' }, h('span', { class: 'msg-name', text: u.name }), h('span', { class: 'muted small', text: roomTitle(m.room) + ', ' + dayLabel(m.ts).toLowerCase() + ' ' + timeOf(m.ts) })),
    h('div', { class: 'search-text', text: '' }, ...parts));
}

// ---------- события сервера ----------

studio.chat.onEvent((ev) => {
  if (!S.me) return;
  if (ev.t === 'react' || ev.t === 'voice') {
    const list = S.msgs.get(ev.room);
    const m = list && list.get(ev.id);
    if (m) {
      if (ev.t === 'react') m.reactions = ev.reactions;
      else m.voice = ev.voice;
      if (ev.room === S.room && S.view === 'chat') renderLog();
      saveCacheSoon();
    }
  } else if (ev.t === 'msg' && ev.m) {
    const m = ev.m;
    if (m.user !== S.me.id && mentionsMe(m.text)) {
      const visible = m.room === S.room && S.view === 'chat' && document.hasFocus();
      const r = S.rooms.get(m.room);
      if (r && !visible) {
        r.mentions = (r.mentions || 0) + 1;
        renderSide();
      }
      if (!visible && typeof uiSound === 'function') uiSound('message');
    }
    saveCacheSoon();
  } else if (ev.t === 'edit' || ev.t === 'delete') {
    saveCacheSoon();
  }
});

// ---------- история на диске ----------

function saveCacheSoon() {
  clearTimeout(CP.cacheTimer);
  CP.cacheTimer = setTimeout(saveCacheNow, 4000);
}

function saveCacheNow() {
  if (!S.me) return;
  const msgs = {};
  for (const [room, list] of S.msgs) {
    if (room.startsWith('card:') || room.startsWith('ticket:')) continue;
    msgs[room] = [...list.values()].sort((a, b) => a.id - b.id).slice(-300);
  }
  studio.chat.cacheSave({ me: S.me, users: [...S.users.values()], rooms: [...S.rooms.values()], msgs }).catch(() => {});
}
window.addEventListener('beforeunload', saveCacheNow);

// Запуск без связи: показать то, что сохранилось. true, если было что показать.
async function loadChatCache() {
  if (S.me) return false;
  let c;
  try {
    c = await call(studio.chat.cacheLoad());
  } catch {
    return false;
  }
  if (!c || !c.me || S.me) return false;
  S.me = c.me;
  S.users = new Map(c.users.map((u) => [u.id, { ...u, online: false }]));
  S.rooms = new Map(c.rooms.map((r) => [r.id, roomLocal(r)]));
  S.msgs.clear();
  for (const [room, list] of Object.entries(c.msgs || {})) {
    S.msgs.set(room, new Map(list.map((m) => [m.id, m])));
    S.more.set(room, true);
    S.stale.add(room);
  }
  $('rail-admin').hidden = S.me.role !== 'admin';
  renderMeBadge();
  if (!S.rooms.has(S.room) && !S.room.startsWith('dm:')) S.room = 'work';
  renderSide();
  renderHeader();
  renderLog({ stick: true });
  return true;
}

// Сообщения, которые не ушли до закрытия приложения: снова показать "отправляется".
async function loadPendingFromDisk() {
  try {
    const p = await call(studio.chat.pending());
    for (const o of p.queue) {
      if (!CHAT_PENDING.has(o.cid)) CHAT_PENDING.set(o.cid, { cid: o.cid, room: o.room, text: o.text || '', images: o.images, sticker: o.sticker, reply: o.reply, ts: Date.now(), failed: '' });
    }
    for (const v of p.voice) {
      if (!CHAT_PENDING.has(v.cid)) CHAT_PENDING.set(v.cid, { cid: v.cid, room: v.room, text: '', voice: true, dur: v.dur, reply: v.reply, ts: v.ts, failed: '' });
    }
    if (p.queue.length || p.voice.length) redrawRoom(S.room);
  } catch {
    /* без очереди */
  }
}

// Свежая страница истории поверх сохранённой: то, чего нет в свежей странице внутри
// её диапазона, удалили, пока нас не было. Разрыв между ними: оставляем только свежую.
function mergeFresh(room, fresh) {
  const list = S.msgs.get(room) || new Map();
  if (!fresh.length) {
    list.clear();
    S.msgs.set(room, list);
    return;
  }
  const ids = new Set(fresh.map((m) => m.id));
  const lo = Math.min(...ids);
  const known = [...list.keys()];
  const gap = fresh.length >= 50 && known.length && Math.max(...known) < lo;
  if (gap) list.clear();
  for (const id of known) if (id >= lo && !ids.has(id)) list.delete(id);
  for (const m of fresh) list.set(m.id, m);
  S.msgs.set(room, list);
}
