'use strict';

// Aufnahmen echter Instrumente, Herkunft siehe klaenge/QUELLEN.txt
const END_TONES = [
  { id: 'gong', name: 'Gong' },
  { id: 'glocke', name: 'Glockenschlag' },
  { id: 'fanfare', name: 'Trompetenfanfare' },
  { id: 'trillerpfeife', name: 'Trillerpfeife' },
  { id: 'zugpfeife', name: 'Zugpfeife' },
  { id: 'handglocke', name: 'Handglocke' },
  { id: 'triangel', name: 'Triangel' },
  { id: 'kuhglocke', name: 'Kuhglocke' },
];

// Ansagen als Alternative zum Ton; sie nutzen die gewählte Stimme
const END_SENTENCES = [
  { id: 'zug', name: '„Der Zug ist beendet!“', text: () => 'Der Zug ist beendet!' },
  { id: 'zeit', name: '„Die Zeit ist um!“', text: () => 'Die Zeit ist um!' },
  { id: 'name', name: '„[Name], deine Zeit ist um!“', text: (player) => `${player}, deine Zeit ist um!` },
];

// Jede Datei enthält die zehn aufsteigenden Töne des Countdowns im festen Abstand
const COUNTDOWN_SOUNDS = [
  { id: 'vibraphon', name: 'Vibraphon' },
  { id: 'xylophon', name: 'Xylophon' },
];
const NOTE_SPACING = 1.5;
const NOTE_START = 0.05;  // kurz vor dem Anschlag, da Browser MP3 leicht versetzt dekodieren
const NOTE_LENGTH = 1.2;

const klaenge = (() => {
  const version = new URL(document.currentScript.src).search; // ?v=… nach einem Update
  const loading = new Map();
  const buffers = new Map();

  async function fetchSound(id) {
    const response = await fetch(`klaenge/${id}.mp3${version}`);
    if (!response.ok) throw new Error(`Klang ${id}: ${response.status}`);
    const data = await response.arrayBuffer();
    // Dekodiert auch, bevor der Browser die Tonausgabe freigibt
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const decoder = new Offline(1, 1, 44100);
    buffers.set(id, await new Promise((resolve, reject) => {
      const promise = decoder.decodeAudioData(data, resolve, reject);
      if (promise) promise.catch(reject);
    }));
  }

  /** Lädt einen Klang; nach einem Fehler versucht es der nächste Aufruf erneut. */
  function load(id) {
    if (!loading.has(id)) {
      loading.set(id, fetchSound(id).catch(() => { loading.delete(id); }));
    }
    return loading.get(id);
  }

  /** Spielt einen geladenen Klang (oder einen Ausschnitt); false, wenn er fehlt. */
  function play(ctx, output, id, { delay = 0, offset = 0, length } = {}) {
    const buffer = buffers.get(id);
    if (!buffer) return false;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(output);
    source.start(ctx.currentTime + delay, offset, length === undefined ? buffer.duration : length);
    return true;
  }

  const playNote = (ctx, output, id, index, delay = 0) =>
    play(ctx, output, id, { delay, offset: index * NOTE_SPACING + NOTE_START, length: NOTE_LENGTH });

  return { load, play, playNote };
})();
