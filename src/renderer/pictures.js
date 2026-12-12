'use strict';
/* global h, $, call, toast, modal, tr, S, studio, setView, IM, HP, imStart, hpErrOf, SECTION_NAMES */

// Раздел "Картинки": всё, что нарисовала модель картинок (последние 40), и рисование
// напрямую, без голосового помощника. Модель лучше понимает английский, поэтому
// русское описание по желанию переписывает модель помощника (2B или 4B).
// Само рисование общее с помощником (imStart в helper.js): одна картинка за раз.

const PC = {
  items: [],
  loading: false,
  shape: 'square',
  improve: true,
};

const PC_ICON = '<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6"/><circle cx="16" cy="9" r="1.6"/></svg>';
const PC_SHAPES = [['square', 'Квадрат'], ['portrait', 'Вертикальная'], ['landscape', 'Горизонтальная'], ['wide', '16:9']];

function pcReady() {
  return !!(IM.list && IM.list.installed);
}

// Есть ли модель помощника, чтобы переписать описание.
function pcCanImprove() {
  return !!(HP.list && HP.list.current && HP.list.models.some((m) => m.installed));
}

async function pcOpen() {
  if (!IM.list) IM.list = await call(studio.images.list()).catch(() => null);
  pcRender();
  if (pcReady()) pcLoad();
}

async function pcLoad() {
  PC.loading = true;
  try {
    PC.items = await call(studio.images.gallery());
  } catch (err) {
    toast(hpErrOf(err));
  }
  PC.loading = false;
  pcGrid();
}

function pcRender() {
  const box = $('pc-body');
  if (!box) return;
  box.innerHTML = '';
  if (!pcReady()) {
    box.append(h('div', { class: 'log-empty' },
      h('div', { text: tr('Модель для картинок не скачана.') }),
      h('div', { class: 'muted', text: tr('Настройки, Нейросети, "Голосовой помощник", блок "Картинки". Около 6 ГБ, рисует на этом компьютере.') }),
      h('div', {}, h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Открыть настройки'), onclick: () => openSettings('ai', 'helper-card') }))));
    return;
  }
  const ta = h('textarea', { id: 'pc-text', rows: '3', maxlength: '1500', placeholder: tr('Что нарисовать. Например: рыжий кот в скафандре на Луне, в стиле комикса') });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      pcGo();
    }
  });
  const can = pcCanImprove();
  const improve = h('label', { class: 'check pc-check' }, h('input', { type: 'checkbox', id: 'pc-improve' }), ' ' + tr('Расписать описание моделью помощника (переводит на английский и добавляет детали)'));
  const cb = improve.querySelector('input');
  cb.checked = can && PC.improve;
  cb.disabled = !can;
  cb.addEventListener('change', () => {
    PC.improve = cb.checked;
    localStorage.setItem('tw.pictures.improve', cb.checked ? '1' : '0');
  });
  const shape = h('div', { class: 'row gap-s pc-shapes' }, ...PC_SHAPES.map(([k, label]) => {
    const b = h('button', { class: 'chip-btn' + (PC.shape === k ? ' is-on' : ''), type: 'button', text: tr(label) });
    b.addEventListener('click', () => {
      PC.shape = k;
      for (const x of shape.children) x.classList.toggle('is-on', x === b);
    });
    return b;
  }));
  box.append(
    h('div', { class: 'pc-form col gap-s' },
      ta,
      h('div', { class: 'row gap-s pc-row' }, shape, h('div', { class: 'grow' }),
        h('button', { class: 'btn btn-accent', type: 'button', id: 'pc-go', text: tr('Нарисовать'), onclick: pcGo })),
      improve,
      can ? null : h('p', { class: 'muted small', text: tr('Модель лучше понимает описание по-английски. Чтобы русское описание переводилось само, скачайте модель помощника 2B или 4B в настройках нейросетей.') }),
      h('div', { id: 'pc-job' }),
      h('div', { id: 'pc-used', class: 'muted small' })),
    h('div', { id: 'pc-grid', class: 'pc-grid' }));
  pcJob();
  pcGrid();
}

function pcGrid() {
  const grid = $('pc-grid');
  if (!grid) return;
  grid.innerHTML = '';
  if (!PC.items.length) {
    grid.append(h('p', { class: 'muted small', text: PC.loading ? tr('Загружаю...') : tr('Пока ничего не нарисовано.') }));
    return;
  }
  for (const it of PC.items) {
    const card = h('button', { class: 'pc-card', type: 'button', title: it.prompt || '' },
      it.thumb ? h('img', { src: it.thumb, alt: it.prompt || '' }) : h('span', { class: 'muted small', text: tr('нет миниатюры') }),
      h('span', { class: 'pc-cap small', text: it.prompt || tr('без описания') }));
    card.addEventListener('click', () => pcShow(it));
    grid.append(card);
  }
}

// Ход рисования: общий с помощником.
function pcJob() {
  const box = $('pc-job');
  const go = $('pc-go');
  if (go) go.disabled = !!IM.job;
  if (!box) return;
  box.innerHTML = '';
  const j = IM.job;
  if (!j) return;
  const sec = Math.round((Date.now() - j.started) / 1000);
  const text = j.state === 'steps' && j.total ? tr('Рисую: шаг {0} из {1}', j.step, j.total) : j.state === 'decode' ? tr('Почти готово...') : tr('Загружаю модель для картинок...');
  const pct = j.state === 'steps' && j.total ? Math.round((j.step / j.total) * 100) : 0;
  box.append(h('div', { class: 'row gap-s pc-progress' },
    h('div', { class: 'bar grow' }, h('i', { style: `width:${pct}%` })),
    h('span', { class: 'muted small', text: text + ' (' + tr('{0} с', sec) + ')' }),
    h('button', { class: 'btn btn-s', type: 'button', text: tr('Остановить'), onclick: () => studio.images.stop() })));
}

// Готово (или не вышло): из imStart в helper.js, кто бы ни рисовал.
function pcDone(r, err) {
  pcJob();
  if (err && err.code !== 'cancelled' && IM.lastQuiet) toast(hpErrOf(err));
  IM.lastQuiet = false;
  if (r && S.view === 'pictures') pcLoad();
}

// Описание для модели картинок: по-английски и подробно. Пишет модель помощника.
async function pcImprove(text) {
  const sys = 'You write prompts for an image generation model. Rewrite the user\'s request as ONE detailed picture description in ENGLISH, 25-70 words: main subject, setting, style (photo, illustration, comic, pixel art, watercolor, 3D render...), lighting, colors, composition, mood. Keep everything the user asked for and do not add text or letters unless the user asked; text to show in the picture goes in double quotes. Output only the description, no comments.';
  const r = await call(studio.helper.complete([{ role: 'system', content: sys }, { role: 'user', content: text }], [], 300));
  let out = String(r.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*(prompt|description)\s*:\s*/i, '').trim();
  out = out.replace(/^["']+|["']+$/g, '').replace(/\s+/g, ' ').slice(0, 1500);
  if (!out) throw Object.assign(new Error('images_no_prompt'), { code: 'images_no_prompt' });
  return out;
}

async function pcGo() {
  const ta = $('pc-text');
  if (!ta || IM.job) return;
  let text = ta.value.trim();
  if (!text) {
    ta.focus();
    return;
  }
  const go = $('pc-go');
  const used = $('pc-used');
  const cb = $('pc-improve');
  if (cb && cb.checked && !cb.disabled) {
    if (go) {
      go.disabled = true;
      go.textContent = tr('Расписываю описание...');
    }
    try {
      text = await pcImprove(text);
    } catch (err) {
      toast(tr('Модель помощника не ответила, рисую по описанию как есть.'));
    } finally {
      if (go) {
        go.disabled = false;
        go.textContent = tr('Нарисовать');
      }
    }
  }
  if (used) used.textContent = tr('Описание для модели: {0}', text);
  IM.lastQuiet = true;
  imStart(text, PC.shape, { quiet: true });
}

// Большая картинка с кнопками.
async function pcShow(it) {
  let url = '';
  try {
    url = await call(studio.images.preview(it.id));
  } catch (err) {
    toast(hpErrOf(err));
    pcLoad();
    return;
  }
  const closeModal = () => $('modal-ok').click();
  const body = h('div', { class: 'col gap-s pc-view' },
    h('img', { class: 'pc-big', src: url, alt: it.prompt || '' }),
    it.prompt ? h('p', { class: 'small pc-prompt', text: it.prompt }) : null,
    h('p', { class: 'muted small', text: tr('{0}x{1}', it.width, it.height) + (it.at ? ', ' + new Date(it.at).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '') }),
    h('div', { class: 'row gap-s' },
      h('button', { class: 'btn btn-s', type: 'button', text: tr('Открыть'), onclick: () => call(studio.images.open(it.id)).catch((err) => toast(hpErrOf(err))) }),
      h('button', { class: 'btn btn-s btn-accent', type: 'button', text: tr('Сохранить как'), onclick: () => call(studio.images.saveAs(it.id, (it.prompt || 'image').split(/\s+/).slice(0, 6).join(' '))).catch((err) => toast(hpErrOf(err))) }),
      it.prompt ? h('button', { class: 'btn btn-s', type: 'button', text: tr('Нарисовать ещё по этому описанию'), onclick: () => {
        closeModal();
        const ta = $('pc-text');
        if (ta) ta.value = it.prompt;
        const cb = $('pc-improve');
        if (cb) cb.checked = false; // описание уже готовое, английское
        pcGo();
      } }) : null,
      h('button', { class: 'btn btn-s btn-danger-ghost', type: 'button', text: tr('Удалить'), onclick: async () => {
        closeModal();
        await new Promise((r) => setTimeout(r, 0));
        if (!(await modal({ title: tr('Удалить картинку?'), body: tr('Она удалится из студии. Сохранённые вами копии останутся.'), ok: tr('Удалить'), danger: true }))) return;
        try {
          await call(studio.images.deleteImage(it.id));
        } catch (err) {
          toast(hpErrOf(err));
        }
        pcLoad();
      } })));
  await modal({ title: tr('Картинка'), body, ok: tr('Закрыть'), single: true, wide: true });
}

// ---------- подключение ----------

{
  if (typeof SECTION_NAMES === 'object' && SECTION_NAMES) SECTION_NAMES.pictures = tr('Картинки');
  PC.improve = localStorage.getItem('tw.pictures.improve') !== '0';
  const b = $('rail-pictures');
  if (b) b.querySelector('.ico').innerHTML = PC_ICON;
  // Раздел открыли (кнопкой слева, голосом или из окошка помощника).
  const pane = document.querySelector('[data-view-pane="pictures"]');
  if (pane) {
    new MutationObserver(() => {
      if (!pane.hidden) pcOpen();
    }).observe(pane, { attributes: true, attributeFilter: ['hidden'] });
  }
}
