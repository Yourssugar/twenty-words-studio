// SPDX-License-Identifier: GPL-3.0-or-later
// Слушает микрофон и ждёт имя помощника. Отдельный процесс, как озвучка (tts-worker.js).
//
// Движок тот же sherpa-onnx в сборке WebAssembly, что и у озвучки. В нём есть espeak-ng (GPL 3),
// поэтому движок живёт только в отдельных процессах, и этот файл распространяется на условиях
// GPL 3 или новее. Приложение передаёт сюда звук и получает текст.
//
// Как устроено, чтобы почти не есть процессор:
//   1. Детектор речи Silero VAD смотрит на каждые 32 мс звука и отличает речь от тишины и шума.
//   2. Только когда кусок речи закончился (полсекунды тишины), его распознаёт маленькая модель
//      Vosk для русского (потоковый zipformer, 23 МБ). Распознавание идёт на этом компьютере,
//      звук никуда не уходит.
//   3. Текст уходит в приложение, имя в нём ищет интерфейс.
//
// Сообщения от приложения:
//   { t: 'load', engine, asr: { dir, encoder, decoder, joiner }, vad }
//   { t: 'audio', samples }   Float32Array, 16 кГц моно
//   { t: 'reset' }            забыть начатую фразу
//   { t: 'recognize', id, samples }   распознать готовую запись целиком (просьба помощнику,
//                                     когда нет связи с сервером): ответ { t: 'result', id, text }
// Ответы: { t: 'ready' }, { t: 'text', text, sec, ms }, { t: 'error', error }

const path = require('path');

let sherpa = null;
let vad = null;
let rec = null;
const RATE = 16000;
const PAD = new Float32Array(RATE); // секунда тишины в конце: модель дослушивает последнее слово

function load(m) {
  if (!sherpa) sherpa = require(path.join(m.engine, 'index.js'));
  // Пути относительные: WebAssembly-сборка передаёт их в fs как есть.
  process.chdir(path.dirname(m.vad));
  vad = sherpa.createVad({
    sileroVad: {
      model: path.basename(m.vad),
      threshold: 0.5,
      minSilenceDuration: 0.45,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 10,
      windowSize: 512,
    },
    tenVad: { model: '', threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, maxSpeechDuration: 20, windowSize: 256 },
    sampleRate: RATE,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
    bufferSizeInSeconds: 30,
  });
  process.chdir(m.asr.dir);
  rec = sherpa.createOnlineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: m.asr.encoder, decoder: m.asr.decoder, joiner: m.asr.joiner },
      paraformer: { encoder: '', decoder: '' },
      zipformer2Ctc: { model: '' },
      nemoCtc: { model: '' },
      toneCtc: { model: '' },
      tokens: 'tokens.txt',
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
      modelType: '',
      modelingUnit: '',
      bpeVocab: '',
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
    enableEndpoint: 0,
    rule1MinTrailingSilence: 2.4,
    rule2MinTrailingSilence: 1.2,
    rule3MinUtteranceLength: 20,
    hotwordsFile: '',
    hotwordsScore: 1.5,
    ctcFstDecoderConfig: { graph: '', maxActive: 3000 },
    ruleFsts: '',
    ruleFars: '',
  });
}

function recognize(samples) {
  const t0 = Date.now();
  const st = rec.createStream();
  st.acceptWaveform(RATE, samples);
  st.acceptWaveform(RATE, PAD);
  st.inputFinished();
  while (rec.isReady(st)) rec.decode(st);
  const text = String(rec.getResult(st).text || '').trim();
  st.free();
  return { text, sec: samples.length / RATE, ms: Date.now() - t0 };
}

process.parentPort.on('message', (e) => {
  const m = e.data || {};
  try {
    if (m.t === 'load') {
      load(m);
      process.parentPort.postMessage({ t: 'ready' });
    } else if (m.t === 'audio' && vad && m.samples && m.samples.length) {
      vad.acceptWaveform(m.samples instanceof Float32Array ? m.samples : new Float32Array(m.samples));
      while (!vad.isEmpty()) {
        const seg = vad.front();
        vad.pop();
        const r = recognize(seg.samples);
        if (r.text) process.parentPort.postMessage({ t: 'text', ...r });
      }
    } else if (m.t === 'reset' && vad) {
      vad.clear();
    } else if (m.t === 'recognize' && rec) {
      const s = m.samples instanceof Float32Array ? m.samples : new Float32Array(m.samples || []);
      process.parentPort.postMessage({ t: 'result', id: m.id, text: s.length ? recognize(s).text : '' });
    }
  } catch (err) {
    process.parentPort.postMessage({ t: 'error', error: String((err && err.message) || err) });
  }
});
