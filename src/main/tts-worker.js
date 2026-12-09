// SPDX-License-Identifier: GPL-3.0-or-later
// Озвучка голосами Piper в отдельном процессе.
//
// Движок sherpa-onnx (Apache 2.0) в сборке WebAssembly: внутри него espeak-ng (GPL 3), который
// переводит текст в фонемы. Поэтому движок живёт только здесь, в отдельном процессе: приложение
// передаёт ему текст и получает звук. Этот файл распространяется на условиях GPL 3 или новее.
// Сборка WebAssembly, а не родной модуль .node: Electron не разрешает модулю отдавать звук
// своими буферами (External buffers are not allowed), а WebAssembly работает везде одинаково.
//
// Сообщения от приложения:
//   { t: 'say', id, engine, voice: { dir, model }, sid, speed, text }
// Ответ: { id, ok: true, wav } (wav: Uint8Array, 16 бит моно) или { id, ok: false, error }.

const path = require('path');

let sherpa = null;
let loaded = { dir: '', tts: null };

function engine(dir) {
  if (!sherpa) sherpa = require(path.join(dir, 'index.js'));
  return sherpa;
}

function voice(sh, v) {
  if (loaded.dir === v.dir && loaded.tts) return loaded.tts;
  if (loaded.tts) loaded.tts.free();
  loaded = { dir: '', tts: null };
  // Пути относительные от папки голоса: WebAssembly-сборка передаёт их в fs как есть,
  // так не мешают ни буква диска, ни обратные косые черты Windows.
  process.chdir(v.dir);
  const tts = sh.createOfflineTts({
    offlineTtsModelConfig: {
      offlineTtsVitsModelConfig: {
        model: v.model,
        tokens: 'tokens.txt',
        dataDir: 'espeak-ng-data',
        noiseScale: 0.667,
        noiseScaleW: 0.8,
        lengthScale: 1,
      },
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
    maxNumSentences: 1,
  });
  loaded = { dir: v.dir, tts };
  return tts;
}

function wav(samples, rate) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
}

process.parentPort.on('message', (e) => {
  const m = e.data || {};
  if (m.t !== 'say') return;
  try {
    const tts = voice(engine(m.engine), m.voice);
    process.chdir(m.voice.dir);
    const out = tts.generate({ text: String(m.text || ''), sid: m.sid | 0, speed: m.speed || 1 });
    process.parentPort.postMessage({ id: m.id, ok: true, wav: wav(out.samples, out.sampleRate) });
  } catch (err) {
    process.parentPort.postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
  }
});
