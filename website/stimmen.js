'use strict';

// Freie Stimmen (Piper), die nach einem einmaligen Download direkt im Browser sprechen.
// Herkunft und Lizenzen: stimme/LIZENZEN.txt

const piper = (() => {
  // length: Sprechdauer im Verhältnis zum Original, kleiner ist schneller
  // shortLength: dasselbe für sehr kurze Texte wie einzelne Namen
  // symbols: Anzahl der Lautzeichen, die das Modell kennt
  const VOICES = [
    { id: 'thorsten', name: 'Thorsten (fröhlich)', bytes: 15732671, rate: 22050, length: 1, shortLength: 1.35, symbols: 154 },
    { id: 'karlsson', name: 'Karlsson', bytes: 13484501, rate: 16000, length: 0.92, shortLength: 1.35, symbols: 130 },
    { id: 'miro', name: 'Miro', bytes: 13627092, rate: 22050, length: 0.92, shortLength: 1.15, symbols: 159 },
    { id: 'kerstin', name: 'Kerstin', bytes: 13512986, rate: 16000, length: 0.92, shortLength: 1.35, symbols: 130 },
    { id: 'ramona', name: 'Ramona', bytes: 13539823, rate: 16000, length: 0.92, shortLength: 1.35, symbols: 130 },
    { id: 'dii', name: 'Dii', bytes: 13413716, rate: 22050, length: 0.92, shortLength: 1.35, symbols: 159 },
  ];
  const MODEL_VERSION = 1;  // Teil der Dateinamen, die scripts/stimmen-holen.sh vergibt
  const CACHE = 'spieltimer-stimmen-1';
  const START_KEY = 'spieltimer-stimme-start';
  const MAX_FAILED_STARTS = 2;
  const ENGINE = [
    { key: 'phonemizeWasm', url: 'stimme/phonemize-wasm.bin', bytes: 219126 },
    { key: 'phonemizeData', url: 'stimme/phonemize-data.bin', bytes: 473314 },
    { key: 'ortWasm', url: 'stimme/ort-wasm.bin', bytes: 3799557 },
  ];
  const version = new URL(document.currentScript.src).search;
  const absolute = (path) => new URL(path, document.baseURI).href;

  const supported = typeof WebAssembly === 'object' && typeof Worker === 'function'
    && typeof DecompressionStream === 'function' && typeof BigInt64Array === 'function' && 'caches' in window;

  let active = null;        // { id, worker, ready, clips, waiting, busy }
  let wanted = [];          // Texte, die vorab berechnet werden sollen
  let onChange = () => {};

  const find = (id) => VOICES.find((voice) => voice.id === id);
  const modelFile = (voice) => ({ url: `stimmen/${voice.id}-${MODEL_VERSION}.bin`, bytes: voice.bytes });
  const filesOf = (voice) => [...ENGINE, modelFile(voice)];

  async function missingFiles(id) {
    const cache = await caches.open(CACHE);
    const files = filesOf(find(id));
    const found = await Promise.all(files.map((file) => cache.match(absolute(file.url))));
    return files.filter((_, i) => !found[i]);
  }

  /** Bytes, die für diese Stimme noch zu laden sind. 0: vollständig gespeichert. */
  async function missingBytes(id) {
    return (await missingFiles(id)).reduce((sum, file) => sum + file.bytes, 0);
  }

  async function download(id, onProgress) {
    const files = await missingFiles(id);
    const total = files.reduce((sum, file) => sum + file.bytes, 0);
    const cache = await caches.open(CACHE);
    let loaded = 0;
    for (const file of files) {
      const response = await fetch(absolute(file.url), { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const chunks = [];
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.length;
        onProgress(Math.min(1, loaded / total));
      }
      const blob = new Blob(chunks);
      if (blob.size < file.bytes) throw new Error('Unvollständig geladen');
      await cache.put(absolute(file.url), new Response(blob));
    }
    // Bitte an den Browser, die Stimmen nicht von selbst zu löschen
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  async function read(file) {
    const cache = await caches.open(CACHE);
    const response = await cache.match(absolute(file.url));
    if (!response) throw new Error('Stimme fehlt');
    const blob = await response.blob();
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    // Manche Webserver liefern gepackte Dateien bereits entpackt aus
    if (head[0] !== 0x1f || head[1] !== 0x8b) return blob.arrayBuffer();
    return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }

  // Zählt Startversuche ohne Erfolg: Stürzt die Seite beim Laden einer Stimme ab
  // (zu wenig Speicher), soll sie nicht bei jedem Öffnen wieder abstürzen.
  function failedStarts(value) {
    try {
      if (value === undefined) return Number(localStorage.getItem(START_KEY)) || 0;
      localStorage.setItem(START_KEY, String(value));
    } catch (e) {}
    return 0;
  }

  const mayAutoStart = () => failedStarts() < MAX_FAILED_STARTS;

  function stop() {
    if (!active) return;
    if (active.worker) active.worker.terminate();
    for (const done of active.waiting.values()) done.forEach((resolve) => resolve(null));
    active = null;
  }

  async function start(id) {
    stop();
    const voice = find(id);
    const own = { id, worker: null, ready: false, clips: new Map(), waiting: new Map(), busy: false };
    active = own;
    failedStarts(failedStarts() + 1);
    try {
      const engine = {
        phonemizeUrl: absolute(`stimme/phonemize.js${version}`),
        ortUrl: absolute(`stimme/ort.js${version}`),
        ortModuleUrl: absolute(`stimme/ort-wasm.js${version}`),
      };
      for (const file of ENGINE) engine[file.key] = await read(file);
      const model = await read(modelFile(voice));
      if (active !== own) return;
      const worker = new Worker(absolute(`stimme/worker.js${version}`));
      own.worker = worker;
      await new Promise((resolve, reject) => {
        worker.onerror = () => reject(new Error('Worker'));
        worker.onmessage = ({ data }) => (data.type === 'ready' ? resolve() : reject(new Error(data.message)));
        worker.postMessage({ type: 'init', engine, model, voice }, [model]);
      });
      if (active !== own) return;
      worker.onmessage = ({ data }) => finished(own, data);
      worker.onerror = () => finished(own, { type: 'error' });
      own.ready = true;
      failedStarts(0);
      pump();
    } catch (error) {
      if (active === own) stop();
      throw error;
    }
  }

  function finished(own, data) {
    if (active !== own) return;
    const text = own.busy;
    own.busy = false;
    const clip = data.type === 'audio' ? { samples: data.samples, rate: find(own.id).rate } : null;
    own.clips.set(text, clip); // null: ließ sich nicht berechnen, nicht noch einmal versuchen
    for (const resolve of own.waiting.get(text) || []) resolve(clip);
    own.waiting.delete(text);
    onChange();
    pump();
  }

  // Immer nur ein Text auf einmal; dringende zuerst
  function pump() {
    if (!active || !active.ready || active.busy) return;
    const next = [...active.waiting.keys(), ...wanted].find((text) => !active.clips.has(text));
    if (next === undefined) return;
    active.busy = next;
    active.worker.postMessage({ type: 'say', text: next });
  }

  /** Legt fest, welche Texte vorab berechnet und behalten werden. */
  function prepare(texts) {
    wanted = texts;
    if (!active) return;
    for (const text of active.clips.keys()) if (!texts.includes(text)) active.clips.delete(text);
    pump();
  }

  /** Liefert die gesprochene Fassung oder null, wenn sie nicht rechtzeitig fertig wird. */
  function clip(text, timeoutMs) {
    if (!active || !active.ready) return Promise.resolve(null);
    if (active.clips.has(text)) return Promise.resolve(active.clips.get(text));
    return new Promise((resolve) => {
      const waiting = active.waiting;
      waiting.set(text, [...(waiting.get(text) || []), resolve]);
      setTimeout(() => resolve(null), timeoutMs);
      pump();
    });
  }

  return {
    VOICES, supported, find, missingBytes, download, start, stop, prepare, clip, mayAutoStart,
    isReady: (id) => active !== null && active.id === id && active.ready,
    hasClip: (text) => active !== null && Boolean(active.clips.get(text)),
    set onChange(callback) { onChange = callback; },
  };
})();
