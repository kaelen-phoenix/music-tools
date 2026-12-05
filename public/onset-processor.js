// AudioWorklet: calcula el "spectral flux" (cuánto crece la energía espectral
// entre ventanas) en toda la banda y en graves (<180 Hz). Es la señal de
// "ataques" sobre la que se estima el tempo y la fase de los tiempos.
// Además, el flux de tres bandas de la percusión de salsa (para ubicar el 1):
// bajo (40–150 Hz), conga abierta (200–400 Hz) y campana/clave (2–5 kHz),
// como flux positivo promedio por bin de la banda.

function makeFFT(n) {
  const levels = Math.log2(n);
  const cos = new Float32Array(n / 2);
  const sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = im[l] * cos[k] - re[l] * sin[k];
          re[l] = re[j] - tre;
          im[l] = im[j] - tim;
          re[j] += tre;
          im[j] += tim;
        }
      }
    }
  };
}

class OnsetProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.N = 2048;
    this.hop = 512;
    this.mask = this.N - 1;
    this.ring = new Float32Array(this.N);
    this.w = 0;
    this.since = 0;
    this.re = new Float32Array(this.N);
    this.im = new Float32Array(this.N);
    this.prev = new Float32Array(this.N / 2);
    this.win = new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (this.N - 1));
    this.fft = makeFFT(this.N);
    this.lowMax = Math.max(2, Math.round((180 * this.N) / sampleRate));
    this.highMax = Math.min(this.N / 2 - 1, Math.round((10000 * this.N) / sampleRate));
    const bin = (hz) => Math.min(this.N / 2 - 1, Math.max(1, Math.round((hz * this.N) / sampleRate)));
    this.bands = { bass: [bin(40), bin(150)], conga: [bin(200), bin(400)], bell: [bin(2000), bin(5000)] };
    this.port.postMessage({ type: 'init', frameDur: this.hop / sampleRate });
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      const c0 = input[0];
      const c1 = input[1];
      for (let i = 0; i < c0.length; i++) {
        this.ring[this.w] = c1 ? 0.5 * (c0[i] + c1[i]) : c0[i];
        this.w = (this.w + 1) & this.mask;
        if (++this.since >= this.hop) {
          this.since = 0;
          this.analyze(currentTime + (i + 1) / sampleRate);
        }
      }
    }
    return true;
  }

  analyze(tEnd) {
    const { N, re, im, prev, win, ring, mask } = this;
    let energy = 0;
    for (let i = 0; i < N; i++) {
      const s = ring[(this.w + i) & mask];
      energy += s * s;
      re[i] = s * win[i];
      im[i] = 0;
    }
    this.fft(re, im);

    let flux = 0;
    let low = 0;
    let bass = 0, conga = 0, bell = 0;
    const { bass: [b0, b1], conga: [c0, c1], bell: [h0, h1] } = this.bands;
    for (let k = 1; k <= this.highMax; k++) {
      const m = Math.log1p((1000 * Math.hypot(re[k], im[k])) / N);
      const d = m - prev[k];
      prev[k] = m;
      if (d > 0) {
        flux += d;
        if (k <= this.lowMax) low += d;
        if (k >= b0 && k <= b1) bass += d;
        else if (k >= c0 && k <= c1) conga += d;
        else if (k >= h0 && k <= h1) bell += d;
      }
    }
    // por banda, el promedio por bin (las bandas tienen anchos muy distintos)
    bass /= b1 - b0 + 1;
    conga /= c1 - c0 + 1;
    bell /= h1 - h0 + 1;
    // tiempo (reloj del AudioContext) del centro de la ventana analizada
    this.port.postMessage({ t: tEnd - N / 2 / sampleRate, flux, low, rms: Math.sqrt(energy / N), bass, conga, bell });
  }
}

registerProcessor('onset-processor', OnsetProcessor);
