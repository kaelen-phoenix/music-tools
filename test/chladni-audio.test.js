// Tono dominante y golpes del audio escuchado por la cimática.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dominantFrequency, createOnsetDetector } from '../public/chladni-audio.js';

// Espectro en dB (como getFloatFrequencyData) de una senoidal, con ventana de Hann.
function sineSpectrumDb(freq, sampleRate, fftSize, amp = 0.5) {
  const x = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / fftSize));
    x[i] = hann * amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  const cos = new Float64Array(fftSize);
  const sin = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / fftSize);
    sin[i] = Math.sin((2 * Math.PI * i) / fftSize);
  }
  const db = new Float32Array(fftSize / 2);
  for (let k = 0; k < fftSize / 2; k++) {
    let re = 0;
    let im = 0;
    for (let i = 0, p = 0; i < fftSize; i++, p = (p + k) % fftSize) {
      re += x[i] * cos[p];
      im -= x[i] * sin[p];
    }
    db[k] = 20 * Math.log10(Math.hypot(re, im) / fftSize + 1e-12);
  }
  return db;
}

test('dominantFrequency: senoidales de 440 y 1000 Hz', () => {
  for (const f of [440, 1000]) {
    const got = dominantFrequency(sineSpectrumDb(f, 48000, 4096), 48000, 4096);
    assert.ok(got !== null && Math.abs(got - f) < 3, `${f} Hz → ${got}`);
  }
});

test('dominantFrequency: silencio da null', () => {
  assert.equal(dominantFrequency(new Float32Array(2048).fill(-120), 48000, 4096), null);
});

test('createOnsetDetector: solo el golpe da true', () => {
  const onset = createOnsetDetector();
  const low = 0.001;
  for (let i = 0; i < 50; i++) assert.equal(onset(low), false, `cuadro ${i}`);
  assert.equal(onset(4 * low), true);
});

test('createOnsetDetector: un golpe por debajo del piso no cuenta', () => {
  const onset = createOnsetDetector();
  for (let i = 0; i < 50; i++) onset(1e-7);
  assert.equal(onset(4e-7), false);
});
