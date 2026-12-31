'use strict';

// Berechnet die Ansagen mit einer Piper-Stimme. Läuft in einem eigenen Thread,
// damit Uhr und Knöpfe währenddessen flüssig bleiben.

// Lautzeichen der Piper-Modelle; die Position in der Liste ist die Nummer im Modell
const SYMBOLS = ["_", "^", "$", " ", "!", "'", "(", ")", ",", "-", ".", ":", ";", "?", "a", "b", "c", "d", "e", "f", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z", "\u00e6", "\u00e7", "\u00f0", "\u00f8", "\u0127", "\u014b", "\u0153", "\u01c0", "\u01c1", "\u01c2", "\u01c3", "\u0250", "\u0251", "\u0252", "\u0253", "\u0254", "\u0255", "\u0256", "\u0257", "\u0258", "\u0259", "\u025a", "\u025b", "\u025c", "\u025e", "\u025f", "\u0260", "\u0261", "\u0262", "\u0263", "\u0264", "\u0265", "\u0266", "\u0267", "\u0268", "\u026a", "\u026b", "\u026c", "\u026d", "\u026e", "\u026f", "\u0270", "\u0271", "\u0272", "\u0273", "\u0274", "\u0275", "\u0276", "\u0278", "\u0279", "\u027a", "\u027b", "\u027d", "\u027e", "\u0280", "\u0281", "\u0282", "\u0283", "\u0284", "\u0288", "\u0289", "\u028a", "\u028b", "\u028c", "\u028d", "\u028e", "\u028f", "\u0290", "\u0291", "\u0292", "\u0294", "\u0295", "\u0298", "\u0299", "\u029b", "\u029c", "\u029d", "\u029f", "\u02a1", "\u02a2", "\u02b2", "\u02c8", "\u02cc", "\u02d0", "\u02d1", "\u02de", "\u03b2", "\u03b8", "\u03c7", "\u1d7b", "\u2c71", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "\u0327", "\u0303", "\u032a", "\u032f", "\u0329", "\u02b0", "\u02e4", "\u03b5", "\u2193", "#", "\"", "\u2191", "\u033a", "\u033b", "g", "\u02a6", "X", "\u031d", "\u030a"];
const PAD = 0;
const BEGIN = 1;
const END = 2;
// Einzelne Namen verschlucken die Modelle leicht. So kurze Texte werden daher
// langsamer und gleichmäßiger gesprochen.
const SHORT_TEXT = 12; // Lautzeichen

let engine = null;
let voice = null;
let session = null;

async function init(data) {
  engine = data.engine;
  voice = data.voice;
  importScripts(engine.phonemizeUrl, engine.ortUrl);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = engine.ortWasm;
  ort.env.wasm.wasmPaths = { mjs: engine.ortModuleUrl };
  session = await ort.InferenceSession.create(new Uint8Array(data.model), { executionProviders: ['wasm'] });
}

async function phonemesOf(text) {
  let result = null;
  const module = await createPiperPhonemize({
    wasmBinary: engine.phonemizeWasm,
    getPreloadedPackage: () => engine.phonemizeData,
    print: (line) => { result = JSON.parse(line); },
    printErr: () => {},
  });
  module.callMain(['-l', 'de', '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  return result.phonemes;
}

async function say(text) {
  const ids = [BEGIN, PAD];
  const phonemes = await phonemesOf(text);
  const isShort = phonemes.length <= SHORT_TEXT;
  for (const phoneme of phonemes) {
    const id = SYMBOLS.indexOf(phoneme);
    if (id > END && id < voice.symbols) ids.push(id, PAD);
  }
  ids.push(END);
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.of(BigInt(ids.length)), [1]),
    scales: new ort.Tensor('float32', Float32Array.of(0.667, isShort ? voice.shortLength : voice.length, isShort ? 0.3 : 0.8), [3]),
  };
  if (session.inputNames.includes('sid')) feeds.sid = new ort.Tensor('int64', BigInt64Array.of(0n), [1]);
  const output = (await session.run(feeds))[session.outputNames[0]];
  const samples = Float32Array.from(output.data);
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  if (peak > 0) for (let i = 0; i < samples.length; i++) samples[i] *= 0.9 / peak;
  return samples;
}

onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      await init(data);
      postMessage({ type: 'ready' });
    } else {
      const samples = await say(data.text);
      postMessage({ type: 'audio', text: data.text, samples }, [samples.buffer]);
    }
  } catch (error) {
    postMessage({ type: 'error', message: String(error) });
  }
};
