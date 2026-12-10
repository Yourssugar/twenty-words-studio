// Отдельный процесс Аналитика: достаёт текст из документов доверенной папки, режет на
// куски, считает для них векторы смысла (модель эмбеддингов на llama-server) и ищет по
// ним. Тяжёлые PDF и таблицы не тормозят окно студии.
// Файлы только читает. Пути приходят из главного процесса уже проверенными.
//
// Сообщения от главного процесса:
//   { t: 'open', file, pdfDir }                       загрузить индекс с диска
//   { t: 'build', id, files: [{ rel, full, size, mtime }], embed: { url, key } }
//   { t: 'search', id, query, k, embed }
//   { t: 'read', id, full }                           текст документа целиком
//   { t: 'cancel' }                                   прервать построение
// Ответы: { t: 'progress', done, total, rel }, { t: 'done', id, data }, { t: 'fail', id, error }

const fs = require('fs');
const path = require('path');
const { extract } = require('./docs-text');

const DIM = 512; // первые 512 чисел вектора: модель обучена так, что их хватает
const CHUNK = 1400;
const OVERLAP = 200;
const MAX_CHUNKS = 40000;
const BATCH = 16;
const QUERY = 'Instruct: Given a question or a topic, retrieve passages from the user\'s documents that are relevant to it\nQuery: ';

let indexFile = '';
let pdfDir = '';
let index = { v: 1, files: {} }; // rel -> { mtime, size, err?, chunks: [{ text, vec }] }
let flat = null; // все куски подряд для поиска: { rel, i, text, vec: Float32Array }
let cancelled = false;
const textCache = new Map(); // full -> { mtime, text }

const send = (m) => process.parentPort.postMessage(m);

function load(file) {
  indexFile = file;
  flat = null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.v === 1 && j.files) index = j;
    else index = { v: 1, files: {} };
  } catch {
    index = { v: 1, files: {} };
  }
}

function save() {
  fs.mkdirSync(path.dirname(indexFile), { recursive: true });
  const tmp = indexFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(index));
  fs.renameSync(tmp, indexFile);
}

// Куски по абзацам, около 1400 знаков, с нахлёстом, чтобы мысль на стыке не терялась.
function chunks(text) {
  const out = [];
  const paras = text.split(/\n\s*\n|\n(?=# )/);
  let cur = '';
  const push = () => {
    const t = cur.trim();
    if (t.length > 20) out.push(t);
    // Нахлёст начинается с целого слова.
    const tail = t.length > OVERLAP ? t.slice(-OVERLAP) : '';
    cur = tail.slice(tail.indexOf(' ') + 1);
  };
  for (const p of paras) {
    if (p.length > CHUNK) {
      for (let i = 0; i < p.length; i += CHUNK - OVERLAP) {
        if (cur.length > OVERLAP) push();
        cur += (cur ? '\n' : '') + p.slice(i, i + CHUNK);
        push();
      }
      continue;
    }
    if (cur.length + p.length > CHUNK) push();
    cur += (cur ? '\n\n' : '') + p;
  }
  if (cur.trim().length > OVERLAP || !out.length) push();
  return out;
}

function norm(v) {
  const a = new Float32Array(DIM);
  let s = 0;
  for (let i = 0; i < DIM && i < v.length; i++) {
    a[i] = v[i];
    s += v[i] * v[i];
  }
  s = Math.sqrt(s) || 1;
  for (let i = 0; i < DIM; i++) a[i] /= s;
  return a;
}

const toB64 = (f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64');
const fromB64 = (s) => {
  const b = Buffer.from(s, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};

async function embed(embedCfg, inputs) {
  const res = await fetch(embedCfg.url + '/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + embedCfg.key },
    body: JSON.stringify({ input: inputs }),
    signal: AbortSignal.timeout(300000),
  });
  if (!res.ok) throw Object.assign(new Error('analyst_embed_failed'), { code: 'analyst_embed_failed' });
  const j = await res.json();
  return j.data.sort((a, b) => a.index - b.index).map((d) => norm(d.embedding));
}

async function text(full) {
  let st;
  try {
    st = fs.statSync(full);
  } catch {
    throw Object.assign(new Error('helper_file_missing'), { code: 'helper_file_missing' });
  }
  const c = textCache.get(full);
  if (c && c.mtime === st.mtimeMs) return c.text;
  const t = await extract(full, pdfDir);
  textCache.set(full, { mtime: st.mtimeMs, text: t });
  if (textCache.size > 12) textCache.delete(textCache.keys().next().value);
  return t;
}

async function build(id, files, embedCfg) {
  cancelled = false;
  flat = null;
  const keep = new Set(files.map((f) => f.rel));
  let removed = 0;
  for (const rel of Object.keys(index.files)) {
    if (!keep.has(rel)) {
      delete index.files[rel];
      removed++;
    }
  }
  const todo = files.filter((f) => {
    const old = index.files[f.rel];
    return !old || old.mtime !== f.mtime || old.size !== f.size;
  });
  let total = Object.values(index.files).reduce((n, f) => n + (f.chunks ? f.chunks.length : 0), 0);
  let done = 0;
  let failed = 0;
  let lastSave = Date.now();
  for (const f of todo) {
    if (cancelled) break;
    send({ t: 'progress', done, total: todo.length, rel: f.rel });
    let parts = [];
    let error = '';
    try {
      parts = chunks(await text(f.full));
    } catch (e) {
      error = e.code || 'doc_bad';
    }
    if (total + parts.length > MAX_CHUNKS) {
      parts = parts.slice(0, Math.max(0, MAX_CHUNKS - total));
      if (!parts.length) error = error || 'analyst_index_full';
    }
    const out = [];
    for (let i = 0; i < parts.length && !cancelled; i += BATCH) {
      const vecs = await embed(embedCfg, parts.slice(i, i + BATCH));
      vecs.forEach((v, k) => out.push({ text: parts[i + k], vec: toB64(v) }));
    }
    if (cancelled) break;
    index.files[f.rel] = { mtime: f.mtime, size: f.size, chunks: out, err: error || undefined };
    total += out.length;
    if (error) failed++;
    done++;
    if (Date.now() - lastSave > 20000) {
      save();
      lastSave = Date.now();
    }
  }
  save();
  return { files: Object.keys(index.files).length, chunks: total, updated: done, removed, failed, cancelled };
}

function ensureFlat() {
  if (flat) return flat;
  flat = [];
  for (const [rel, f] of Object.entries(index.files)) {
    (f.chunks || []).forEach((c, i) => flat.push({ rel, i, text: c.text, vec: fromB64(c.vec) }));
  }
  return flat;
}

const stem = (w) => w.slice(0, Math.max(4, w.length - 2));
const words = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').split(/[^a-zа-я0-9]+/).filter((w) => w.length >= 4).map(stem);

// Поиск: близость по смыслу плюс немного за совпавшие слова (имена, номера, термины).
async function search(query, k, embedCfg) {
  const all = ensureFlat();
  if (!all.length) return [];
  const [q] = await embed(embedCfg, [QUERY + query]);
  const qw = [...new Set(words(query))];
  const scored = all.map((c) => {
    let s = 0;
    for (let i = 0; i < DIM; i++) s += q[i] * c.vec[i];
    if (qw.length) {
      const low = c.text.toLowerCase().replace(/ё/g, 'е');
      const name = c.rel.toLowerCase().replace(/ё/g, 'е');
      const hit = qw.filter((w) => low.includes(w)).length;
      const nameHit = qw.filter((w) => name.includes(w)).length;
      s += 0.12 * (hit / qw.length) + 0.06 * (nameHit / qw.length);
    }
    return { c, s };
  });
  scored.sort((a, b) => b.s - a.s);
  const out = [];
  const perFile = new Map();
  for (const x of scored) {
    if (out.length >= k) break;
    const n = perFile.get(x.c.rel) || 0;
    if (n >= 3) continue; // не больше трёх кусков из одного файла: пусть будут и другие
    perFile.set(x.c.rel, n + 1);
    out.push({ rel: x.c.rel, part: x.c.i + 1, score: Math.round(x.s * 1000) / 1000, text: x.c.text });
  }
  return out;
}

function stats() {
  const files = Object.entries(index.files);
  return {
    files: files.length,
    chunks: files.reduce((n, [, f]) => n + (f.chunks ? f.chunks.length : 0), 0),
    failed: files.filter(([, f]) => f.err).map(([rel, f]) => ({ rel, err: f.err })).slice(0, 50),
  };
}

let queue = Promise.resolve();

process.parentPort.on('message', (e) => {
  const m = e.data || {};
  if (m.t === 'cancel') {
    cancelled = true;
    return;
  }
  if (m.t === 'open') {
    pdfDir = m.pdfDir || '';
    load(m.file);
    send({ t: 'done', id: m.id, data: stats() });
    return;
  }
  // По одному заданию за раз: поиск ждёт, пока допишется кусок индекса.
  queue = queue.then(async () => {
    try {
      let data;
      if (m.t === 'build') data = await build(m.id, m.files || [], m.embed);
      else if (m.t === 'search') data = await search(String(m.query || ''), Math.max(1, Math.min(20, m.k || 8)), m.embed);
      else if (m.t === 'read') data = await text(m.full);
      else if (m.t === 'stats') data = stats();
      else throw Object.assign(new Error('bad_input'), { code: 'bad_input' });
      send({ t: 'done', id: m.id, data });
    } catch (err) {
      send({ t: 'fail', id: m.id, error: err.code || 'analyst_failed' });
    }
  });
});
