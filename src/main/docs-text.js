// Текст из документов для Аналитика: обычные текстовые файлы, Word, Excel, PowerPoint,
// OpenDocument (это zip с XML внутри, читаем сами) и PDF (через pdf.js от Mozilla,
// лицензия Apache 2.0, скачивается вместе с Аналитиком).
// Ничего не пишет и не меняет: только читает.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');

const TEXT = new Set('txt md csv tsv json log ini xml srt html htm css js ts py yaml yml rtf'.split(' '));
const OFFICE = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp']);
const KINDS = new Set([...TEXT, ...OFFICE, 'pdf']);
const MAX_TEXT_FILE = 4 * 1048576;
const MAX_DOC_FILE = 60 * 1048576;
const MAX_CHARS = 2000000; // больше из одного документа не берём

const err = (code) => Object.assign(new Error(code), { code });
const extOf = (p) => path.extname(p).slice(1).toLowerCase();

function supported(file) {
  return KINDS.has(extOf(file));
}

// Текстовый файл: UTF-8, а если в нём битые символы, то кодировка Windows (1251).
function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le').slice(1);
  const u = buf.toString('utf8').replace(/^﻿/, '');
  const bad = (u.match(/�/g) || []).length;
  if (bad > 3 && bad > u.length / 200) {
    try {
      return new TextDecoder('windows-1251').decode(buf);
    } catch {
      /* нет такой кодировки: оставляем как есть */
    }
  }
  return u;
}

function stripHtml(t) {
  return t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|h\d|li|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ');
}

// RTF: грубо, но читаемо. Русские буквы в RTF записаны как \'e0 в кодировке 1251.
function stripRtf(t) {
  const bytes = [];
  let out = '';
  const flush = () => {
    if (!bytes.length) return;
    try {
      out += new TextDecoder('windows-1251').decode(Uint8Array.from(bytes));
    } catch {
      /* пропускаем */
    }
    bytes.length = 0;
  };
  const s = t.replace(/\{\\\*[^{}]*\}/g, '').replace(/\\par[d]?\b/g, '\n').replace(/\\tab\b/g, '\t');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === "'") {
      bytes.push(parseInt(s.substr(i + 2, 2), 16));
      i += 3;
      continue;
    }
    flush();
    if (c === '\\') {
      const m = /^\\([a-z]+)(-?\d+)? ?/i.exec(s.slice(i));
      if (m) {
        if (m[1] === 'u' && m[2]) out += String.fromCharCode((Number(m[2]) + 65536) % 65536);
        i += m[0].length - 1;
        continue;
      }
      out += s[i + 1] || '';
      i++;
      continue;
    }
    if (c !== '{' && c !== '}') out += c;
  }
  flush();
  return out;
}

// ---------- zip ----------

// Минимальное чтение zip: каталог в конце файла, файлы сжаты deflate или не сжаты.
function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw err('doc_bad');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    out.set(name, { method, csize, usize, local });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

function zipRead(buf, entries, name) {
  const e = entries.get(name);
  if (!e) return null;
  if (e.usize > 200 * 1048576) throw err('doc_big');
  const l = e.local;
  if (buf.readUInt32LE(l) !== 0x04034b50) throw err('doc_bad');
  const start = l + 30 + buf.readUInt16LE(l + 26) + buf.readUInt16LE(l + 28);
  const data = buf.subarray(start, start + e.csize);
  if (e.method === 0) return data.toString('utf8');
  if (e.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: 210 * 1048576 }).toString('utf8');
  throw err('doc_bad');
}

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');

function docxText(xml) {
  return unxml(xml.replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<\/w:tc>/g, '\t').replace(/<[^>]+>/g, ''));
}

function odfText(xml) {
  return unxml(xml.replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n').replace(/<\/text:(p|h)>/g, '\n').replace(/<\/table:table-cell>/g, '\t').replace(/<\/table:table-row>/g, '\n').replace(/<[^>]+>/g, ''));
}

function colName(ref) {
  return String(ref || '').replace(/\d+/g, '');
}

// Excel: строки таблиц вида "A1: значение | B1: значение", чтобы модель видела, где что.
function xlsxText(buf, entries) {
  const shared = [];
  const ss = zipRead(buf, entries, 'xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(unxml(m[1].replace(/<rPh[\s\S]*?<\/rPh>/g, '').replace(/<[^>]+>/g, '')));
  const names = [];
  const wb = zipRead(buf, entries, 'xl/workbook.xml');
  if (wb) for (const m of wb.matchAll(/<sheet [^>]*name="([^"]*)"/g)) names.push(unxml(m[1]));
  const sheets = [...entries.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
  const out = [];
  sheets.forEach((n, i) => {
    const xml = zipRead(buf, entries, n) || '';
    out.push('# ' + (names[i] || 'Лист ' + (i + 1)));
    for (const row of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of row[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const body = c[2] || '';
        const ref = (/r="([A-Z]+\d+)"/.exec(attrs) || [])[1] || '';
        const t = (/t="(\w+)"/.exec(attrs) || [])[1] || '';
        let v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
        if (t === 'inlineStr') v = body.replace(/<[^>]+>/g, '');
        else if (t === 's' && v !== undefined) v = shared[Number(v)];
        else if (v !== undefined) v = unxml(v);
        if (v !== undefined && String(v).trim()) cells.push((ref || colName(ref)) + ': ' + String(v).trim());
      }
      if (cells.length) out.push(cells.join(' | '));
    }
  });
  return out.join('\n');
}

function pptxText(buf, entries) {
  const slides = [...entries.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
  return slides.map((n, i) => {
    const xml = zipRead(buf, entries, n) || '';
    const parts = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map((p) => unxml([...p[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join(''))).filter((x) => x.trim());
    return '# Слайд ' + (i + 1) + '\n' + parts.join('\n');
  }).join('\n\n');
}

// ---------- pdf ----------

let pdfLib = null;

async function pdfText(buf, pdfDir) {
  if (!pdfDir || !fs.existsSync(path.join(pdfDir, 'build', 'pdf.mjs'))) throw err('doc_no_pdf');
  if (!pdfLib) {
    pdfLib = await import(pathToFileURL(path.join(pdfDir, 'build', 'pdf.mjs')).href);
    pdfLib.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(pdfDir, 'build', 'pdf.worker.mjs')).href;
  }
  const task = pdfLib.getDocument({
    data: new Uint8Array(buf),
    cMapUrl: path.join(pdfDir, 'web', 'cmaps') + path.sep,
    cMapPacked: true,
    standardFontDataUrl: path.join(pdfDir, 'web', 'standard_fonts') + path.sep,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const pages = [];
    let total = 0;
    for (let i = 1; i <= doc.numPages && total < MAX_CHARS; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const t = tc.items.map((x) => (x.str || '') + (x.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+\n/g, '\n');
      pages.push('# Страница ' + i + '\n' + t);
      total += t.length;
      page.cleanup();
    }
    return pages.join('\n\n');
  } finally {
    task.destroy().catch(() => {});
  }
}

// ---------- общее ----------

// Текст документа. pdfDir: где лежит pdf.js. Ошибки: doc_big, doc_bad, doc_no_pdf, doc_kind.
async function extract(full, pdfDir) {
  const ext = extOf(full);
  if (!KINDS.has(ext)) throw err('doc_kind');
  const st = fs.statSync(full);
  if (st.size > (TEXT.has(ext) ? MAX_TEXT_FILE : MAX_DOC_FILE)) throw err('doc_big');
  const buf = fs.readFileSync(full);
  let text = '';
  if (TEXT.has(ext)) {
    if (buf.subarray(0, 4000).includes(0) && !(buf[0] === 0xff && buf[1] === 0xfe)) throw err('doc_bad');
    text = decodeText(buf);
    if (ext === 'html' || ext === 'htm') text = unxml(stripHtml(text));
    if (ext === 'rtf') text = stripRtf(text);
  } else if (ext === 'pdf') {
    text = await pdfText(buf, pdfDir);
  } else {
    const entries = zipEntries(buf);
    if (ext === 'docx') text = docxText(zipRead(buf, entries, 'word/document.xml') || '');
    else if (ext === 'xlsx') text = xlsxText(buf, entries);
    else if (ext === 'pptx') text = pptxText(buf, entries);
    else text = odfText(zipRead(buf, entries, 'content.xml') || '');
  }
  return text.replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_CHARS);
}

module.exports = { extract, supported, KINDS, zipEntries, zipRead, decodeText };
