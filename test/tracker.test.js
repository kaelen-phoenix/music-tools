// Test de punta a punta del análisis: sintetiza un patrón tipo salsa
// (campana, clave 3-2, bajo tumbao, conga) y lo pasa por el MISMO worklet
// y el MISMO BeatTracker que usa el navegador.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { BeatTracker } from '../public/beat-tracker.js';

const SR = 44100;
// Convención de DJ (Virtual DJ, etc.): la salsa a 190 pasos/min se lee 95 BPM
const dj = (bpm) => (bpm > 150 ? bpm / 2 : bpm);

function loadProcessor() {
  const messages = [];
  let Klass;
  const ctx = {
    sampleRate: SR,
    currentTime: 0,
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (m) => messages.push(m) }; } },
    registerProcessor: (_name, k) => { Klass = k; },
    Math, Float32Array, Uint32Array,
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../public/onset-processor.js', import.meta.url), 'utf8'), ctx);
  return { proc: new Klass(), ctx, messages };
}

function synthSalsa({ bpm, seconds, offset = 0.37, seed = 1 }) {
  const out = new Float32Array(Math.round(seconds * SR));
  const beat = 60 / bpm;
  let rnd = seed;
  const noise = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const hit = (t, freq, dur, amp) => {
    const i0 = Math.round(t * SR);
    const n = Math.round(dur * SR);
    for (let i = 0; i < n && i0 + i < out.length; i++) {
      if (i0 + i < 0) continue;
      out[i0 + i] += amp * Math.exp((-6 * i) / n) * Math.sin((2 * Math.PI * freq * i) / SR);
    }
  };
  const bars = Math.ceil(seconds / (4 * beat)) + 1;
  for (let b = 0; b < bars; b++) {
    const t0 = offset + b * 4 * beat; // t0 = "1" (o "5") del compás
    for (let k = 0; k < 4; k++) hit(t0 + k * beat, 900, 0.06, k === 0 ? 0.25 : 0.18); // campana
    hit(t0 + 1.5 * beat, 70, beat * 1.4, 0.5); // bajo tumbao: "2&"
    hit(t0 + 3 * beat, 55, beat * 1.4, 0.6); // bajo tumbao: "4"
    hit(t0 + 3 * beat, 330, 0.12, 0.3); // conga tono abierto en el 4
    hit(t0 + 3.5 * beat, 330, 0.12, 0.25);
    const clave = b % 2 === 0 ? [0, 1.5, 3] : [1, 2]; // clave 3-2
    for (const c of clave) hit(t0 + c * beat, 2500, 0.03, 0.2);
  }
  for (let i = 0; i < out.length; i++) out[i] += 0.01 * noise();
  return { audio: out, beatTimes: (n) => offset + n * beat };
}

function run({ bpm, seconds, minBpm, maxBpm, audio: given }) {
  const { proc, ctx, messages } = loadProcessor();
  const synth = given ? { audio: given } : synthSalsa({ bpm, seconds });
  const { audio, beatTimes } = synth;
  const range = minBpm ? { minBpm, maxBpm } : {};
  const tracker = new BeatTracker({ frameDur: 512 / SR, ...range });
  const beats = [];
  const periods = [];
  let locks = 0;
  const block = 128;
  let nextAnalysis = 0.25;
  for (let i = 0; i + block <= audio.length; i += block) {
    ctx.currentTime = i / SR;
    proc.process([[audio.subarray(i, i + block)]]);
    while (messages.length) {
      const m = messages.shift();
      if (m.type !== 'init') tracker.push(m);
    }
    const now = (i + block) / SR;
    if (now >= nextAnalysis) {
      nextAnalysis += 0.25;
      if (tracker.step(now).event === 'lock') { beats.length = 0; locks++; }
      if (tracker.clock) periods.push({ now, bpm: 60 / tracker.clock.period });
    }
    const c = tracker.clock;
    while (c && c.next <= now) {
      beats.push({ t: c.next, idx: c.index++ });
      c.next += c.period;
    }
  }
  const acc = tracker.barAccents(beats);
  return { tracker, beats, acc, beatTimes, beat: 60 / bpm, periods, locks };
}

for (const bpm of [165, 190, 215]) {
  test(`salsa de ${bpm} pasos/min: ${dj(bpm)} BPM y fase`, () => {
    const { tracker, beats, beatTimes, beat } = run({ bpm, seconds: 25 });
    assert.ok(tracker.clock, 'debería enganchar el pulso');
    const est = 60 / tracker.clock.period;
    assert.ok(Math.abs(est - dj(bpm)) / dj(bpm) < 0.02, `BPM estimado ${est.toFixed(1)} vs ${dj(bpm)}`);

    // fase: los últimos 8 tiempos deben caer cerca de los reales
    const last = beats.slice(-8);
    const errs = last.map((b) => {
      const n = Math.round((b.t - beatTimes(0)) / beat);
      return Math.abs(b.t - beatTimes(n));
    });
    const maxErr = Math.max(...errs);
    assert.ok(maxErr < 0.035, `error de fase máx ${(maxErr * 1000).toFixed(0)} ms`);
  });
}

test('silencio no engancha', () => {
  const { proc, ctx, messages } = loadProcessor();
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  const audio = new Float32Array(SR * 6);
  for (let i = 0; i + 128 <= audio.length; i += 128) {
    ctx.currentTime = i / SR;
    proc.process([[audio.subarray(i, i + 128)]]);
  }
  for (const m of messages) if (m.type !== 'init') tracker.push(m);
  assert.ok(tracker.level() < 0.002);
});

test('con el rango ÷2 (75–115) cuenta a la mitad: 190 → 95', () => {
  const { tracker, beats, beatTimes, beat } = run({ bpm: 190, seconds: 25, minBpm: 75, maxBpm: 115 });
  assert.ok(tracker.clock, 'debería enganchar el pulso');
  const est = 60 / tracker.clock.period;
  assert.ok(Math.abs(est - 95) / 95 < 0.02, `BPM estimado ${est.toFixed(1)} vs 95`);
  // cada paso tiene que caer sobre un tiempo real de la música
  const maxErr = Math.max(...beats.slice(-6).map((b) => {
    const n = Math.round((b.t - beatTimes(0)) / beat);
    return Math.abs(b.t - beatTimes(n));
  }));
  assert.ok(maxErr < 0.035, `error de fase máx ${(maxErr * 1000).toFixed(0)} ms`);
});

// ---------- tempo acumulado por tema ----------

const concat = (...parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const phaseErr = (beats, t0, beat, from) => Math.max(...beats.filter((b) => b.t > from).slice(-8).map((b) => {
  const n = Math.round((b.t - t0) / beat);
  return Math.abs(b.t - (t0 + n * beat));
}));

test('dentro de un tema el BPM se afina y queda quieto', () => {
  const { periods, locks } = run({ bpm: 190, seconds: 40 });
  assert.equal(locks, 1, 'no debería re-engancharse');
  const late = periods.filter((p) => p.now > 20).map((p) => p.bpm);
  const spread = Math.max(...late) - Math.min(...late);
  assert.ok(spread < 0.5, `en los últimos 20 s el BPM varió ${spread.toFixed(2)}`);
  assert.ok(Math.abs(late.at(-1) - 95) < 0.15, `BPM final ${late.at(-1).toFixed(2)} (debería ser 95.00)`);
});

test('un break sin percusión no pierde el conteo', () => {
  const a = synthSalsa({ bpm: 190, seconds: 18 }).audio;
  const brk = new Float32Array(SR * 6);
  for (let i = 0; i < brk.length; i++) {
    const t = i / SR;
    brk[i] = 0.04 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t) + Math.sin(2 * Math.PI * 330 * t));
  }
  // la vuelta sigue en el mismo compás que antes del break
  const beat = 60 / 190;
  const back = synthSalsa({ bpm: 190, seconds: 16, offset: (0.37 + Math.ceil((24 - 0.37) / beat) * beat) - 24 }).audio;
  const { periods, locks, beats } = run({ bpm: 190, audio: concat(a, brk, back) });
  assert.equal(locks, 1, `se re-enganchó ${locks - 1} veces`);
  assert.ok(Math.abs(periods.at(-1).bpm - 95) < 1, `BPM final ${periods.at(-1).bpm.toFixed(1)}`);
  const err = phaseErr(beats, 0.37, beat, 30);
  assert.ok(err < 0.035, `error de fase tras el break ${(err * 1000).toFixed(0)} ms`);
});

test('tema nuevo después de un silencio: recalcula el tempo', () => {
  const a = synthSalsa({ bpm: 190, seconds: 20 }).audio;
  const gap = new Float32Array(SR * 3);
  const b = synthSalsa({ bpm: 168, seconds: 20, offset: 0.2, seed: 7 }).audio;
  const { periods, beats } = run({ bpm: 168, audio: concat(a, gap, b) });
  assert.ok(Math.abs(periods.at(-1).bpm - 84) < 1, `BPM final ${periods.at(-1).bpm.toFixed(1)}`);
  const err = phaseErr(beats, 23.2, 60 / 168, 35);
  assert.ok(err < 0.035, `error de fase en el tema nuevo ${(err * 1000).toFixed(0)} ms`);
});

test('tema nuevo sin silencio en el medio: también lo detecta', () => {
  const a = synthSalsa({ bpm: 190, seconds: 20 }).audio;
  const b = synthSalsa({ bpm: 165, seconds: 30, offset: 0.2, seed: 7 }).audio;
  const { periods } = run({ bpm: 165, audio: concat(a, b) });
  assert.ok(Math.abs(periods.at(-1).bpm - 82.5) < 1, `BPM final ${periods.at(-1).bpm.toFixed(1)}`);
});

// ---------- temas que no son salsa rápida ----------

function synthHouse({ bpm, seconds, offset = 0.25 }) {
  const out = new Float32Array(Math.round(seconds * SR));
  const beat = 60 / bpm;
  const hit = (t, freq, dur, amp, noisy = 0) => {
    const i0 = Math.round(t * SR), n = Math.round(dur * SR);
    let r = 12345;
    for (let i = 0; i < n && i0 + i < out.length; i++) {
      const nz = noisy ? ((r = (r * 16807) % 2147483647) / 2147483647) * 2 - 1 : 0;
      out[i0 + i] += amp * Math.exp((-6 * i) / n) * ((1 - noisy) * Math.sin((2 * Math.PI * freq * i) / SR) + noisy * nz);
    }
  };
  for (let k = 0; offset + k * beat < seconds; k++) {
    const t = offset + k * beat;
    hit(t, 55, 0.25, 0.7); // bombo en cada tiempo
    hit(t + beat / 2, 8000, 0.05, 0.15, 1); // hi-hat a contratiempo
    if (k % 2) hit(t, 1500, 0.12, 0.25, 0.8); // clap en 2 y 4
  }
  return { audio: out, beatTimes: (n) => offset + n * beat };
}

for (const bpm of [100, 110, 124, 128]) {
  test(`tema tipo house a ${bpm} BPM`, () => {
    const synth = synthHouse({ bpm, seconds: 25 });
    const { tracker } = run({ bpm, audio: synth.audio, minBpm: undefined, maxBpm: undefined });
    const est = 60 / tracker.clock.period;
    assert.ok(Math.abs(est - bpm) / bpm < 0.02, `BPM estimado ${est.toFixed(1)} vs ${bpm}`);
  });
}

test('salsa a 128 BPM de pasos', () => {
  const { tracker } = run({ bpm: 128, seconds: 25, minBpm: undefined, maxBpm: undefined });
  const est = 60 / tracker.clock.period;
  assert.ok(Math.abs(est - 128) / 128 < 0.02, `BPM estimado ${est.toFixed(1)} vs 128`);
});


// ---------- mismo tema = mismo tempo ----------

test('una sección engañosa del tema (patrón 3 contra 2) no cambia el tempo', () => {
  const bpm = 190, beat = 60 / bpm, off = 0.37;
  const a = synthSalsa({ bpm, seconds: 15 }).audio;
  // 12 s sólo con golpes cada 1.5 tiempos y a contratiempo: sugieren otro tempo
  const tricky = new Float32Array(SR * 12);
  const hit = (t, f, d, amp) => {
    const i0 = Math.round(t * SR), n = Math.round(d * SR);
    for (let i = 0; i < n && i0 + i < tricky.length; i++) tricky[i0 + i] += amp * Math.exp((-6 * i) / n) * Math.sin((2 * Math.PI * f * i) / SR);
  };
  const t0 = off + Math.ceil((15 - off) / beat) * beat - 15; // sigue la misma grilla
  for (let k = 0; t0 + k * 1.5 * beat < 12; k++) hit(t0 + k * 1.5 * beat, 600, 0.08, 0.35);
  for (let k = 0; t0 + (k + 0.5) * beat < 12; k++) hit(t0 + (k + 0.5) * beat, 2500, 0.03, 0.12);
  for (let i = 0; i < tricky.length; i++) tricky[i] += 0.01 * Math.sin(i * 0.37);
  const back = synthSalsa({ bpm, seconds: 12, offset: off + Math.ceil((27 - off) / beat) * beat - 27 }).audio;
  const { periods, locks } = run({ bpm, audio: concat(a, tricky, back) });
  assert.equal(locks, 1, `se re-enganchó ${locks - 1} veces`);
  const after = periods.filter((p) => p.now > 10).map((p) => p.bpm);
  const lo = Math.min(...after), hi = Math.max(...after);
  assert.ok(lo > dj(bpm) * 0.97 && hi < dj(bpm) * 1.03, `el BPM se movió entre ${lo.toFixed(1)} y ${hi.toFixed(1)}`);
});

test('una parte suave del tema no cuenta como silencio', () => {
  const bpm = 190;
  const a = synthSalsa({ bpm, seconds: 15 }).audio;
  const soft = synthSalsa({ bpm, seconds: 8, offset: 0.37 + Math.ceil((15 - 0.37) / (60 / bpm)) * (60 / bpm) - 15 }).audio.map((x) => x * 0.06);
  const b = synthSalsa({ bpm, seconds: 10, offset: 0.37 + Math.ceil((23 - 0.37) / (60 / bpm)) * (60 / bpm) - 23 }).audio;
  const { locks } = run({ bpm, audio: concat(a, soft, b) });
  assert.equal(locks, 1, `se re-enganchó ${locks - 1} veces`);
});

test('caso real: Virtual DJ dice 104.68 → la app tiene que dar 104.68 (no 209 ni 140)', () => {
  const steps = 2 * 104.68;
  const { periods, locks } = run({ bpm: steps, seconds: 45 });
  const last = periods.at(-1).bpm;
  assert.ok(Math.abs(last - 104.68) < 0.1, `BPM final ${last.toFixed(2)}`);
  const late = periods.filter((p) => p.now > 15).map((p) => p.bpm);
  assert.ok(Math.min(...late) > 102 && Math.max(...late) < 107, 'nunca debería pasar por 140 ni 209');
  assert.equal(locks, 1);
});
