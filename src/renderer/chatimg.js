'use strict';
// Картинки в чате: сжатие в webp, загрузка, показ в сообщении и на весь экран.
//
// Картинку можно прикрепить кнопкой, вставить из буфера (Ctrl+V) или перетащить в поле ввода.
// Перед загрузкой она пережимается здесь же: длинная сторона до 1920, webp.
// В общих комнатах ("Рабочая зона", "Свободные темы") картинок нет, там только текст:
// для картинок есть подчаты, личные переписки и обсуждения карточек.

const CI = { cache: new Map(), loading: new Map() };
const CI_MAX = 6;
const CI_ICON = '<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01"/></svg>';

const imagesAllowedIn = (room) => !!room && room !== 'work' && room !== 'free';

// В webp: длинная сторона до 1920, если вышло больше 2,9 МБ, меньше и хуже.
async function chatWebP(blob) {
  const bmp = await createImageBitmap(blob);
  for (const [side, q] of [[1920, 0.82], [1600, 0.74], [1280, 0.66], [1000, 0.6]]) {
    const scale = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/webp', q);
    const b64 = url.slice(url.indexOf(',') + 1);
    if (b64.length * 0.75 <= 2.9 * 1024 * 1024) return { url, b64, w: c.width, h: c.height };
  }
  throw Object.assign(new Error('bad_image'), { code: 'bad_image' });
}

// Картинка с сервера (data:), с небольшим кэшем.
function chatImgUrl(id) {
  if (CI.cache.has(id)) return Promise.resolve(CI.cache.get(id));
  if (!CI.loading.has(id)) {
    CI.loading.set(id, call(studio.chatImages.get(id)).then((url) => {
      CI.loading.delete(id);
      CI.cache.set(id, url);
      if (CI.cache.size > 150) CI.cache.delete(CI.cache.keys().next().value);
      return url;
    }, (err) => {
      CI.loading.delete(id);
      throw err;
    }));
  }
  return CI.loading.get(id);
}

// Сетка картинок под текстом сообщения.
function msgImages(m) {
  if (!m.images || !m.images.length) return null;
  const n = m.images.length;
  const box = h('div', { class: 'msg-images n' + Math.min(n, 4) });
  m.images.forEach((im, i) => {
    const tile = h('button', { class: 'msg-img', type: 'button', title: tr('Открыть'), onclick: () => openLightbox(m.images, i) });
    if (n === 1 && im.w && im.h) tile.style.aspectRatio = im.w + ' / ' + im.h;
    tile.append(h('span', { class: 'sk msg-img-sk' }));
    chatImgUrl(im.id).then((url) => {
      tile.innerHTML = '';
      tile.append(h('img', { src: url, alt: '', draggable: 'false' }));
    }, () => {
      tile.innerHTML = '';
      tile.append(h('span', { class: 'muted small', text: tr('картинка удалена') }));
    });
    box.append(tile);
  });
  return box;
}

// ---------- просмотр на весь экран ----------

function openLightbox(list, start) {
  let i = start;
  const img = h('img', { class: 'lb-img', alt: '' });
  const count = h('span', { class: 'lb-count' });
  const prev = h('button', { class: 'lb-nav lb-prev', type: 'button', title: tr('Предыдущая'), text: '<' });
  const next = h('button', { class: 'lb-nav lb-next', type: 'button', title: tr('Следующая'), text: '>' });
  const close = h('button', { class: 'lb-close', type: 'button', title: tr('Закрыть (Esc)'), text: 'x' });
  const box = h('div', { class: 'lightbox', role: 'dialog' }, img, prev, next, close, count);
  const show = () => {
    img.removeAttribute('src');
    chatImgUrl(list[i].id).then((url) => {
      img.src = url;
    }, () => {});
    count.textContent = list.length > 1 ? i + 1 + tr(' из ') + list.length : '';
    prev.hidden = next.hidden = list.length < 2;
  };
  const go = (d) => {
    i = (i + d + list.length) % list.length;
    show();
  };
  const done = () => {
    box.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') done();
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  prev.addEventListener('click', () => go(-1));
  next.addEventListener('click', () => go(1));
  close.addEventListener('click', done);
  box.addEventListener('click', (e) => {
    if (e.target === box) done();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(box);
  show();
}

// ---------- вложения в поле ввода ----------

// Attacher: картинки, которые ждут отправки. strip: куда рисовать миниатюры.
class Attacher {
  constructor(strip, onChange) {
    this.strip = strip;
    this.onChange = onChange || (() => {});
    this.items = []; // { url, b64, w, h, id }
    this.busy = false;
  }

  get count() {
    return this.items.length;
  }

  async add(files) {
    const list = [...files].filter((f) => f && /^image\//.test(f.type));
    if (!list.length) return;
    if (this.items.length + list.length > CI_MAX) toast(tr('В одном сообщении до ') + CI_MAX + tr(' картинок.'));
    for (const f of list.slice(0, CI_MAX - this.items.length)) {
      try {
        this.items.push(await chatWebP(f));
      } catch {
        toast(tr('Не получилось прочитать картинку. Подойдут png, jpg, webp, gif.'));
      }
      this.render();
    }
  }

  remove(i) {
    this.items.splice(i, 1);
    this.render();
  }

  clear() {
    this.items = [];
    this.render();
  }

  render() {
    this.strip.innerHTML = '';
    this.strip.hidden = !this.items.length;
    this.items.forEach((it, i) => {
      this.strip.append(h('div', { class: 'att' },
        h('img', { src: it.url, alt: '' }),
        h('button', { class: 'att-x', type: 'button', title: tr('Убрать'), text: 'x', onclick: () => this.remove(i) })));
    });
    this.onChange();
  }

  // Загрузить на сервер для комнаты. Уже загруженные второй раз не грузятся.
  async upload(room) {
    const ids = [];
    for (const it of this.items) {
      if (!it.id || it.room !== room) {
        const r = await call(studio.chatImages.upload(room, it.b64, it.w, it.h));
        it.id = r.id;
        it.room = room;
      }
      ids.push(it.id);
    }
    return ids;
  }
}

// Кнопка "картинка", вставка из буфера и перетаскивание в поле ввода.
function bindAttach({ input, dropZone, button, attacher, allowed }) {
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/bmp', multiple: true, hidden: true });
  file.addEventListener('change', () => {
    attacher.add(file.files);
    file.value = '';
  });
  button.after(file);
  button.innerHTML = CI_ICON;
  button.addEventListener('click', () => {
    if (allowed()) file.click();
  });
  input.addEventListener('paste', (e) => {
    const imgs = [...(e.clipboardData ? e.clipboardData.files : [])].filter((f) => /^image\//.test(f.type));
    if (!imgs.length) return;
    e.preventDefault();
    if (!allowed()) {
      toast(tr('В общих комнатах только текст. Картинки можно в подчатах и личных сообщениях.'));
      return;
    }
    attacher.add(imgs);
  });
  dropZone.addEventListener('dragover', (e) => {
    if (!allowed() || !e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    dropZone.classList.add('drop-on');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drop-on'));
  dropZone.addEventListener('drop', (e) => {
    dropZone.classList.remove('drop-on');
    if (!allowed() || !e.dataTransfer) return;
    e.preventDefault();
    attacher.add(e.dataTransfer.files);
  });
}

// Сообщения, которые ещё не подтвердил сервер:
// cid -> { cid, room, text, images, sticker, voice, dur, reply, ts, failed }.
// Без связи они ждут в очереди приложения (и на диске, если приложение закрыть) и уходят
// сами, когда сеть вернётся; в переписке видны внизу с пометкой "отправляется".
const CHAT_PENDING = new Map();

const newCid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

// Перерисовать переписку, где показано это сообщение.
function redrawRoom(room) {
  if (room.startsWith('card:')) {
    if (typeof renderTopicLog === 'function') renderTopicLog(true);
  } else if (room.startsWith('ticket:')) {
    if (typeof renderTicketLog === 'function') renderTicketLog(true);
  } else if (typeof S !== 'undefined' && room === S.room && typeof renderLog === 'function') {
    renderLog({ stick: true });
  }
}

// Строки для конца переписки: свои сообщения, которые ещё в пути.
function pendingRows(room, size = 36) {
  const rows = [];
  for (const p of CHAT_PENDING.values()) {
    if (p.room !== room) continue;
    const row = h('div', { class: 'msg mine is-pending' + (p.failed ? ' is-failed' : '') });
    row.append(avatar(S.me, size));
    const body = h('div', { class: 'msg-body' });
    const note = p.failed ? tr('не отправлено: ') + errText(p.failed) : tr('отправляется...');
    body.append(h('div', { class: 'msg-head' }, h('span', { class: 'msg-name', text: S.me.name }), h('span', { class: 'msg-time', text: note })));
    if (p.reply && typeof replyQuote === 'function') {
      const list = typeof S !== 'undefined' && S.msgs.get(p.room);
      const orig = list && list.get(p.reply);
      if (orig) body.append(replyQuote({ room: p.room, reply: { id: orig.id, user: orig.user, text: orig.text, sticker: orig.sticker, voice: !!orig.voice } }));
    }
    if (p.text) body.append(h('div', { class: 'msg-text' }, linkify(p.text)));
    if (p.sticker && typeof stickerView === 'function') body.append(stickerView(p.sticker));
    if (p.voice) body.append(h('div', { class: 'muted small', text: tr('голосовое ') + clipDur(p.dur || 0) }));
    if (p.images && p.images.length) body.append(h('div', { class: 'muted small', text: tr('картинок: ') + p.images.length }));
    if (p.failed) {
      body.append(
        h('div', { class: 'pending-actions' },
          p.voice ? null : h('button', { class: 'mini', type: 'button', text: tr('ещё раз'), onclick: () => resendPending(p.cid) }),
          h('button', { class: 'mini', type: 'button', text: tr('убрать'), onclick: () => dropPending(p.cid) }),
        ),
      );
    }
    row.append(body);
    rows.push(row);
  }
  return rows;
}

async function resendPending(cid) {
  const p = CHAT_PENDING.get(cid);
  if (!p) return;
  p.failed = '';
  redrawRoom(p.room);
  const ok = await call(studio.chat.send({ t: 'send', room: p.room, text: p.text, images: p.images, sticker: p.sticker, reply: p.reply, cid })).catch(() => false);
  if (!ok) {
    p.failed = 'network';
    redrawRoom(p.room);
  }
}

function dropPending(cid) {
  const p = CHAT_PENDING.get(cid);
  if (!p) return;
  CHAT_PENDING.delete(cid);
  studio.chat.drop(cid);
  redrawRoom(p.room);
}

// chatimg.js подключён раньше app.js, home.js и bugs.js: этот обработчик срабатывает первым,
// и к их перерисовке "отправляется" уже убрано.
studio.chat.onEvent((ev) => {
  let cid = '';
  if (ev.t === 'msg' && ev.m && ev.m.cid) cid = ev.m.cid;
  else if (ev.t === 'ack') cid = ev.cid;
  if (cid) {
    const p = CHAT_PENDING.get(cid);
    if (p) {
      CHAT_PENDING.delete(cid);
      if (ev.t === 'ack') redrawRoom(p.room);
    }
    return;
  }
  if (ev.t === 'unsent') {
    const p = CHAT_PENDING.get(ev.cid);
    if (!p) return;
    p.failed = ev.code || 'server';
    redrawRoom(p.room);
  }
});

// Отправка сообщения с картинками: загрузить, потом отправить. true, если сообщение принято
// в отправку. Без связи оно ждёт в очереди и уйдёт само, поэтому поле ввода можно очищать.
// extra.reply: id сообщения, на которое это ответ.
async function sendWithImages(room, text, attacher, extra = {}) {
  if (!text && !attacher.count) return false;
  if (attacher.busy) return false;
  attacher.busy = true;
  try {
    const images = attacher.count ? await attacher.upload(room) : undefined;
    const cid = newCid();
    const reply = extra.reply || 0;
    CHAT_PENDING.set(cid, { cid, room, text, images, reply, ts: Date.now(), failed: '' });
    const ok = await call(studio.chat.send({ t: 'send', room, text, images, reply, cid }));
    if (!ok) {
      CHAT_PENDING.delete(cid);
      toast(tr('Слишком много неотправленных сообщений. Подождите, пока вернётся связь.'));
      return false;
    }
    redrawRoom(room);
    attacher.clear();
    if (typeof questHit === 'function') questHit('chat:sent');
    return true;
  } catch (err) {
    toast(errText(err.code));
    return false;
  } finally {
    attacher.busy = false;
  }
}
