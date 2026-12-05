// Foto → modo: identificación de imágenes sintéticas de cada modo del catálogo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODES, ROUND_MODES, SIM_PLATE, SIM_ROUND_PLATE, modeFrequency, plateBase, seededRandom,
} from '../public/chladni-core.js';
import { identifyMode, renderChladniImage } from '../public/chladni-identify.js';

const name = (d) => (d.shape === 'round' ? `○(${d.d},${d.c})` : `(${d.m},${d.n},${d.sign})`);
const same = (a, b) => a.shape === b.shape
  && (a.shape === 'round' ? a.d === b.d && a.c === b.c : a.m === b.m && a.n === b.n && a.sign === b.sign);

// matches: 3 elementos {mode, simFrequency, similarity}, de más a menos parecido.
function checkMatches(r) {
  assert.equal(r.matches.length, 3);
  for (let i = 0; i < 3; i++) {
    const { mode, simFrequency, similarity } = r.matches[i];
    assert.ok(mode && Number.isFinite(simFrequency));
    assert.ok(similarity >= 0 && similarity <= 1, `similarity ${similarity}`);
    if (i > 0) assert.ok(similarity <= r.matches[i - 1].similarity);
  }
  assert.ok(same(r.matches[0].mode, r.mode));
}

test('imágenes sintéticas limpias de las dos formas: modo correcto y reconocido', () => {
  for (const d of [...MODES, ...ROUND_MODES]) {
    const r = identifyMode(renderChladniImage(d, { size: 160 }));
    checkMatches(r);
    assert.ok(same(r.matches[0].mode, d), `${name(d)} → ${name(r.matches[0].mode)}`);
    assert.equal(r.recognized, true, name(d));
    assert.ok(r.matches[0].similarity >= 0.6, `${name(d)} parecido ${r.matches[0].similarity}`);
    assert.ok(r.confidence >= 0.6 && r.confidence <= 1, `${name(d)} confianza ${r.confidence}`);
    assert.equal(r.ranking.length, MODES.length + ROUND_MODES.length);
  }
});

test('la imagen redonda no tiene arena fuera del disco', () => {
  const img = renderChladniImage(ROUND_MODES[0], { size: 100 });
  for (const [i, j] of [[0, 0], [99, 0], [0, 99], [99, 99], [10, 10]]) assert.equal(img.data[(j * 100 + i) * 4], 0);
});

test('rotadas, con ruido, recortadas e invertidas', () => {
  let seed = 1;
  for (const d of MODES.filter((d) => d.n <= 5)) {
    const variants = [
      ...[15, 30, 45].map((angle) => ({ angle })),
      { noise: 0.2 },
      { crop: 0.1 },
      { invert: true },
      { angle: 30, noise: 0.2, crop: 0.1, invert: true },
    ];
    for (const v of variants) {
      const r = identifyMode(renderChladniImage(d, { size: 160, seed: seed++, ...v }));
      assert.ok(same(r.mode, d), `${name(d)} ${JSON.stringify(v)} → ${name(r.mode)}`);
    }
  }
});

test('modos cuadrados altos: rotados, con ruido y recortados', () => {
  const high = MODES.filter((d) => d.n >= 6);
  const picked = high.filter((_, i) => i % 7 === 0 || i === high.length - 1);
  assert.ok(picked.length >= 12 && picked.includes(MODES[MODES.length - 1]));
  let seed = 100;
  for (const d of picked) {
    for (const v of [{ angle: 30 }, { noise: 0.2 }, { crop: 0.1 }]) {
      const r = identifyMode(renderChladniImage(d, { size: 160, seed: seed++, ...v }));
      assert.ok(same(r.mode, d), `${name(d)} ${JSON.stringify(v)} → ${name(r.mode)}`);
    }
    const r = identifyMode(renderChladniImage(d, { size: 160, seed: seed++, angle: 30, noise: 0.2, crop: 0.1, invert: true }));
    assert.ok(r.matches.some((x) => same(x.mode, d)), `${name(d)} combinada → ${name(r.mode)}`);
  }
});

test('placa redonda: rotada, con ruido y recortada', () => {
  const picked = ROUND_MODES.filter((_, i) => i % 4 === 0 || i === ROUND_MODES.length - 1);
  assert.ok(picked.length >= 10 && picked.includes(ROUND_MODES[ROUND_MODES.length - 1]));
  let seed = 500;
  for (const d of picked) {
    for (const v of [{ angle: 30 }, { noise: 0.2 }, { crop: 0.1 }]) {
      const r = identifyMode(renderChladniImage(d, { size: 160, seed: seed++, ...v }));
      assert.ok(same(r.mode, d), `${name(d)} ${JSON.stringify(v)} → ${name(r.mode)}`);
    }
    const r = identifyMode(renderChladniImage(d, { size: 160, seed: seed++, angle: 30, noise: 0.2, crop: 0.1, invert: true }));
    checkMatches(r);
    assert.ok(r.matches.some((x) => same(x.mode, d)), `${name(d)} combinada → ${name(r.mode)}`);
  }
});

// Contorno claro (~3 px) de una chakana (cruz andina con 3 escalones por cuadrante) y
// un círculo central, sobre fondo oscuro.
function chakana(invert) {
  const S = 160;
  const u = 15;
  const steps = [[1, 4], [2, 3], [3, 2], [4, 1]];
  const inside = (x, y) => steps.some(([a, b]) => Math.abs(x) <= a * u && Math.abs(y) <= b * u);
  const around = [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [-2, 2], [2, -2], [-2, -2]];
  const data = new Uint8ClampedArray(S * S * 4);
  for (let j = 0; j < S; j++) {
    for (let i = 0; i < S; i++) {
      const x = i + 0.5 - S / 2;
      const y = j + 0.5 - S / 2;
      const edge = inside(x, y) && around.some(([a, b]) => !inside(x + a, y + b));
      const ring = Math.abs(Math.hypot(x, y) - 12) <= 1.5;
      const v = edge || ring ? 230 : 20;
      const k = (j * S + i) * 4;
      data[k] = data[k + 1] = data[k + 2] = invert ? 255 - v : v;
      data[k + 3] = 255;
    }
  }
  return { width: S, height: S, data };
}

test('una chakana no es una figura de placa', () => {
  for (const invert of [false, true]) {
    const r = identifyMode(chakana(invert));
    checkMatches(r);
    assert.equal(r.recognized, false, `invert ${invert}`);
    assert.ok(r.confidence >= 0 && r.confidence < 0.3, `confianza ${r.confidence}`);
  }
});

test('ruido sin figura: no reconocido, confianza < 0.3', () => {
  for (let seed = 1; seed <= 3; seed++) {
    const rng = seededRandom(seed);
    const width = 160;
    const height = 160;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let k = 0; k < data.length; k += 4) {
      data[k] = data[k + 1] = data[k + 2] = Math.floor(rng() * 256);
      data[k + 3] = 255;
    }
    const r = identifyMode({ width, height, data });
    assert.equal(r.recognized, false);
    assert.ok(r.confidence >= 0 && r.confidence < 0.3, `confianza ${r.confidence}`);
  }
});

test('simFrequency es la frecuencia del modo en la placa simulada', () => {
  const f1 = plateBase(SIM_PLATE);
  for (const d of [MODES[0], MODES[7], MODES[MODES.length - 1]]) {
    const r = identifyMode(renderChladniImage(d));
    assert.ok(same(r.mode, d));
    assert.equal(r.simFrequency, modeFrequency(d, f1));
  }
  const fr = plateBase(SIM_ROUND_PLATE, 'round');
  for (const d of [ROUND_MODES[0], ROUND_MODES[ROUND_MODES.length - 1]]) {
    const r = identifyMode(renderChladniImage(d));
    assert.ok(same(r.mode, d));
    assert.equal(r.simFrequency, modeFrequency(d, fr));
    assert.equal(r.matches[0].simFrequency, modeFrequency(d, fr));
  }
});

test('una imagen de 400×300 se identifica en menos de 3 s', () => {
  const d = MODES.find((d) => d.n >= 8 && d.m >= 3);
  assert.ok(d);
  const image = renderChladniImage(d, { width: 400, height: 300, angle: 20 });
  const t0 = performance.now();
  const r = identifyMode(image);
  const ms = performance.now() - t0;
  assert.ok(same(r.mode, d), name(r.mode));
  assert.ok(ms < 3000, `${ms.toFixed(0)} ms`);
});
