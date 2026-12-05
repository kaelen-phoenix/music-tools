// Test de punta a punta del análisis: sintetiza un patrón tipo salsa
// (campana, clave 3-2, bajo tumbao, conga) y lo pasa por el MISMO worklet
// y el MISMO BeatTracker que usa el navegador.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { BeatTracker, chooseCountFactor, FACTOR_CONFIRM } from '../public/beat-tracker.js';
import { inputLatency } from '../public/mic-support.js';
import { TEMPLATES, accumulate, findOne, confirmOne, accentOf, numberCount, CLAVE_MIN } from '../public/downbeat.js';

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

// clave: false sin clave; bellHz: frecuencia de la campana (900 Hz queda fuera
// de las bandas del 1; 3000 Hz cae en la banda campana/clave)
function synthSalsa({ bpm, seconds, offset = 0.37, seed = 1, clave = true, bellHz = 900 }) {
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
    for (let k = 0; k < 4; k++) hit(t0 + k * beat, bellHz, 0.06, k === 0 ? 0.25 : 0.18); // campana
    hit(t0 + 1.5 * beat, 70, beat * 1.4, 0.5); // bajo tumbao: "2&"
    hit(t0 + 3 * beat, 55, beat * 1.4, 0.6); // bajo tumbao: "4"
    hit(t0 + 3 * beat, 330, 0.12, 0.3); // conga tono abierto en el 4
    hit(t0 + 3.5 * beat, 330, 0.12, 0.25);
    if (!clave) continue;
    for (const c of b % 2 === 0 ? [0, 1.5, 3] : [1, 2]) hit(t0 + c * beat, 2500, 0.03, 0.2); // clave 3-2
  }
  for (let i = 0; i < out.length; i++) out[i] += 0.01 * noise();
  return { audio: out, beatTimes: (n) => offset + n * beat };
}

// conteo fluido: números consecutivos, tiempos crecientes y separados entre
// ½ y 1½ período (5 % de tolerancia), también justo después de una corrección
function checkFlow(prev, beat, period) {
  if (!prev) return;
  assert.equal(beat.idx, prev.idx + 1, `número salteado o repetido en ${beat.t.toFixed(2)} s`);
  const d = beat.t - prev.t;
  assert.ok(d > 0 && d >= 0.5 * period * 0.95 && d <= 1.5 * period * 1.05,
    `intervalo de ${(d * 1000).toFixed(0)} ms (período ${(period * 1000).toFixed(0)} ms) en ${beat.t.toFixed(2)} s`);
}

// switchAt: { at, delay, latency } — cambio de fuente en caliente (otra demora)
// counts: emite conteos (emitCounts) en vez de pulsos; checkFlow con C = P / countFactor,
// y con el 1 automático (downbeat.js) cada conteo lleva su número n (1..8)
function run({ bpm, seconds, minBpm, maxBpm, audio: given, perturb, delay = 0, latency, switchAt, counts, synth: synthOpts }) {
  const { proc, ctx, messages } = loadProcessor();
  const synth = given ? { audio: given } : synthSalsa({ bpm, seconds, ...synthOpts });
  const { audio, beatTimes } = synth;
  const range = minBpm ? { minBpm, maxBpm } : {};
  const tracker = new BeatTracker({ frameDur: 512 / SR, latency, ...range });
  const beats = [];
  const periods = [];
  const pauses = [];
  let locks = 0;
  let clock = null, prev = null;
  let one = { offset: 0, pending: null, n: 0 }, found = null;
  const block = 128;
  let nextAnalysis = 0.25;
  for (let i = 0; i + block <= audio.length; i += block) {
    ctx.currentTime = i / SR;
    if (switchAt && !switchAt.done && i / SR >= switchAt.at) {
      switchAt.done = true;
      switchAt.clockBefore = tracker.clock;
      delay = switchAt.delay;
      tracker.changeSource({ latency: switchAt.latency });
    }
    proc.process([[audio.subarray(i, i + block)]]);
    while (messages.length) {
      const m = messages.shift();
      // delay: el micrófono entrega el audio tarde (los frames llegan corridos)
      if (m.type !== 'init') tracker.push({ ...m, t: m.t + delay });
    }
    const now = (i + block) / SR;
    if (now >= nextAnalysis) {
      nextAnalysis += 0.25;
      if (perturb && tracker.clock && now >= perturb.at && !perturb.done) {
        perturb.done = true;
        tracker.clock.next += perturb.dt(tracker.clock.period);
      }
      const r = tracker.step(now);
      if (r.event === 'lock') { beats.length = 0; locks++; one = { offset: 0, pending: null, n: 0 }; }
      if (counts && tracker.clock) {
        found = findOne(accumulate(tracker, beats.slice(-64), tracker.clock.period / tracker.countFactor));
        one = confirmOne(one, found);
      }
      assert.equal(r.paused, tracker.paused);
      pauses.push({ now, paused: tracker.paused });
      if (tracker.clock) periods.push({ now, bpm: 60 / tracker.clock.period, countBpm: tracker.countBpm(), factor: tracker.countFactor });
    }
    if (tracker.clock !== clock) { clock = tracker.clock; prev = null; }
    for (const b of counts ? tracker.emitCounts(now) : tracker.emit(now)) {
      checkFlow(prev, b, counts ? clock.period / tracker.countFactor : clock.period);
      beats.push({ ...b, period: clock.period, n: ((((b.idx - one.offset) % 8) + 8) % 8) + 1 });
      prev = b;
    }
  }
  return { tracker, beats, found, beatTimes, beat: 60 / bpm, periods, pauses, locks };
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

function breakSong() {
  const a = synthSalsa({ bpm: 190, seconds: 18 }).audio;
  const brk = new Float32Array(SR * 6);
  for (let i = 0; i < brk.length; i++) {
    const t = i / SR;
    brk[i] = 0.04 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t) + Math.sin(2 * Math.PI * 330 * t));
  }
  // la vuelta sigue en el mismo compás que antes del break
  const beat = 60 / 190;
  const back = synthSalsa({ bpm: 190, seconds: 16, offset: (0.37 + Math.ceil((24 - 0.37) / beat) * beat) - 24 }).audio;
  return { beat, ...run({ bpm: 190, audio: concat(a, brk, back) }) };
}

test('un break sin percusión no pierde el conteo', () => {
  const { beat, periods, locks, beats } = breakSong();
  assert.equal(locks, 1, `se re-enganchó ${locks - 1} veces`);
  assert.ok(Math.abs(periods.at(-1).bpm - 95) < 1, `BPM final ${periods.at(-1).bpm.toFixed(1)}`);
  const err = phaseErr(beats, 0.37, beat, 30);
  assert.ok(err < 0.035, `error de fase tras el break ${(err * 1000).toFixed(0)} ms`);
});

test('break: pausa de escucha, cuenta parejo y se realinea al volver', () => {
  const { beat, pauses, locks, beats } = breakSong();
  assert.equal(locks, 1, `se re-enganchó ${locks - 1} veces`);
  const inBreak = pauses.filter((p) => p.now >= 19.5 && p.now <= 24);
  const paused = inBreak.filter((p) => p.paused).length;
  assert.ok(paused > inBreak.length / 2, `en pausa sólo ${paused} de ${inBreak.length} actualizaciones`);
  // durante la pausa el reloj no se corrige: intervalos iguales al período
  const span = beats.filter((b) => b.t >= 19.5 && b.t <= 24);
  assert.ok(span.length > 5);
  for (let i = 1; i < span.length; i++) {
    const d = span[i].t - span[i - 1].t;
    assert.ok(Math.abs(d - span[i].period) < 1e-6, `intervalo de ${(d * 1000).toFixed(3)} ms en ${span[i].t.toFixed(2)} s`);
  }
  // vuelve la salsa a los 24 s: sale de la pausa antes de los 26 s
  const resumed = pauses.find((p) => p.now > 24 && !p.paused);
  assert.ok(resumed && resumed.now < 26, `salió de la pausa en ${resumed?.now.toFixed(2)} s`);
  const late = beats.filter((b) => b.t > 27);
  assert.ok(late.length > 5);
  const maxErr = Math.max(...late.map((b) => { const n = Math.round((b.t - 0.37) / beat); return Math.abs(b.t - (0.37 + n * beat)); }));
  assert.ok(maxErr < 0.035, `error de fase después de 27 s ${(maxErr * 1000).toFixed(0)} ms`);
});

test('pausa de escucha: updateClock no corrige fase ni tempo', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  const P = 0.6;
  tracker.clock = { period: P, next: 10, index: 5, age: 30, last: 9.4 };
  tracker.paused = true;
  tracker.updateClock({ conf: 0.5, period: 0.62, lastBeat: 9.32, instPeriod: P, instConf: 0.5, autoPeriod: P }, 9.6);
  assert.equal(tracker.clock.next, 10);
  assert.equal(tracker.clock.period, P);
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

// ---------- corrección de fase en vivo ----------

// error contra la grilla del reloj (un tiempo de cada dos pasos) con la fase
// en la que estaba enganchado antes de la perturbación
function gridErr(beats, beatTimes, step, before) {
  const P = 2 * step;
  const ref = beats.filter((b) => b.t < before).slice(-6);
  const odd = ref.filter((b) => ((Math.round((b.t - beatTimes(0)) / step) % 2) + 2) % 2 === 1).length > ref.length / 2;
  const t0 = beatTimes(0) + (odd ? step : 0);
  return (t) => { const n = Math.round((t - t0) / P); return t - (t0 + n * P); };
}

for (const [name, dt] of [['+0.08 s', () => 0.08], ['-0.08 s', () => -0.08]]) {
  test(`corrimiento chico (${name}) corregido en el próximo tiempo`, () => {
    const { tracker, beats, beatTimes, beat, locks } = run({ bpm: 190, seconds: 26, perturb: { at: 20, dt } });
    assert.equal(locks, 1);
    const err = gridErr(beats, beatTimes, beat, 20);
    const P = tracker.clock.period;
    const late = beats.filter((b) => b.t > 20 + 0.25 + P + 0.05);
    assert.ok(late.length > 5);
    const maxErr = Math.max(...late.map((b) => Math.abs(err(b.t))));
    assert.ok(maxErr < 0.035, `error de fase máx ${(maxErr * 1000).toFixed(0)} ms`);
  });
}

test('medio tiempo corrido: se confirma un tiempo y se corrige', () => {
  const { tracker, beats, beatTimes, beat, locks } = run({ bpm: 190, seconds: 26, perturb: { at: 20, dt: (P) => P / 2 } });
  assert.equal(locks, 1);
  const err = gridErr(beats, beatTimes, beat, 20);
  const P = tracker.clock.period;
  const confirming = beats.filter((b) => b.t > 20 && b.t <= 20 + P);
  assert.ok(confirming.some((b) => Math.abs(err(b.t)) > 0.2 * P), 'no debería corregir antes de confirmar');
  const late = beats.filter((b) => b.t > 20 + 0.25 + 2 * P + 0.05);
  const maxErr = Math.max(...late.map((b) => Math.abs(err(b.t))));
  assert.ok(maxErr < 0.035, `error de fase máx ${(maxErr * 1000).toFixed(0)} ms`);
});

test('un desfase grande aislado no mueve el reloj', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  const P = 0.6;
  tracker.clock = { period: P, next: 10, index: 5, age: 30, last: 9.4 };
  const est = (lastBeat) => ({ conf: 0.5, period: P, lastBeat, instPeriod: P, instConf: 0.5, autoPeriod: P });
  // desfase de clock.next respecto de la grilla original (10 + n·P)
  const shift = () => { const d = (tracker.clock.next - 10) / P; return (d - Math.round(d)) * P; };
  const at = (now, lastBeat) => { tracker.emit(now); tracker.updateClock(est(lastBeat), now); };
  at(9.5, 9.4);
  at(9.75, 9.65); // aislado: un cuarto de tiempo corrido
  at(10.0, 9.4);
  at(10.25, 9.4);
  assert.ok(Math.abs(shift()) < 1e-9, `se movió ${shift()}`);

  // sostenido durante un período: ahora sí se corrige, en el próximo tiempo
  at(10.5, 9.65);
  at(10.75, 9.65);
  at(11.0, 9.65);
  assert.ok(Math.abs(shift()) < 1e-9, 'todavía no se confirmó');
  at(11.25, 9.65);
  assert.ok(Math.abs(shift() - 0.25) < 1e-9, `desfase ${shift()}`);
  assert.ok(Math.abs(tracker.clock.next - 12.05) < 1e-9, `next = ${tracker.clock.next}`);
});

test('corrección chica: entera, sin volver atrás del último tiempo + ½ período', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  const P = 0.6;
  const est = (lastBeat) => ({ conf: 0.5, period: P, lastBeat, instPeriod: P, instConf: 0.5, autoPeriod: P });
  tracker.clock = { period: P, next: 10, index: 5, age: 30, last: 9.4 };
  tracker.updateClock(est(9.4 + 0.005), 9.6); // zona muerta
  assert.equal(tracker.clock.next, 10);
  tracker.updateClock(est(9.4 - 0.08), 9.6);
  assert.ok(Math.abs(tracker.clock.next - 9.92) < 1e-9);
  tracker.clock = { period: P, next: 10, index: 5, age: 30, last: 9.4 };
  tracker.updateClock(est(9.4 - 0.1), 9.95); // ya pasó 9.9: no lo pone en el pasado
  assert.ok(tracker.clock.next >= 9.95);
});

// ---------- compensación de la demora ----------

// error con signo (tiempo emitido − golpe real más cercano) de los tiempos
// emitidos después de 12 s
const signedErrs = (beats, beatTimes, beat) => beats.filter((b) => b.t > 12).map((b) => {
  const n = Math.round((b.t - beatTimes(0)) / beat);
  return b.t - beatTimes(n);
});
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

for (const bpm of [165, 190, 215]) {
  test(`sin sesgo de la ventana de análisis a ${bpm} pasos/min`, () => {
    const { beats, beatTimes, beat } = run({ bpm, seconds: 25 });
    const errs = signedErrs(beats, beatTimes, beat);
    assert.ok(errs.length > 10);
    const bias = mean(errs), maxErr = Math.max(...errs.map(Math.abs));
    assert.ok(Math.abs(bias) < 0.01, `sesgo medio ${(bias * 1000).toFixed(1)} ms`);
    assert.ok(maxErr < 0.035, `error máx ${(maxErr * 1000).toFixed(0)} ms`);
  });
}

test('latencia del micrófono compensada (frames 50 ms tarde)', () => {
  const { beats, beatTimes, beat } = run({ bpm: 190, seconds: 25, delay: 0.05, latency: 0.05 });
  const bias = mean(signedErrs(beats, beatTimes, beat));
  assert.ok(Math.abs(bias) < 0.01, `sesgo medio ${(bias * 1000).toFixed(1)} ms`);
});

// ---------- cambio de fuente ----------

test('changeSource conserva el reloj y el tempo y vacía el historial', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR, latency: 0.05 });
  for (let i = 0; i < 50; i++) tracker.push({ t: i * 0.01, flux: 1, low: 1, rms: 0.1 });
  tracker.clock = { period: 0.6, next: 10, index: 12, age: 30, last: 9.4 };
  tracker.tempogram = new Float32Array([0.1, 0.5, 0.2]);
  tracker.tgCount = 60;
  tracker.trackLag = 26.5;
  tracker.beatObs = [{ n: 1, t: 1 }];
  tracker.songLevel = 0.2;
  tracker.pulseRef = 3;
  tracker.silentFor = 0.5;
  tracker.lowConf = 4;
  tracker.phaseCand = { err: 0.2, since: 9 };
  const clock = tracker.clock, tempogram = tracker.tempogram;
  tracker.changeSource({ latency: 0.01 });
  assert.equal(tracker.clock, clock);
  assert.deepEqual(tracker.clock, { period: 0.6, next: 10, index: 12, age: 30, last: 9.4 });
  assert.equal(tracker.tempogram, tempogram);
  assert.deepEqual([...tracker.tempogram], [...new Float32Array([0.1, 0.5, 0.2])]);
  assert.equal(tracker.tgCount, 60);
  assert.equal(tracker.trackLag, 26.5);
  assert.deepEqual(tracker.beatObs, [{ n: 1, t: 1 }]);
  for (const k of ['t', 'flux', 'low', 'rms']) assert.equal(tracker[k].length, 0, k);
  assert.equal(tracker.latency, 0.01);
  assert.equal(tracker.paused, true);
  assert.equal(tracker.phaseCand, null);
  assert.equal(tracker.songLevel, 0);
  assert.equal(tracker.pulseRef, null);
  assert.equal(tracker.silentFor, 0);
  assert.equal(tracker.lowConf, 0);
  tracker.push({ t: 20, flux: 1, low: 1, rms: 0.1 });
  assert.equal(tracker.t[0], 20 - 0.01);
});

test('cambio de micrófono a audio del dispositivo: el conteo sigue y se realinea', () => {
  const sw = { at: 14, delay: 128 / SR, latency: 128 / SR };
  const { tracker, beats, beatTimes, beat, locks } = run({ bpm: 190, seconds: 30, delay: 0.05, latency: 0.05, switchAt: sw });
  assert.ok(sw.done);
  assert.equal(locks, 1, `se re-enganchó ${locks - 1} veces`);
  assert.ok(sw.clockBefore, 'debería estar contando antes del cambio');
  assert.equal(tracker.clock, sw.clockBefore, 'el reloj debería ser el mismo');
  const est = 60 / tracker.clock.period;
  assert.ok(Math.abs(est - 95) / 95 < 0.02, `BPM estimado ${est.toFixed(1)} vs 95`);
  const errs = beats.filter((b) => b.t > 24).map((b) => {
    const n = Math.round((b.t - beatTimes(0)) / beat);
    return b.t - beatTimes(n);
  });
  assert.ok(errs.length > 5);
  const bias = mean(errs);
  assert.ok(Math.abs(bias) < 0.015, `sesgo medio ${(bias * 1000).toFixed(1)} ms`);
});

// ---------- conteos (corcheas) derivados del pulso ----------

test('salsa a 180 BPM de negra: cuenta 180 (no 90 ni 360), dos conteos por pulso', () => {
  const { tracker, beats, periods } = run({ bpm: 180, seconds: 25, counts: true });
  assert.ok(tracker.clock, 'debería enganchar el pulso');
  // la estimación interna sigue en el pulso de blanca
  const pulse = 60 / tracker.clock.period;
  assert.ok(Math.abs(pulse - 90) / 90 < 0.02, `BPM de pulso ${pulse.toFixed(1)} vs 90`);
  const late = periods.filter((p) => p.now > 15);
  assert.ok(late.length > 10);
  for (const p of late) assert.ok(Math.abs(p.countBpm - 180) / 180 < 0.02, `BPM de conteo ${p.countBpm.toFixed(1)} a los ${p.now} s`);
  // entre dos pulsos exactamente un intermedio; idx consecutivos
  const pulses = beats.map((b, i) => (b.pulse ? i : -1)).filter((i) => i >= 0);
  assert.ok(pulses.length > 20);
  for (let k = 1; k < pulses.length; k++) assert.equal(pulses[k] - pulses[k - 1], 2, `en ${beats[pulses[k]].t.toFixed(2)} s`);
  for (let i = 1; i < beats.length; i++) assert.equal(beats[i].idx, beats[i - 1].idx + 1);
  // los conteos caen sobre las negras reales
  const beat = 60 / 180;
  const maxErr = Math.max(...beats.filter((b) => b.t > 15).map((b) => {
    const n = Math.round((b.t - 0.37) / beat);
    return Math.abs(b.t - (0.37 + n * beat));
  }));
  assert.ok(maxErr < 0.035, `error de fase máx ${(maxErr * 1000).toFixed(0)} ms`);
});

test('conteos: medio pulso corrido a los 20 s sin saltear ni apurar conteos', () => {
  const { beats, locks } = run({ bpm: 180, seconds: 28, counts: true, perturb: { at: 20, dt: (P) => P / 2 } });
  assert.equal(locks, 1);
  // después de corregir, los conteos vuelven a caer sobre las negras
  const beat = 60 / 180;
  const late = beats.filter((b) => b.t > 24);
  assert.ok(late.length > 10);
  const maxErr = Math.max(...late.map((b) => Math.abs(b.t - (0.37 + Math.round((b.t - 0.37) / beat) * beat))));
  assert.ok(maxErr < 0.035, `error de fase máx ${(maxErr * 1000).toFixed(0)} ms`);
});

test('conteos: cambio de fuente sin saltear ni apurar conteos', () => {
  const sw = { at: 14, delay: 128 / SR, latency: 128 / SR };
  const { locks, beats } = run({ bpm: 180, seconds: 24, delay: 0.05, latency: 0.05, switchAt: sw, counts: true });
  assert.ok(sw.done);
  assert.equal(locks, 1);
  assert.ok(beats.filter((b) => b.t > 14).length > 20);
});

test('conteo intermedio ya emitido: clock.next no se adelanta a menos de ½ conteo', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  const P = 0.6, C = P / tracker.countFactor;
  tracker.clock = { period: P, next: 10, index: 5, age: 30, last: 9.4, lastCount: 9.4, countIndex: 10, sub: 0 };
  const counts = tracker.emitCounts(9.75);
  assert.deepEqual(counts, [{ t: 9.7, idx: 10, pulse: false }]);
  // pide adelantar clock.next hasta last + ½P (ya confirmado)
  tracker.phaseCand = { err: -0.3, since: 9 };
  tracker.updateClock({ conf: 0.5, period: P, lastBeat: 9.1, instPeriod: P, instConf: 0.5, autoPeriod: P }, 9.75);
  assert.ok(tracker.clock.next >= 9.7 + 0.5 * C - 1e-9, `next = ${tracker.clock.next}`);
  assert.ok(tracker.clock.next <= 9.7 + 1.5 * C + 1e-9, `next = ${tracker.clock.next}`);
  const [pulse] = tracker.emitCounts(11);
  assert.equal(pulse.idx, 11);
  assert.equal(pulse.pulse, true);
});

test('conteo intermedio sin emitir: no queda en el pasado', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  const P = 0.6;
  tracker.clock = { period: P, next: 10, index: 5, age: 30, last: 9.4, lastCount: 9.4, countIndex: 10, sub: 0 };
  tracker.shiftPhase(-0.25, 9.65); // pediría next = 9.75 → intermedio en 9.575
  const [mid] = tracker.emitCounts(20);
  assert.equal(mid.pulse, false);
  assert.ok(mid.t >= 9.65 - 1e-9, `intermedio en ${mid.t}`);
});

test('countBpm: countFactor · BPM del pulso', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  assert.equal(tracker.countBpm(), null);
  tracker.clock = { period: 0.6, next: 10, index: 0, age: 0, last: null, lastCount: null, countIndex: 0, sub: 0 };
  assert.ok(Math.abs(tracker.countBpm() - 200) < 1e-9);
});

// ---------- árbitro de octava ----------

const arbitrate = (scores, current, midOnsets, times = FACTOR_CONFIRM) => {
  let r = { factor: current, cand: null };
  const seen = [];
  for (let i = 0; i < times; i++) { r = chooseCountFactor(scores, r.factor, midOnsets, r.cand); seen.push(r.factor); }
  return seen;
};

test('árbitro: sin margen claro (10 %) no cambia', () => {
  assert.deepEqual(arbitrate({ 1: 1.0, 2: 1.1, 4: 0.9 }, 1, true, 3 * FACTOR_CONFIRM), Array(3 * FACTOR_CONFIRM).fill(1));
});

test('árbitro: cambio claro, sólo después de confirmarlo', () => {
  const seen = arbitrate({ 1: 1.0, 2: 1.3, 4: 0.9 }, 1, true);
  assert.deepEqual(seen.slice(0, -1), Array(FACTOR_CONFIRM - 1).fill(1));
  assert.equal(seen.at(-1), 2);
  // una actualización distinta en el medio reinicia la confirmación
  let r = chooseCountFactor({ 1: 1.0, 2: 1.3, 4: 0.9 }, 1, true);
  r = chooseCountFactor({ 1: 1.0, 2: 1.05, 4: 0.9 }, r.factor, true, r.cand);
  assert.equal(r.cand, null);
});

test('árbitro: sin onsets a mitad de pulso no adopta ni mantiene factor ≥ 2', () => {
  assert.deepEqual(arbitrate({ 1: 1.0, 2: 1.5, 4: 1.4 }, 1, false, 2 * FACTOR_CONFIRM), Array(2 * FACTOR_CONFIRM).fill(1));
  assert.equal(arbitrate({ 1: 1.0, 2: 1.5, 4: 1.4 }, 2, false).at(-1), 1);
  assert.equal(arbitrate({ 1: 1.0, 2: 1.5, 4: 1.4 }, 2, true).at(-1), 2);
});

test('árbitro: salsa de 180 BPM de negra queda en 2 conteos por pulso, nunca 4', () => {
  const { tracker, periods } = run({ bpm: 180, seconds: 25, counts: true });
  assert.equal(tracker.countFactor, 2);
  assert.ok(periods.every((p) => p.factor !== 4), 'pasó por countFactor 4');
  assert.ok(tracker.factorScores?.midOnsets, 'debería validar los golpes a mitad de pulso');
});

test('árbitro: sólo golpes en el pulso → 1 conteo por pulso, sin romper la secuencia', () => {
  const seconds = 25, beat = 60 / 90;
  const audio = new Float32Array(seconds * SR);
  for (let t = 0.3; t < seconds; t += beat) {
    const i0 = Math.round(t * SR), n = Math.round(0.08 * SR);
    for (let i = 0; i < n && i0 + i < audio.length; i++) audio[i0 + i] += 0.4 * Math.exp((-6 * i) / n) * Math.sin((2 * Math.PI * 900 * i) / SR);
  }
  for (let i = 0; i < audio.length; i++) audio[i] += 0.002 * Math.sin(i * 0.37);
  // run() ya verifica en cada conteo idx consecutivos e intervalos de ½–1½ conteo
  const { tracker, beats, periods } = run({ bpm: 90, audio, counts: true });
  assert.ok(Math.abs(60 / tracker.clock.period - 90) < 2, `pulso ${(60 / tracker.clock.period).toFixed(1)}`);
  assert.equal(tracker.countFactor, 1);
  assert.ok(periods.some((p) => p.factor === 2) && periods.at(-1).factor === 1);
  const late = beats.filter((b) => b.t > 20);
  assert.ok(late.length > 4 && late.every((b) => b.pulse), 'con factor 1 todos los conteos son pulsos');
});

test('resetSong vuelve a 2 conteos por pulso', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  tracker.countFactor = 1;
  tracker.nextFactor = 4;
  tracker.factorCand = { factor: 4, n: 2 };
  tracker.resetSong();
  assert.equal(tracker.countFactor, 2);
  assert.equal(tracker.nextFactor, null);
  assert.equal(tracker.factorCand, null);
});

test('el cambio de countFactor se aplica en el próximo pulso', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  tracker.clock = { period: 0.6, next: 10, index: 5, age: 30, last: 9.4, lastCount: 9.4, countIndex: 10, sub: 0 };
  tracker.nextFactor = 4;
  const out = tracker.emitCounts(10.65);
  // el intermedio pendiente sigue con factor 2; desde el pulso, cuartos de pulso
  assert.deepEqual(out.map((b) => [+b.t.toFixed(3), b.idx, b.pulse]), [[9.7, 10, false], [10, 11, true], [10.15, 12, false], [10.3, 13, false], [10.45, 14, false], [10.6, 15, true]]);
  assert.equal(tracker.countFactor, 4);
});

// ---------- energía de onsets por banda ----------

test('worklet: un golpe de 330 Hz es conga, no campana', () => {
  const { proc, ctx, messages } = loadProcessor();
  const audio = new Float32Array(SR);
  const i0 = Math.round(0.5 * SR), n = Math.round(0.12 * SR);
  for (let i = 0; i < n; i++) audio[i0 + i] = 0.3 * Math.exp((-6 * i) / n) * Math.sin((2 * Math.PI * 330 * i) / SR);
  for (let i = 0; i + 128 <= audio.length; i += 128) {
    ctx.currentTime = i / SR;
    proc.process([[audio.subarray(i, i + 128)]]);
  }
  const frames = messages.filter((m) => m.type !== 'init');
  for (const f of frames) for (const k of ['bass', 'conga', 'bell']) assert.equal(typeof f[k], 'number', k);
  const hit = frames.reduce((a, b) => (b.conga > a.conga ? b : a));
  assert.ok(hit.conga > 0);
  assert.ok(Math.abs(hit.t - 0.5) < 0.05, `golpe en ${hit.t}`);
  assert.ok(hit.bell < 0.05 * hit.conga, `bell ${hit.bell} vs conga ${hit.conga}`);
  assert.ok(hit.bass < hit.conga, `bass ${hit.bass} vs conga ${hit.conga}`);
});

test('bandas: se guardan, se recortan con el historial y changeSource las vacía', () => {
  const tracker = new BeatTracker({ frameDur: 512 / SR });
  for (let i = 0; i < 3000; i++) tracker.push({ t: i * 0.01, flux: 1, low: 1, rms: 0.1, bass: 1, conga: 2, bell: 3 });
  assert.ok(tracker.t.length < 3000, 'debería recortar');
  for (const k of ['bass', 'conga', 'bell']) assert.equal(tracker[k].length, tracker.t.length, k);
  assert.equal(tracker.conga.at(-1), 2);
  tracker.changeSource({ latency: 0 });
  for (const k of ['bass', 'conga', 'bell']) assert.equal(tracker[k].length, 0, k);
});

test('latencia de entrada: settings del micrófono + un bloque del worklet', () => {
  const block = 128 / 48000;
  assert.ok(Math.abs(inputLatency({ latency: 0.02 }, 48000) - (0.02 + block)) < 1e-12);
  assert.equal(inputLatency({}, 48000), block);
  assert.equal(inputLatency({ latency: NaN }, 48000), block);
  assert.equal(inputLatency({ latency: 0.9 }, 48000), block);
  assert.equal(inputLatency({ latency: -0.1 }, 48000), block);
  assert.equal(inputLatency(undefined, 48000), block);
});

test('la interfaz avisa la pausa de escucha y la vuelta del pulso', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /pausa de escucha/);
  assert.match(app, /\bpaused\b[^]*setStatus\('En pausa de escucha/);
  assert.match(app, /Volvió el pulso/);
});

// ---------- dónde cae el 1 (plantillas por banda) ----------

// acumulados exactos: plantillas rotadas r conteos (el 1 en idx ≡ r)
const rotated = (r, { clave = true } = {}) => {
  const rot = (tpl) => { const a = new Float64Array(16); for (let q = 0; q < 16; q++) a[(q + 2 * r) % 16] = tpl[q]; return a; };
  const bell = rot(TEMPLATES.bell);
  if (clave) rot(TEMPLATES.clave).forEach((v, p) => { bell[p] += v; });
  return { bass: rot(TEMPLATES.bass), conga: rot(TEMPLATES.conga), bell };
};

test('findOne: con la plantilla rotada r conteos devuelve r', () => {
  for (let r = 0; r < 8; r++) {
    const f = findOne(rotated(r));
    assert.equal(f.one, r, `rotación ${r}`);
    assert.ok(f.conf > 0.5, `conf ${f.conf}`);
    assert.ok(f.claveConf >= CLAVE_MIN, `claveConf ${f.claveConf}`);
  }
  // sin clave: correcto módulo 4, sin decidir entre 1 y 5
  for (let r = 0; r < 8; r++) {
    const f = findOne(rotated(r, { clave: false }));
    assert.equal(f.one, r % 4);
    assert.ok(f.claveConf < CLAVE_MIN);
  }
  assert.equal(findOne(null), null);
});

test('accumulate: posiciones del ciclo por idx de conteo y su mitad', () => {
  const C = 0.3, hist = { t: [], bass: [], conga: [], bell: [] };
  for (let i = 0; i < 2000; i++) {
    const t = i * 0.01;
    hist.t.push(t);
    // un golpe de conga en cada conteo con idx ≡ 3 (mod 8): t = (8k + 3)·C
    const k = Math.round((t / C - 3) / 8);
    const hit = Math.abs(t - (8 * k + 3) * C) < 0.005;
    hist.conga.push(hit ? 1 : 0); hist.bass.push(0); hist.bell.push(0);
  }
  const counts = Array.from({ length: 64 }, (_, idx) => ({ t: idx * C, idx }));
  const acc = accumulate(hist, counts, C);
  assert.ok(acc);
  assert.equal(acc.conga[6], 1);
  assert.equal(acc.conga.reduce((a, b) => a + b, 0), 1);
  assert.equal(accumulate(hist, counts.slice(0, 4), C), null, 'pocas muestras');
});

test('confirmOne: cambia después de 3 resultados iguales y elige el más cercano sin clave', () => {
  let st = { offset: 0, pending: null, n: 0 };
  const f = { one: 3, conf: 0.8, claveConf: 0 };
  st = confirmOne(st, f);
  st = confirmOne(st, f);
  assert.equal(st.offset, 0);
  st = confirmOne(st, f);
  assert.equal(st.offset, 7, 'sin clave: entre 3 y 7, el más cercano a 0');
  // con la clave clara decide entre el 1 y el 5
  const g = { one: 3, conf: 0.8, claveConf: 0.9 };
  for (let i = 0; i < 3; i++) st = confirmOne(st, g);
  assert.equal(st.offset, 3);
  // poca confianza: no cambia nada
  assert.deepEqual(confirmOne(st, { one: 1, conf: 0.05, claveConf: 0.9 }), st);
});

test('salsa a 180 con conga y clave 3-2: el 1 automático cae en el 1', () => {
  const { beats, found } = run({ bpm: 180, seconds: 25, counts: true });
  assert.ok(found && found.claveConf >= CLAVE_MIN, `claveConf ${found?.claveConf}`);
  const beat = 60 / 180;
  const ones = beats.filter((b) => b.t > 15 && b.n === 1);
  assert.ok(ones.length >= 3, `${ones.length} unos`);
  for (const b of ones) {
    const k = Math.round((b.t - 0.37) / (8 * beat));
    assert.ok(Math.abs(b.t - (0.37 + 8 * k * beat)) < 0.035, `1 en ${b.t.toFixed(3)} s`);
  }
});

test('salsa sin clave (campana en banda alta): el 1 cae en el 1 o el 5', () => {
  const { beats, found } = run({ bpm: 180, seconds: 25, counts: true, synth: { clave: false, bellHz: 3000 } });
  assert.ok(found && found.claveConf < CLAVE_MIN, `claveConf ${found?.claveConf}`);
  const beat = 60 / 180;
  const ones = beats.filter((b) => b.t > 15 && b.n === 1);
  assert.ok(ones.length >= 3);
  for (const b of ones) {
    const k = Math.round((b.t - 0.37) / (4 * beat));
    assert.ok(Math.abs(b.t - (0.37 + 4 * k * beat)) < 0.035, `1 en ${b.t.toFixed(3)} s`);
  }
});

test('conteo mostrado 1..8 en orden después de los 15 s', () => {
  const { beats } = run({ bpm: 180, seconds: 25, counts: true });
  const late = beats.filter((b) => b.t > 15);
  assert.ok(late.length > 20);
  for (let i = 1; i < late.length; i++) assert.equal(late[i].n, (late[i - 1].n % 8) + 1, `en ${late[i].t.toFixed(2)} s`);
});

test('accentOf: On1 resalta 1 y 5, On2 resalta 2 y 6', () => {
  const on = (mode) => [1, 2, 3, 4, 5, 6, 7, 8].filter((n) => accentOf(n, mode));
  assert.deepEqual(on('on1'), [1, 5]);
  assert.deepEqual(on('on2'), [2, 6]);
});

test('numberCount: el 1 confirmado se aplica cuando toca un 1, sin volver atrás', () => {
  let st = { offset: 0, next: null };
  const shown = [];
  for (let idx = 0; idx < 20; idx++) {
    if (idx === 3) st = { ...st, next: 6 }; // se confirma el 1 en idx ≡ 6
    const r = numberCount(st, idx);
    st = r.state;
    shown.push(r.n);
  }
  assert.deepEqual(shown, [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 5, 6]);
  assert.equal(st.offset, 6);
  assert.equal(st.next, null);
});
