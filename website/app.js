'use strict';

const CIRCUMFERENCE = 2 * Math.PI * 92;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 10;
const WARNING_SECONDS = 30;
const COUNTDOWN_SECONDS = 10;
const POLL_MS = 1000;
const SOUND_KEY = 'spieltimer-ton';
const VOICE_KEY = 'spieltimer-stimme';
const END_KEY = 'spieltimer-zugende';
const COUNTDOWN_KEY = 'spieltimer-countdown';
const PHRASE_KEY = 'spieltimer-ansage-satz';
const PIPER_PREFIX = 'piper:'; // Kennzeichen der herunterladbaren Stimmen in der Auswahl
const DEVICE_VOICE = 'geraet';
const CLIP_WAIT_MS = 3000;     // so lange auf eine noch nicht berechnete Ansage warten

const $ = (id) => document.getElementById(id);
const progressFill = document.querySelector('.progress-ring-fill');
progressFill.style.strokeDasharray = CIRCUMFERENCE;

const timerId = new URLSearchParams(location.search).get('t');

let timer = null;         // zuletzt vom Server gemeldeter Stand
let panelOpen = false;    // Namen und QR-Code während des Spiels aufgeklappt
let clockSamples = [];    // Messungen der Abweichung zwischen Server- und Geräteuhr
let clockOffset = 0;
let failures = 0;
let lastSecond = 0;       // zuletzt verarbeitete volle Restsekunde
let intervalId = null;
let pollId = null;
let sliderBusy = false;
let queue = Promise.resolve();
let nextBusy = false;
let ownTurn = -1;         // Zug, der auf diesem Gerät gestartet wurde: Nur dann gibt es hier Töne

// ---------- Verbindung zum Server ----------

async function request(body) {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 8000);
  const sent = Date.now();
  try {
    const response = body
      ? await fetch('api.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: abort.signal,
        })
      : await fetch(`api.php?t=${encodeURIComponent(timerId)}`, { cache: 'no-store', signal: abort.signal });
    const data = await response.json();
    const received = Date.now();
    if (!response.ok) {
      const error = new Error(data.error);
      error.status = response.status;
      throw error;
    }
    updateClock(data.now, sent, received);
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

// Die Messung mit der kürzesten Laufzeit ist die genaueste
function updateClock(serverNow, sent, received) {
  clockSamples.push({ trip: received - sent, offset: serverNow - (sent + received) / 2 });
  clockSamples = clockSamples.slice(-20);
  clockOffset = clockSamples.reduce((a, b) => (b.trip < a.trip ? b : a)).offset;
}

const serverNow = () => Date.now() + clockOffset;

// Änderungen nacheinander senden, damit ihre Reihenfolge erhalten bleibt.
// Liefert die Antwort des Servers oder null, wenn die Anfrage gescheitert ist.
function send(body) {
  const result = queue.then(() => request({ t: timerId, ...body })).then(
    (data) => {
      setFailures(0);
      if (body.action === 'next' && data.accepted) ownTurn = data.timer.turn;
      apply(data.timer);
      return data;
    },
    (error) => { handleError(error, 2); return null; });
  queue = result;
  return result;
}

function handleError(error, weight) {
  if (error.status === 404) {
    showMissing();
    return;
  }
  setFailures(failures + weight);
}

function setFailures(count) {
  failures = count;
  $('offline').hidden = failures < 2;
}

async function poll() {
  clearTimeout(pollId);
  pollId = null;
  try {
    const data = await request();
    setFailures(0);
    apply(data.timer);
  } catch (error) {
    handleError(error, 1);
    if (error.status === 404) return;
  }
  clearTimeout(pollId);
  if (!document.hidden) pollId = setTimeout(poll, POLL_MS);
}

// ---------- Startseite ----------

function initHome() {
  let count = 2;
  const change = (delta) => {
    count = Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, count + delta));
    $('countValue').textContent = count;
    $('countMinus').disabled = count <= MIN_PLAYERS;
    $('countPlus').disabled = count >= MAX_PLAYERS;
  };
  $('countMinus').addEventListener('click', () => change(-1));
  $('countPlus').addEventListener('click', () => change(1));
  change(0);

  $('createBtn').addEventListener('click', async () => {
    $('createBtn').disabled = true;
    $('createError').hidden = true;
    try {
      const data = await request({ action: 'create', count });
      location.assign(`?t=${data.timer.id}`);
    } catch (error) {
      $('createError').textContent = error.status
        ? `${error.message}.`
        : 'Der Timer konnte nicht erstellt werden. Bitte prüfe die Verbindung und versuche es noch einmal.';
      $('createError').hidden = false;
      $('createBtn').disabled = false;
    }
  });
  // Nach „Zurück“ im Browser kann die Seite mit gesperrtem Knopf wiederkommen
  window.addEventListener('pageshow', () => { $('createBtn').disabled = false; });
  $('homeScreen').hidden = false;
}

function showMissing() {
  clearTimeout(pollId);
  stopTicking();
  stopSpeech();
  timer = null;
  for (const id of ['setupScreen', 'selectScreen', 'gameScreen', 'offline']) $(id).hidden = true;
  $('missingScreen').hidden = false;
}

// ---------- Timer-Seite ----------

const playerName = (index) => timer.names[index] || `Spieler ${index + 1}`;

function formatTime(seconds) {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function remainingMs() {
  const duration = timer.duration * 1000;
  return Math.min(duration, Math.max(0, timer.startedAt + duration - serverNow()));
}

function buildNames() {
  timer.names.forEach((_, i) => {
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 20;
    input.autocomplete = 'off';
    input.placeholder = `Name Spieler ${i + 1}`;
    input.setAttribute('aria-label', input.placeholder);
    let delay = null;
    const save = async () => {
      clearTimeout(delay);
      if (!input.dataset.dirty) return;
      const value = input.value;
      const ok = await send({ action: 'name', index: i, name: value });
      if (ok && input.value === value) {
        delete input.dataset.dirty;
        render();
      } else if (!ok && timer) {
        delay = setTimeout(save, 2000);
      }
    };
    input.addEventListener('input', () => {
      input.dataset.dirty = '1';
      clearTimeout(delay);
      delay = setTimeout(save, 500);
    });
    input.addEventListener('blur', save);
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      const next = $('names').children[i + 1];
      if (next) next.focus(); else input.blur();
    });
    $('names').appendChild(input);
  });
}

function buildQrCode() {
  const link = `${location.origin}${location.pathname}?t=${timerId}`;
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  $('qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  $('link').textContent = link;
}

function apply(state) {
  if (timer && state.rev < timer.rev) return; // verspätete Antwort
  const previous = timer;
  timer = state;
  if (!previous) {
    buildNames();
    buildQrCode();
  }
  if (!previous || previous.turn !== timer.turn) turnChanged(!previous);
  render();
}

function turnChanged(firstLoad) {
  stopTicking();
  stopSpeech();
  stopFinish();
  panelOpen = false;
  $('timerDisplay').classList.remove('finished');
  if (timer.current < 0) {
    releaseWakeLock();
    fullscreenDeclined = false;
    return;
  }
  const ms = remainingMs();
  if (ms === 0) {
    showFinished();
    return;
  }
  if (firstLoad || timer.duration * 1000 - ms >= 5000) {
    // Beim Öffnen mitten im Zug keine bereits verstrichenen Signale nachholen
    lastSecond = Math.ceil(ms / 1000);
  } else {
    // +1, damit bei 10 Sekunden Zugzeit auch die erste Sekunde einen Ton erhält;
    // bei genau 30 Sekunden Zugzeit entfällt das Warnsignal
    lastSecond = timer.duration === WARNING_SECONDS ? timer.duration : timer.duration + 1;
  }
  intervalId = setInterval(tick, 50);
  tick();
  requestWakeLock();
}

function render() {
  if (!timer) return;
  const running = timer.current >= 0;
  const selecting = !running && Number.isInteger(timer.next); // nach einem Reset
  const idle = !running && !selecting;                        // noch gar nicht gestartet
  const showSetup = idle || panelOpen;
  $('setupScreen').hidden = !showSetup;
  $('selectScreen').hidden = showSetup || !selecting;
  $('gameScreen').hidden = showSetup || !running;

  [...$('names').children].forEach((input, i) => {
    if (input !== document.activeElement && !input.dataset.dirty) input.value = timer.names[i];
  });
  if (!sliderBusy) $('durationSlider').value = timer.seconds;
  updateSliderLabel();
  $('durationNote').hidden = idle;
  $('setupStartLabel').textContent = idle ? 'Start' : 'Zurück zum Timer';
  $('setupStartSub').textContent = idle ? `${playerName(0)} beginnt` : '';

  if (selecting) renderSelection();
  if (running) {
    $('playerName').textContent = playerName(timer.current);
    $('startSub').textContent = `Nächster Zug: ${playerName((timer.current + 1) % timer.names.length)}`;
  }
  renderSound();
  prepareAnnouncements();
}

/** Spielerauswahl nach einem Reset. */
function renderSelection() {
  const list = $('playerList');
  if (list.children.length === 0) {
    list.append(...timer.names.map((_, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.addEventListener('click', () => send({ action: 'select', index: i, turn: timer.turn }));
      return button;
    }));
  }
  [...list.children].forEach((button, i) => {
    button.textContent = playerName(i);
    button.setAttribute('aria-pressed', String(i === timer.next));
  });
  $('selectTime').textContent = formatTime(timer.seconds);
  $('selectStartSub').textContent = `${playerName(timer.next)} beginnt`;
}

function updateSliderLabel() {
  const seconds = Number($('durationSlider').value);
  $('sliderValue').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} min`;
}

function updateDisplay(ms) {
  $('timeText').textContent = formatTime(Math.ceil(ms / 1000));
  progressFill.style.strokeDashoffset = CIRCUMFERENCE * (1 - ms / (timer.duration * 1000));
}

function tick() {
  const ms = remainingMs();
  const second = Math.ceil(ms / 1000);
  updateDisplay(ms);
  if (second >= lastSecond) return;
  const audible = timer.turn === ownTurn;

  if (second === 0) {
    showFinished();
    if (audible && soundOn) playFinish(playerName(timer.current));
    if (audible && soundOn && navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 200]);
  } else if (!audible) {
    // Töne kommen nur von dem Gerät, das den Zug gestartet hat
  } else if (second <= COUNTDOWN_SECONDS) {
    playNote(COUNTDOWN_SECONDS - second);
  } else if (second <= WARNING_SECONDS && lastSecond > WARNING_SECONDS) {
    playNote(2);
    playNote(2, 0.35);
  }
  lastSecond = second;
}

function stopTicking() {
  clearInterval(intervalId);
  intervalId = null;
}

function showFinished() {
  stopTicking();
  releaseWakeLock();
  updateDisplay(0);
  $('timerDisplay').classList.add('finished');
}

async function nextTurn() {
  if (nextBusy || !timer) return;
  if (!fullscreenDeclined) enterFullscreen(); // nur direkt beim Tippen erlaubt, also vor der Anfrage
  nextBusy = true;
  document.activeElement.blur(); // offene Namenseingabe vorher speichern
  const data = await send({ action: 'next', turn: timer.turn });
  if (data && data.accepted && timer.turn === ownTurn) announce(playerName(timer.current));
  nextBusy = false;
}

// ---------- Vollbild ----------

// Safari auf dem iPhone bietet für Webseiten kein Vollbild an; dort fehlt der Knopf
const fullscreenPossible = Boolean(document.fullscreenEnabled);
let fullscreenDeclined = false; // in diesem Spiel von Hand beendet: nicht erneut einschalten

function enterFullscreen() {
  if (!fullscreenPossible || document.fullscreenElement) return;
  document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

function initFullscreen() {
  $('fullscreenBtn').hidden = !fullscreenPossible;
  $('fullscreenBtn').addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      fullscreenDeclined = false;
      enterFullscreen();
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    $('fullscreenBtn').textContent = active ? 'Vollbild aus' : 'Vollbild';
    if (!active) fullscreenDeclined = true;
  });
}

// ---------- Ton, Sprache, Bildschirm ----------

let soundOn = true;
let audioCtx = null;
let finishGain = null;   // Lautstärkeregler des Schlusstons, zum Abbrechen beim nächsten Zug
let utterance = null;
let wakeLock = null;
let voiceChoice = null;   // auf diesem Gerät gewählte Stimme
let endChoice = END_TONES[0].id; // Ton oder Ansage am Zugende auf diesem Gerät
let countdownChoice = COUNTDOWN_SOUNDS[0].id;
let fullPhrase = false;   // „… ist an der Reihe“ mitsprechen statt nur den Namen
let voiceState = {};      // Zustand der herunterladbaren Stimme: { step, bytes, progress }
let speechToken = 0;      // steigt mit jeder neuen oder abgebrochenen Ansage
let clipSource = null;
const voicesLoaded = new Set();
const downloading = new Set();
try { voiceChoice = localStorage.getItem(VOICE_KEY); } catch (e) {}
try { fullPhrase = localStorage.getItem(PHRASE_KEY) === 'ja'; } catch (e) {}
try {
  // Eine gespeicherte Wahl, die es nicht mehr gibt, fällt auf den Standard zurück
  const stored = (key, options, fallback) => {
    const id = localStorage.getItem(key);
    return options.some((option) => option.id === id) ? id : fallback;
  };
  endChoice = stored(END_KEY, [...END_TONES, ...END_SENTENCES], endChoice);
  countdownChoice = stored(COUNTDOWN_KEY, COUNTDOWN_SOUNDS, countdownChoice);
} catch (e) {}
try { soundOn = localStorage.getItem(SOUND_KEY) !== 'aus'; } catch (e) {}

const audioReady = () => audioCtx !== null && audioCtx.state === 'running';

// Browser geben Töne erst nach einem Tippen auf die Seite frei
function unlockAudio() {
  if (!soundOn || audioReady()) return;
  try {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (window.speechSynthesis) {
        const silent = new SpeechSynthesisUtterance(' ');
        silent.volume = 0;
        speechSynthesis.speak(silent);
      }
    }
    audioCtx.resume();
  } catch (e) {}
}

function renderSound() {
  const label = soundOn ? 'Ton ist an' : 'Ton ist aus';
  for (const button of document.querySelectorAll('.btn-sound')) button.textContent = label;
  $('endTestBtn').disabled = $('countdownTestBtn').disabled = !soundOn;
}

function toggleSound() {
  soundOn = !soundOn;
  try { localStorage.setItem(SOUND_KEY, soundOn ? 'an' : 'aus'); } catch (e) {}
  if (soundOn) {
    unlockAudio();
  } else {
    stopFinish();
    stopSpeech();
  }
  renderSound();
}

/** Ton des Countdowns, 0 (tief) bis 9 (hoch). */
function playNote(index, delay = 0, output = audioCtx && audioCtx.destination) {
  if (!soundOn || !audioReady()) return;
  try {
    if (!klaenge.playNote(audioCtx, output, countdownChoice, index, delay)) beep(523 * 2 ** (index / 7), delay, 0.18);
  } catch (e) {}
}

// Nur falls ein Klang nicht geladen werden konnte
function beep(frequency, delay, duration) {
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.frequency.value = frequency;
  const t = audioCtx.currentTime + delay;
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.4, t + 0.01);
  gain.gain.linearRampToValueAtTime(0, t + duration);
  osc.start(t);
  osc.stop(t + duration);
}

// Auch der Ersatz für eine fehlende Ansage muss bereitliegen
const endTone = () => (END_TONES.find((tone) => tone.id === endChoice) || END_TONES[0]).id;

function prepareSounds() {
  return Promise.all([klaenge.load(endTone()), klaenge.load(countdownChoice)]);
}

const endSentence = () => END_SENTENCES.find((sentence) => sentence.id === endChoice);

/** Signal am Zugende: gewählter Ton oder gewählte Ansage. */
async function playFinish(player) {
  stopFinish();
  const chosen = endSentence();
  // Ohne jede Stimme ertönt wenigstens ein Ton
  if (!chosen || !await speakText(chosen.text(player))) playEndTone();
}

function playEndTone() {
  if (!audioReady()) return;
  try {
    openFinishOutput();
    if (!klaenge.play(audioCtx, finishGain, endTone())) beep(1047, 0, 1.5);
  } catch (e) {}
}

function openFinishOutput() {
  stopFinish();
  finishGain = audioCtx.createGain();
  finishGain.connect(audioCtx.destination);
}

/** Hörprobe: die Tonfolge des Countdowns im Schnelldurchlauf. */
async function testCountdown() {
  await prepareSounds();
  if (!soundOn || !audioReady()) return;
  stopSpeech();
  openFinishOutput();
  for (let i = 0; i < COUNTDOWN_SECONDS; i++) playNote(i, i * 0.3, finishGain);
}

function stopFinish() {
  if (finishGain) finishGain.disconnect();
  finishGain = null;
}

function stopSpeech() {
  speechToken++;
  if (clipSource) {
    try { clipSource.stop(); } catch (e) {}
    clipSource = null;
  }
  const synth = window.speechSynthesis;
  if (synth && (synth.speaking || synth.pending)) synth.cancel();
}

const germanVoices = () => (window.speechSynthesis ? speechSynthesis.getVoices() : [])
  .filter((voice) => voice.lang.toLowerCase().startsWith('de'));

// Gewählte Stimme, sonst eine möglichst natürlich klingende
function currentVoice() {
  const voices = germanVoices();
  return voices.find((voice) => voice.voiceURI === voiceChoice)
    || voices.find((voice) => /natural|premium|enhanced|erweitert|google/i.test(voice.name))
    || voices[0];
}

// ---------- Auswahl der Stimme ----------

const sentence = (name) => (fullPhrase ? `${name} ist an der Reihe!` : `${name}!`);
const piperId = () => (piper.supported && voiceChoice && voiceChoice.startsWith(PIPER_PREFIX)
  && piper.find(voiceChoice.slice(PIPER_PREFIX.length)) ? voiceChoice.slice(PIPER_PREFIX.length) : null);
const megabytes = (bytes) => `${Math.ceil(bytes / 1e6)} MB`;

function renderVoices() {
  const device = germanVoices();
  // Ohne Piper lohnt sich die Auswahl nur bei mehreren Stimmen auf dem Gerät
  $('voiceBox').hidden = !piper.supported && device.length < 2;

  const own = document.createElement('optgroup');
  own.label = 'Auf diesem Gerät vorhanden';
  const selected = currentVoice();
  if (device.length < 2) {
    own.append(new Option('Stimme des Geräts', DEVICE_VOICE, false, !piperId()));
  } else {
    own.append(...device.map((voice) =>
      new Option(voice.name, voice.voiceURI, false, !piperId() && voice === selected)));
  }
  const free = document.createElement('optgroup');
  free.label = 'Zum Herunterladen';
  free.append(...piper.VOICES.map((voice) => new Option(
    voicesLoaded.has(voice.id) ? `${voice.name} – geladen` : `${voice.name} – Download nötig`,
    PIPER_PREFIX + voice.id, false, piperId() === voice.id)));
  $('voiceSelect').replaceChildren(own, ...(piper.supported ? [free] : []));
  $('voiceInfo').hidden = $('voiceCredits').hidden = !piper.supported;
  renderVoiceState();
}

function renderVoiceState() {
  const id = piperId();
  const name = id && piper.find(id).name;
  const messages = {
    missing: `„${name}“ muss vor der ersten Nutzung heruntergeladen werden (ca. ${megabytes(voiceState.bytes)}), am besten im WLAN. Bis dahin spricht die Stimme des Geräts.`,
    loading: `„${name}“ wird heruntergeladen: ${Math.floor((voiceState.progress || 0) * 100)} %`,
    loadError: 'Der Download hat nicht geklappt. Bitte prüfe die Verbindung und versuche es noch einmal.',
    starting: `„${name}“ wird vorbereitet. Das kann beim ersten Mal etwas dauern.`,
    startError: `„${name}“ lässt sich auf diesem Gerät nicht starten. Es spricht die Stimme des Geräts.`,
    ready: `„${name}“ ist bereit.`,
  };
  const step = id ? voiceState.step : null;
  $('voiceStatus').textContent = messages[step] || '';
  $('voiceStatus').hidden = !messages[step];
  $('voiceDownloadBtn').hidden = !['missing', 'loadError', 'startError'].includes(step);
  $('voiceDownloadBtn').textContent = step === 'startError' ? 'Noch einmal versuchen' : 'Jetzt herunterladen';
  $('voiceTestBtn').disabled = Boolean(id) && step !== 'ready';
}

function setVoiceState(id, state) {
  if (piperId() !== id) return; // inzwischen wurde eine andere Stimme gewählt
  voiceState = state;
  renderVoiceState();
}

async function refreshLoadedVoices() {
  if (!piper.supported) return;
  for (const voice of piper.VOICES) {
    if (await piper.missingBytes(voice.id) === 0) voicesLoaded.add(voice.id);
    else voicesLoaded.delete(voice.id);
  }
  renderVoices();
}

/** Bereitet die gewählte Stimme vor, soweit das ohne Download geht. */
async function useVoice(automatic) {
  const id = piperId();
  piper.stop();
  voiceState = {};
  renderVoiceState();
  if (!id) return;
  try {
    const bytes = await piper.missingBytes(id);
    if (bytes > 0) {
      setVoiceState(id, { step: 'missing', bytes });
      return;
    }
  } catch (e) {
    setVoiceState(id, { step: 'startError' });
    return;
  }
  if (automatic && !piper.mayAutoStart()) {
    setVoiceState(id, { step: 'startError' });
    return;
  }
  await startVoice(id);
}

async function startVoice(id) {
  if (piperId() !== id) return;
  setVoiceState(id, { step: 'starting' });
  try {
    await piper.start(id);
    if (piper.isReady(id)) setVoiceState(id, { step: 'ready' });
  } catch (e) {
    setVoiceState(id, { step: 'startError' });
  }
}

async function downloadVoice() {
  const id = piperId();
  if (!id || downloading.has(id)) return;
  downloading.add(id);
  setVoiceState(id, { step: 'loading', progress: 0 });
  try {
    await piper.download(id, (progress) => setVoiceState(id, { step: 'loading', progress }));
  } catch (e) {
    setVoiceState(id, { step: 'loadError' });
    return;
  } finally {
    downloading.delete(id);
  }
  await refreshLoadedVoices();
  await startVoice(id);
}

function initSoundChoice() {
  const group = (label, entries) => {
    const element = document.createElement('optgroup');
    element.label = label;
    element.append(...entries.map(({ id, name }) => new Option(name, id, false, id === endChoice)));
    return element;
  };
  $('endSelect').replaceChildren(group('Ton', END_TONES), group('Ansage', END_SENTENCES));
  $('endSelect').addEventListener('change', () => {
    endChoice = $('endSelect').value;
    try { localStorage.setItem(END_KEY, endChoice); } catch (e) {}
    stopSpeech();
    stopFinish();
    prepareAnnouncements();
  });
  $('endTestBtn').addEventListener('click', async () => {
    await prepareSounds();
    if (soundOn) playFinish(timer ? playerName(0) : 'Spieler 1');
  });

  $('countdownSelect').replaceChildren(...COUNTDOWN_SOUNDS.map(({ id, name }) =>
    new Option(name, id, false, id === countdownChoice)));
  $('countdownSelect').addEventListener('change', () => {
    countdownChoice = $('countdownSelect').value;
    try { localStorage.setItem(COUNTDOWN_KEY, countdownChoice); } catch (e) {}
    stopFinish();
    prepareSounds();
  });
  $('countdownTestBtn').addEventListener('click', testCountdown);
}

function prepareAnnouncements() {
  if (!timer) return;
  prepareSounds();
  const players = timer.names.map((_, i) => playerName(i));
  const ending = endSentence();
  piper.prepare([...new Set([...players.map(sentence), ...(ending ? players.map(ending.text) : [])])]);
}

function announce(name) {
  if (soundOn) speakText(sentence(name));
}

/** Spricht den Text. false: Es steht keine Stimme zur Verfügung. */
async function speakText(text) {
  stopSpeech();
  const token = speechToken;
  const clip = piperId() && audioReady() ? await piper.clip(text, CLIP_WAIT_MS) : null;
  if (token !== speechToken) return true; // inzwischen gestoppt oder neue Ansage
  if (clip) playClip(clip);
  else if (window.speechSynthesis) speakWithDevice(text);
  else return false;
  return true;
}

function playClip(clip) {
  try {
    const buffer = audioCtx.createBuffer(1, clip.samples.length, clip.rate);
    buffer.copyToChannel(clip.samples, 0);
    clipSource = audioCtx.createBufferSource();
    clipSource.buffer = buffer;
    clipSource.connect(audioCtx.destination);
    clipSource.start();
  } catch (e) {}
}

function speakWithDevice(text) {
  try {
    utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'de-DE';
    // Etwas höher und schneller klingt fröhlicher
    utterance.pitch = 1.3;
    utterance.rate = 1.1;
    const voice = currentVoice();
    if (voice) utterance.voice = voice;
    speechSynthesis.speak(utterance);
  } catch (e) {}
}

// Bildschirm während eines Zuges eingeschaltet lassen (falls unterstützt)
async function requestWakeLock() {
  if (!navigator.wakeLock || wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (wakeLock || intervalId === null) { lock.release(); return; }
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
  } catch (e) {}
}

function releaseWakeLock() {
  if (wakeLock) wakeLock.release();
  wakeLock = null;
}

// ---------- Start ----------

function initTimer() {
  initFullscreen();
  $('setupStartBtn').addEventListener('click', () => {
    if (timer && panelOpen) { panelOpen = false; render(); } else nextTurn();
  });
  $('startBtn').addEventListener('click', nextTurn);
  $('resetBtn').addEventListener('click', () => send({ action: 'reset' }));
  $('selectStartBtn').addEventListener('click', nextTurn);
  for (const button of document.querySelectorAll('.btn-panel')) {
    button.addEventListener('click', () => { panelOpen = true; render(); });
  }
  for (const button of document.querySelectorAll('.btn-sound')) button.addEventListener('click', toggleSound);
  document.addEventListener('click', unlockAudio, true);

  const slider = $('durationSlider');
  slider.addEventListener('input', () => { sliderBusy = true; updateSliderLabel(); });
  slider.addEventListener('change', async () => {
    const seconds = Number(slider.value);
    await send({ action: 'seconds', seconds });
    if (Number(slider.value) === seconds) sliderBusy = false;
    render();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    clockSamples = []; // Geräteuhr kann im Ruhezustand abgewichen sein
    poll();
    if (intervalId !== null) requestWakeLock();
  });

  $('voiceSelect').addEventListener('change', () => {
    voiceChoice = $('voiceSelect').value;
    try { localStorage.setItem(VOICE_KEY, voiceChoice); } catch (e) {}
    speechToken++;
    useVoice(false);
  });
  $('voiceDownloadBtn').addEventListener('click', () => {
    if (voiceState.step === 'startError') useVoice(false); else downloadVoice();
  });
  $('voiceTestBtn').addEventListener('click', () => speakText(sentence(timer ? playerName(0) : 'Spieler 1')));
  $('phraseCheck').checked = fullPhrase;
  $('phraseCheck').addEventListener('change', () => {
    fullPhrase = $('phraseCheck').checked;
    try { localStorage.setItem(PHRASE_KEY, fullPhrase ? 'ja' : 'nein'); } catch (e) {}
    stopSpeech();
    prepareAnnouncements();
  });
  initSoundChoice();
  renderVoices();
  refreshLoadedVoices().catch(() => {});
  useVoice(true);
  // Viele Browser laden die Stimmen erst nach und nach
  if (window.speechSynthesis && speechSynthesis.addEventListener) {
    speechSynthesis.addEventListener('voiceschanged', renderVoices);
  }
  poll();
}

if (timerId === null) initHome(); else initTimer();
