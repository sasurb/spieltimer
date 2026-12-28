'use strict';

// Schlusstöne: Jeder Ton ist eine Liste von Klängen
// [Beginn s, Dauer s, Frequenz Hz, Wellenform, Lautstärke, ausklingend?]
const repeat = (count, gap, sounds) => Array.from({ length: count }, (_, i) =>
  sounds.map(([start, ...rest]) => [start + i * gap, ...rest])).flat();

const END_TONES = [
  { id: 'zweiklang', name: 'Zweiklang', sounds: repeat(3, 0.75, [
    [0, 0.22, 1568, 'square', 0.7], [0.22, 0.4, 1047, 'square', 0.7]]) },
  { id: 'gong', name: 'Gong', sounds: repeat(2, 1.1, [
    [0, 1.8, 523, 'triangle', 0.54, true], [0, 1.4, 1046, 'triangle', 0.3, true],
    [0, 1.0, 1444, 'sine', 0.24, true], [0, 0.5, 2824, 'sine', 0.14, true]]) },
  { id: 'wecker', name: 'Wecker', sounds: repeat(2, 1, repeat(6, 0.12, [
    [0, 0.06, 1760, 'square', 0.6], [0.06, 0.06, 2093, 'square', 0.6]])) },
  { id: 'fanfare', name: 'Fanfare', sounds: [
    [0, 0.16, 784, 'sawtooth', 0.6], [0.18, 0.16, 784, 'sawtooth', 0.6], [0.36, 0.16, 784, 'sawtooth', 0.6],
    [0.54, 1.1, 1047, 'sawtooth', 0.4], [0.54, 1.1, 1319, 'sawtooth', 0.3], [0.54, 1.1, 1568, 'sawtooth', 0.25]] },
  { id: 'hupe', name: 'Hupe', sounds: repeat(2, 0.75, [
    [0, 0.55, 440, 'sawtooth', 0.45], [0, 0.55, 554, 'sawtooth', 0.45]]) },
];

// Ansagen als Alternative zum Ton; sie nutzen die gewählte Stimme
const END_SENTENCES = [
  { id: 'zug', name: '„Der Zug ist beendet!“', text: () => 'Der Zug ist beendet!' },
  { id: 'zeit', name: '„Die Zeit ist um!“', text: () => 'Die Zeit ist um!' },
  { id: 'name', name: '„[Name], deine Zeit ist um!“', text: (player) => `${player}, deine Zeit ist um!` },
];

function scheduleTone(ctx, output, tone) {
  for (const [start, duration, frequency, type, volume, fading] of tone.sounds) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(output);
    osc.type = type;
    osc.frequency.value = frequency;
    const t = ctx.currentTime + start;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.01);
    if (fading) {
      gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    } else {
      gain.gain.setValueAtTime(volume, t + duration - Math.min(0.05, duration / 4));
      gain.gain.linearRampToValueAtTime(0, t + duration);
    }
    osc.start(t);
    osc.stop(t + duration);
  }
}
