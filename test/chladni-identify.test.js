// Foto → modo: identificación de imágenes sintéticas de cada modo del catálogo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODES, SIM_PLATE, modeFrequency, plateBase, seededRandom } from '../public/chladni-core.js';
import { identifyMode, renderChladniImage } from '../public/chladni-identify.js';

const name = (d) => `(${d.m},${d.n},${d.sign})`;
const same = (a, b) => a.m === b.m && a.n === b.n && a.sign === b.sign;

test('imágenes sintéticas limpias: modo correcto con confianza ≥ 0.6', () => {
  for (const d of MODES) {
    const r = identifyMode(renderChladniImage(d, { size: 160 }));
    assert.ok(same(r.mode, d), `${name(d)} → ${name(r.mode)}`);
    assert.ok(r.confidence >= 0.6 && r.confidence <= 1, `${name(d)} confianza ${r.confidence}`);
    assert.equal(r.ranking.length, MODES.length);
  }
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
    assert.ok(r.ranking.slice(0, 3).some((x) => same(x.mode, d)), `${name(d)} combinada → ${name(r.mode)}`);
  }
});

test('ruido sin figura: confianza < 0.3', () => {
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
