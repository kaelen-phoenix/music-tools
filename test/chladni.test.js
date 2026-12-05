// Física de la placa de Chladni: patrones nodales, catálogo, frecuencias, notas y arena.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  modeField, MODES, MATERIALS, SIM_PLATE, plateBase, modeFrequency, realFrequency,
  modeForFrequency, vibrationAmplitude, noteToFrequency, blendField, stepGrains,
  createGrains, seededRandom,
} from '../public/chladni-core.js';

const line = (n, f) => Array.from({ length: n }, (_, i) => f(i / (n - 1)));
const mode = (m, n, sign = '+') => MODES.find((d) => d.m === m && d.n === n && d.sign === sign);

test('modos «−» se anulan en la diagonal', () => {
  const minus = MODES.filter((d) => d.sign === '-');
  assert.ok(minus.length > 0);
  for (const d of minus) {
    for (const t of line(50, (t) => t)) assert.ok(Math.abs(modeField(d, t, t)) < 1e-9, `${d.m},${d.n},-`);
  }
});

test('modos «+» con m+n impar se anulan en la antidiagonal', () => {
  const odd = MODES.filter((d) => d.sign === '+' && (d.m + d.n) % 2 === 1);
  assert.ok(odd.length > 0);
  for (const d of odd) {
    for (const t of line(50, (t) => t)) assert.ok(Math.abs(modeField(d, t, 1 - t)) < 1e-9, `${d.m},${d.n},+`);
  }
});

test('modos m=n tienen líneas nodales rectas', () => {
  for (let m = 1; m <= 5; m++) {
    const d = mode(m, m);
    for (let k = 0; k < m; k++) {
      const c = (2 * k + 1) / (2 * m);
      for (const t of line(50, (t) => t)) {
        assert.ok(Math.abs(modeField(d, c, t)) < 1e-9, `(${m},${m}) x=${c}`);
        assert.ok(Math.abs(modeField(d, t, c)) < 1e-9, `(${m},${m}) y=${c}`);
      }
    }
  }
});

test('rango acotado', () => {
  for (const d of MODES) {
    let max = 0;
    for (let i = 0; i <= 40; i++) {
      for (let j = 0; j <= 40; j++) {
        const u = modeField(d, i / 40, j / 40);
        assert.ok(u >= -1 && u <= 1);
        max = Math.max(max, Math.abs(u));
      }
    }
    assert.ok(max > 0.9, `${d.m},${d.n},${d.sign}: ${max}`);
  }
});

test('catálogo: tamaño, unicidad y orden por frecuencia', () => {
  assert.equal(MODES.length, 26);
  const keys = new Set(MODES.map((d) => `${d.m},${d.n},${d.sign}`));
  assert.equal(keys.size, 26);
  for (const d of MODES) {
    assert.ok(d.m >= 0 && d.m <= d.n && d.n <= 5 && d.n > 0);
    if (d.sign === '-') {
      assert.notEqual(d.m, d.n);
      assert.equal((d.m + d.n) % 2, 0);
    }
  }
  const f = MODES.map((d) => modeFrequency(d, 1));
  for (let i = 1; i < f.length; i++) assert.ok(f[i] > f[i - 1], `orden en ${i}`);
});

test('placa simulada', () => {
  const f1 = plateBase(SIM_PLATE);
  assert.ok(Math.abs(f1 / 42.16 - 1) < 0.01, `${f1}`);
  assert.equal(SIM_PLATE.L, 0.24);
  assert.equal(SIM_PLATE.h, 0.001);
  assert.equal(SIM_PLATE.material, 'aluminio');
  for (const k of ['acero', 'aluminio', 'laton', 'vidrio']) assert.ok(MATERIALS[k]);
});

test('escala con el espesor y el lado', () => {
  const f1 = plateBase(SIM_PLATE);
  const thick = plateBase({ ...SIM_PLATE, h: SIM_PLATE.h * 2 });
  const wide = plateBase({ ...SIM_PLATE, L: SIM_PLATE.L * 2 });
  assert.ok(Math.abs(thick / (2 * f1) - 1) < 1e-9);
  assert.ok(Math.abs(wide / (f1 / 4) - 1) < 1e-9);
});

test('proporción entre modos «+» en placas distintas', () => {
  const a = mode(1, 2);
  const b = mode(2, 3);
  const p1 = plateBase(SIM_PLATE);
  const p2 = plateBase({ L: 0.5, h: 0.003, material: 'acero' });
  const r1 = modeFrequency(b, p1) / modeFrequency(a, p1);
  const r2 = modeFrequency(b, p2) / modeFrequency(a, p2);
  assert.ok(Math.abs(r1 - 13 / 5) < 1e-9);
  assert.ok(Math.abs(r2 - 13 / 5) < 1e-9);
  assert.ok(Math.abs(modeFrequency(mode(1, 3, '-'), 1) - 10 * 1.03) < 1e-9);
});

test('calibración: se reproduce y es coherente con otros modos', () => {
  const calibration = { mode: mode(1, 2), freq: 500 };
  assert.ok(Math.abs(realFrequency(mode(1, 2), { calibration }) - 500) < 1e-9);
  assert.ok(Math.abs(realFrequency(mode(2, 3), { calibration }) - 1300) < 1e-9);
});

test('frecuencia real con datos de placa', () => {
  const plate = { L: 0.3, h: 0.002, material: 'acero' };
  const f = realFrequency(mode(2, 3), { plate });
  assert.ok(Math.abs(f - modeFrequency(mode(2, 3), plateBase(plate))) < 1e-9);
});

test('datos inválidos devuelven null', () => {
  for (const h of [0, -0.001, NaN]) {
    assert.equal(realFrequency(mode(1, 2), { plate: { ...SIM_PLATE, h } }), null);
  }
  assert.equal(realFrequency(mode(1, 2), { plate: { ...SIM_PLATE, L: Infinity } }), null);
  assert.equal(realFrequency(mode(1, 2), { plate: { ...SIM_PLATE, material: 'queso' } }), null);
  assert.equal(realFrequency(mode(1, 2), { calibration: { mode: mode(1, 2), freq: 0 } }), null);
  assert.equal(realFrequency(mode(1, 2), {}), null);
});

test('de frecuencia a modo: frecuencia exacta', () => {
  const f1 = plateBase(SIM_PLATE);
  for (const d of MODES) assert.equal(modeForFrequency(modeFrequency(d, f1), f1), d);
});

test('resonancia', () => {
  const fm = 300;
  assert.equal(vibrationAmplitude(fm, fm), 1);
  for (const s of [1, -1]) {
    const near = vibrationAmplitude(fm * (1 + 0.05 * s), fm);
    const far = vibrationAmplitude(fm * (1 + 0.2 * s), fm);
    assert.ok(near < 1);
    assert.ok(far < near);
  }
});

test('notas', () => {
  assert.equal(noteToFrequency('A4'), 440);
  assert.equal(noteToFrequency('A3'), 220);
  assert.ok(Math.abs(noteToFrequency('C4') - 261.63) < 0.01);
  assert.ok(Math.abs(noteToFrequency('C#3') - noteToFrequency('Db3')) < 1e-9);
  assert.ok(Math.abs(noteToFrequency('Bb2') - 116.54) < 0.01);
  assert.equal(noteToFrequency('X9'), null);
  assert.equal(noteToFrequency(''), null);
});

const meanAbs = (grains, d) => {
  let s = 0;
  for (let i = 0; i < grains.length; i += 2) s += Math.abs(modeField(d, grains[i], grains[i + 1]));
  return s / (grains.length / 2);
};
const inside = (grains) => grains.every((v) => v >= 0 && v <= 1);

test('la arena converge a las líneas nodales', () => {
  // un modo de cada tres, más el más agudo, para que el test sea rápido
  for (const d of MODES.filter((_, i) => i % 3 === 0 || i === MODES.length - 1)) {
    const rng = seededRandom(42);
    const grains = createGrains(2000, rng);
    const field = (x, y) => modeField(d, x, y);
    const start = meanAbs(grains, d);
    for (let i = 0; i < 300; i++) stepGrains(grains, field, { dt: 1 / 60, amp: 1, kick: 0 }, rng);
    const end = meanAbs(grains, d);
    assert.ok(end < 0.15 && end < start / 2, `${d.m},${d.n},${d.sign}: ${start} → ${end}`);
    assert.ok(inside(grains));

    const before = end;
    stepGrains(grains, field, { dt: 1 / 60, amp: 1, kick: 1 }, rng);
    assert.ok(meanAbs(grains, d) > before, `golpe ${d.m},${d.n},${d.sign}`);
    assert.ok(inside(grains));
  }
});

test('los granos quedan dentro de la placa', () => {
  const rng = seededRandom(7);
  const grains = createGrains(500, rng);
  const field = (x, y) => modeField(MODES[3], x, y);
  for (let i = 0; i < 200; i++) {
    stepGrains(grains, field, { dt: 0.1, amp: 3, kick: i % 10 === 0 ? 2 : 0 }, rng);
    assert.ok(inside(grains), `paso ${i}`);
  }
});

test('transición entre figuras', () => {
  const a = mode(1, 2);
  const b = mode(2, 4, '-');
  for (const [x, y] of [[0.1, 0.3], [0.7, 0.2], [0.45, 0.9]]) {
    const ua = modeField(a, x, y);
    const ub = modeField(b, x, y);
    assert.ok(Math.abs(blendField(a, b, 0, x, y) - ua) < 1e-12);
    assert.ok(Math.abs(blendField(a, b, 1, x, y) - ub) < 1e-12);
    assert.ok(Math.abs(blendField(a, b, 0.5, x, y) - (ua + ub) / 2) < 1e-12);
    assert.ok(Math.abs(blendField(a, b, 2, x, y) - ub) < 1e-12);
  }
});

test('el rng con semilla es reproducible y está en [0,1)', () => {
  const a = seededRandom(5);
  const b = seededRandom(5);
  for (let i = 0; i < 100; i++) {
    const v = a();
    assert.equal(v, b());
    assert.ok(v >= 0 && v < 1);
  }
});
