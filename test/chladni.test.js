// Física de la placa de Chladni: patrones nodales, catálogo, frecuencias, notas y arena.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  modeField, MODES, NMAX, MATERIALS, SIM_PLATE, plateBase, modeFrequency, realFrequency,
  modeForFrequency, vibrationAmplitude, noteToFrequency, blendField, stepGrains,
  createGrains, seededRandom, besselJ, ROUND_MODES, SIM_ROUND_PLATE, catalogFor,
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
  assert.equal(NMAX, 12);
  for (let m = 1; m <= NMAX; m++) {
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

test('rectas de (12,12,+)', () => {
  const d = mode(12, 12);
  for (let k = 0; k <= 11; k++) {
    for (const t of line(200, (t) => t)) assert.ok(Math.abs(modeField(d, (2 * k + 1) / 24, t)) < 1e-9, `x=${2 * k + 1}/24`);
  }
});

test('rango acotado', () => {
  for (const d of MODES) {
    let max = 0;
    // con n = 12 los máximos quedan cada 1/12: una grilla de 96 pasos cae sobre ellos
    for (let i = 0; i <= 96; i++) {
      for (let j = 0; j <= 96; j++) {
        const u = modeField(d, i / 96, j / 96);
        assert.ok(u >= -1 && u <= 1);
        max = Math.max(max, Math.abs(u));
      }
    }
    assert.ok(max > 0.9, `${d.m},${d.n},${d.sign}: ${max}`);
  }
});

test('catálogo: tamaño, unicidad y orden por frecuencia', () => {
  let plus = 0;
  let minus = 0;
  for (let n = 1; n <= 12; n++) {
    for (let m = 0; m <= n; m++) {
      plus++;
      if (m !== n && (m + n) % 2 === 0) minus++;
    }
  }
  assert.equal(MODES.filter((d) => d.sign === '+').length, plus);
  assert.equal(MODES.filter((d) => d.sign === '-').length, minus);
  assert.equal(MODES.length, 126);
  const keys = new Set(MODES.map((d) => `${d.m},${d.n},${d.sign}`));
  assert.equal(keys.size, MODES.length);
  for (const d of MODES) {
    assert.equal(d.shape, 'square');
    assert.ok(d.m >= 0 && d.m <= d.n && d.n <= 12 && d.n > 0);
    if (d.sign === '-') {
      assert.notEqual(d.m, d.n);
      assert.equal((d.m + d.n) % 2, 0);
    }
  }
  const f = MODES.map((d) => modeFrequency(d, 1));
  for (let i = 1; i < f.length; i++) assert.ok(f[i] > f[i - 1], `orden en ${i}`);
  // grupos con igual m²+n²: cada uno con su frecuencia, el de índice menor más chico abajo
  for (const [a, b] of [[[0, 5], [3, 4]], [[1, 7], [5, 5]], [[0, 10], [6, 8]], [[1, 12], [8, 9]]]) {
    assert.ok(modeFrequency(mode(...b), 1) > modeFrequency(mode(...a), 1), `(${a}) < (${b})`);
  }
  assert.ok(Math.abs(modeFrequency(mode(3, 4), 1) - 25 * 1.02) < 1e-9);
});

test('figuras distintas, aun con las 8 simetrías del cuadrado', () => {
  const N = 33;
  const symmetries = [
    (x, y) => [x, y], (x, y) => [y, x], (x, y) => [1 - x, y], (x, y) => [x, 1 - y],
    (x, y) => [1 - x, 1 - y], (x, y) => [1 - y, x], (x, y) => [y, 1 - x], (x, y) => [1 - y, 1 - x],
  ];
  const sample = (d, s) => {
    const v = new Float64Array(N * N);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) v[j * N + i] = modeField(d, ...s(i / (N - 1), j / (N - 1)));
    }
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    let norm = 0;
    for (let k = 0; k < v.length; k++) { v[k] -= mean; norm += v[k] * v[k]; }
    return v.map((a) => a / Math.sqrt(norm));
  };
  const fields = MODES.map((d) => symmetries.map((s) => sample(d, s)));
  for (let a = 0; a < MODES.length; a++) {
    for (let b = a + 1; b < MODES.length; b++) {
      for (const v of fields[b]) {
        let r = 0;
        for (let k = 0; k < v.length; k++) r += fields[a][0][k] * v[k];
        const [p, q] = [MODES[a], MODES[b]];
        assert.ok(Math.abs(r) < 0.5, `(${p.m},${p.n},${p.sign}) ~ (${q.m},${q.n},${q.sign}): ${r}`);
      }
    }
  }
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
  // un modo de cada seis, más el más agudo, para que el test sea rápido
  for (const d of MODES.filter((_, i) => i % 6 === 0 || i === MODES.length - 1)) {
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

// ---------- placa redonda ----------

const roundMode = (d, c) => ROUND_MODES.find((r) => r.d === d && r.c === c);
const polar = (r, t) => [0.5 + 0.5 * r * Math.cos(t), 0.5 + 0.5 * r * Math.sin(t)];
const signChanges = (values, closed = false) => {
  const signs = values.filter((v) => Math.abs(v) > 1e-12).map(Math.sign);
  let n = 0;
  for (let i = 1; i < signs.length; i++) if (signs[i] !== signs[i - 1]) n++;
  if (closed && signs.length > 1 && signs[0] !== signs[signs.length - 1]) n++;
  return n;
};
const radius = (i) => 0.001 + (0.999 * i) / 1999; // 2000 puntos de r = 0.001 a r = 1
// radio del primer cambio de signo de u sobre θ = 0 (el primer círculo nodal)
const firstCircle = (d) => {
  const values = Array.from({ length: 2000 }, (_, i) => modeField(d, ...polar(radius(i), 0)));
  const i = values.findIndex((u, k) => k > 0 && Math.sign(u) !== Math.sign(values[0]));
  return i > 0 ? radius(i) : null;
};

test('Bessel', () => {
  assert.ok(Math.abs(besselJ(0, 2.404825557695773)) < 1e-6);
  assert.ok(Math.abs(besselJ(1, 1) - 0.4400505857) < 1e-6);
  assert.ok(Math.abs(besselJ(0, 0) - 1) < 1e-12);
  assert.ok(Math.abs(besselJ(2, 5) - 0.0465651163) < 1e-6);
  // cerca de 0 sigue la serie: J_8(0.01) ≈ (0.005)⁸/8!·(1 − 0.01²/36), positivo
  assert.ok(Math.abs(besselJ(8, 0.01) / ((0.005 ** 8 / 40320) * (1 - 0.0001 / 36)) - 1) < 1e-9);
});

test('catálogo redondo: claves únicas, rango y orden', () => {
  assert.equal(ROUND_MODES.length, 9 * 6 - 2);
  const keys = new Set(ROUND_MODES.map((r) => `${r.d},${r.c}`));
  assert.equal(keys.size, ROUND_MODES.length);
  for (const r of ROUND_MODES) {
    assert.equal(r.shape, 'round');
    assert.ok(r.d >= 0 && r.d <= 8 && r.c >= 0 && r.c <= 5);
    assert.ok(!(r.d <= 1 && r.c === 0), `${r.d},${r.c}`);
  }
  const f = ROUND_MODES.map((r) => modeFrequency(r, 1));
  for (let i = 1; i < f.length; i++) assert.ok(f[i] > f[i - 1], `orden en ${i}`);
  // ceros conocidos de J_d': (2,0) → 3.0542, (0,1) → 3.8317
  assert.ok(Math.abs(modeFrequency(roundMode(2, 0), 1) - 3.0542369 ** 2) < 1e-4);
  assert.ok(Math.abs(modeFrequency(roundMode(0, 1), 1) - 3.8317060 ** 2) < 1e-4);
  assert.equal(ROUND_MODES[0], roundMode(2, 0));
  assert.equal(catalogFor('round'), ROUND_MODES);
  assert.equal(catalogFor('square'), MODES);
});

test('placa redonda: círculos nodales', () => {
  for (const d of ROUND_MODES) {
    const values = Array.from({ length: 2000 }, (_, i) => modeField(d, ...polar(radius(i), 0)));
    assert.equal(signChanges(values), d.c, `○(${d.d},${d.c})`);
  }
});

test('placa redonda: diámetros nodales', () => {
  for (const d of ROUND_MODES.filter((r) => r.d >= 1)) {
    const r = 0.9 * (firstCircle(d) ?? 1);
    const values = Array.from({ length: 720 }, (_, i) => modeField(d, ...polar(r, (2 * Math.PI * i) / 720)));
    assert.equal(signChanges(values, true), 2 * d.d, `○(${d.d},${d.c})`);
  }
});

test('placa redonda: rango acotado y normalizado', () => {
  for (const d of ROUND_MODES) {
    let max = 0;
    for (let i = 0; i <= 120; i++) {
      for (let j = 0; j <= 120; j++) {
        const u = modeField(d, i / 120, j / 120);
        assert.ok(u >= -1 && u <= 1);
        if (Math.hypot(i / 120 - 0.5, j / 120 - 0.5) <= 0.5) max = Math.max(max, Math.abs(u));
      }
    }
    assert.ok(max > 0.9, `○(${d.d},${d.c}): ${max}`);
  }
});

test('placa redonda: figuras distintas, aun giradas', () => {
  const N = 41;
  const points = [];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const dx = (i / (N - 1)) * 2 - 1;
      const dy = (j / (N - 1)) * 2 - 1;
      if (Math.hypot(dx, dy) <= 1) points.push([Math.hypot(dx, dy), Math.atan2(dy, dx)]);
    }
  }
  // campo muestreado sin su media
  const sample = (d, rot) => {
    const v = new Float64Array(points.length);
    points.forEach(([r, t], k) => { v[k] = modeField(d, ...polar(r, t + rot)); });
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    return v.map((a) => a - mean);
  };
  const dot = (a, b) => a.reduce((s, v, k) => s + v * b[k], 0);
  // girado φ, u = R(r)·cos(d(θ+φ)) = cos(dφ)·C − sin(dφ)·S, con C el modo y S el modo girado
  // −π/(2d): el Pearson de cada giro sale de los productos con C y S.
  const rotations = Array.from({ length: 72 }, (_, i) => (i * 5 * Math.PI) / 180);
  const C = ROUND_MODES.map((d) => sample(d, 0));
  const S = ROUND_MODES.map((d) => (d.d === 0 ? null : sample(d, -Math.PI / (2 * d.d))));
  for (let a = 0; a < ROUND_MODES.length; a++) {
    for (let b = a + 1; b < ROUND_MODES.length; b++) {
      const [p, q] = [ROUND_MODES[a], ROUND_MODES[b]];
      const aa = dot(C[a], C[a]);
      const ac = dot(C[a], C[b]);
      const cc = dot(C[b], C[b]);
      // con d = 0 el giro no cambia nada
      const [as, ss, cs] = S[b] ? [dot(C[a], S[b]), dot(S[b], S[b]), dot(C[b], S[b])] : [0, 0, 0];
      for (const rot of rotations) {
        const co = Math.cos(q.d * rot);
        const si = Math.sin(q.d * rot);
        const r = (co * ac - si * as) / Math.sqrt(aa * (co * co * cc - 2 * co * si * cs + si * si * ss));
        assert.ok(Math.abs(r) < 0.5, `○(${p.d},${p.c}) ~ ○(${q.d},${q.c}) a ${rot}: ${r}`);
      }
    }
  }
  // el atajo coincide con girar de verdad
  const b = ROUND_MODES.indexOf(roundMode(3, 1));
  const v = sample(ROUND_MODES[b], 0.3);
  const [co, si] = [Math.cos(3 * 0.3), Math.sin(3 * 0.3)];
  for (let k = 0; k < v.length; k += 37) assert.ok(Math.abs(v[k] - (co * C[b][k] - si * S[b][k])) < 1e-3, `punto ${k}`);
});

test('placa redonda: frecuencia real con datos', () => {
  const plate = { L: 0.3, h: 0.002, material: 'acero' };
  const mat = MATERIALS.acero;
  const f1 = plateBase(plate, 'round');
  const a = plate.L / 2;
  const expected = (1 / (2 * Math.PI * a * a)) * Math.sqrt((mat.E * plate.h ** 2) / (12 * mat.rho * (1 - mat.nu ** 2)));
  assert.ok(Math.abs(f1 - expected) < 1e-9);
  for (const d of ROUND_MODES) {
    assert.ok(Math.abs(realFrequency(d, { plate }) - modeFrequency(d, f1)) < 1e-9);
  }
  assert.ok(Math.abs(plateBase({ ...plate, h: 0.004 }, 'round') / (2 * f1) - 1) < 1e-9);
  assert.ok(Math.abs(plateBase({ ...plate, L: 0.6 }, 'round') / (f1 / 4) - 1) < 1e-9);
  assert.equal(realFrequency(ROUND_MODES[0], { plate: { ...plate, h: 0 } }), null);
});

test('placa redonda: calibración y formas mezcladas', () => {
  const calibration = { mode: ROUND_MODES[0], freq: 300 };
  const k2 = (d) => modeFrequency(d, 1);
  assert.ok(Math.abs(realFrequency(ROUND_MODES[0], { calibration }) - 300) < 1e-9);
  assert.ok(Math.abs(realFrequency(ROUND_MODES[5], { calibration }) - (300 * k2(ROUND_MODES[5])) / k2(ROUND_MODES[0])) < 1e-9);
  assert.equal(realFrequency(ROUND_MODES[3], { calibration: { mode: mode(1, 2), freq: 300 } }), null);
  assert.equal(realFrequency(mode(1, 2), { calibration }), null);
});

test('placa redonda simulada y de frecuencia a modo por forma', () => {
  assert.deepEqual({ ...SIM_ROUND_PLATE }, { L: 0.24, h: 0.001, material: 'aluminio' });
  const square = plateBase(SIM_PLATE);
  const round = plateBase(SIM_ROUND_PLATE, 'round');
  for (const d of MODES) assert.equal(modeForFrequency(modeFrequency(d, square), square, 'square'), d);
  for (const d of ROUND_MODES) assert.equal(modeForFrequency(modeFrequency(d, round), round, 'round'), d);
  assert.equal(modeForFrequency(1000, round).shape, 'square');
  for (const d of ROUND_MODES) assert.ok(modeFrequency(d, round) >= 20, `○(${d.d},${d.c})`);
});

const insideDisk = (grains) => {
  for (let i = 0; i < grains.length; i += 2) {
    if (Math.hypot(grains[i] - 0.5, grains[i + 1] - 0.5) > 0.5 + 1e-6) return false;
  }
  return true;
};

test('placa redonda: los granos quedan dentro del disco', () => {
  const rng = seededRandom(7);
  const grains = createGrains(500, rng, { round: true });
  assert.ok(insideDisk(grains));
  const field = (x, y) => modeField(ROUND_MODES[3], x, y);
  for (let i = 0; i < 200; i++) {
    stepGrains(grains, field, { dt: 0.1, amp: 3, kick: i % 10 === 0 ? 2 : 0, round: true }, rng);
    assert.ok(insideDisk(grains), `paso ${i}`);
  }
});

test('placa redonda: la arena converge a las líneas nodales', () => {
  for (const d of ROUND_MODES.filter((_, i) => i % 6 === 0 || i === ROUND_MODES.length - 1)) {
    const rng = seededRandom(42);
    const grains = createGrains(2000, rng, { round: true });
    const field = (x, y) => modeField(d, x, y);
    const start = meanAbs(grains, d);
    for (let i = 0; i < 300; i++) stepGrains(grains, field, { dt: 1 / 60, amp: 1, kick: 0, round: true }, rng);
    const end = meanAbs(grains, d);
    assert.ok(end < 0.15 && end < start / 2, `○(${d.d},${d.c}): ${start} → ${end}`);
    assert.ok(insideDisk(grains));
  }
});
