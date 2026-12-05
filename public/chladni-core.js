// Física de la placa de Chladni: modos de una placa cuadrada y de una redonda, sus
// frecuencias y la arena que se junta en las líneas nodales. Sin DOM, se puede usar desde Node.

function rawField(m, n, s, x, y) {
  const a = Math.PI * x;
  const b = Math.PI * y;
  return (Math.cos(m * a) * Math.cos(n * b) + s * Math.cos(n * a) * Math.cos(m * b)) / 2;
}

// Máximo de |u| de cada modo. Algunos «−» no llegan a 1 (el (1,3,−) queda en 0.77),
// así que se normalizan: las líneas nodales no cambian y todos los modos vibran igual de fuerte.
const peaks = new Map();
function peakOf(m, n, s) {
  const key = (m * 64 + n) * 2 + (s > 0 ? 1 : 0);
  let peak = peaks.get(key);
  if (peak === undefined) {
    peak = 0;
    const N = 200;
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) peak = Math.max(peak, Math.abs(rawField(m, n, s, i / N, j / N)));
    }
    peak = peak > 0.999 ? 1 : peak || 1;
    peaks.set(key, peak);
  }
  return peak;
}

// Desplazamiento del modo en (x,y) ∈ [0,1]², siempre en [−1, 1]. Cuadrado (m,n,signo):
// (cos(mπx)·cos(nπy) ± cos(nπx)·cos(mπy)) / 2, normalizado por su máximo. Redondo: ver roundField.
// Las líneas nodales (donde se junta la arena) son las de u = 0.
export function modeField(mode, x, y) {
  if (mode.shape === 'round') return roundField(mode, x, y);
  const { m, n, sign } = mode;
  const s = sign === '-' ? -1 : 1;
  const u = rawField(m, n, s, x, y) / peakOf(m, n, s);
  return u > 1 ? 1 : u < -1 ? -1 : u;
}

// Mezcla de dos figuras para la transición animada; w se recorta a [0,1].
export function blendField(from, to, w, x, y) {
  const k = Math.min(1, Math.max(0, w));
  return (1 - k) * modeField(from, x, y) + k * modeField(to, x, y);
}

// Materiales: módulo de Young E (Pa), densidad rho (kg/m³) y Poisson nu.
export const MATERIALS = {
  acero: { label: 'Acero', E: 200e9, rho: 7850, nu: 0.3 },
  aluminio: { label: 'Aluminio', E: 69e9, rho: 2700, nu: 0.33 },
  laton: { label: 'Latón', E: 100e9, rho: 8500, nu: 0.34 },
  vidrio: { label: 'Vidrio', E: 70e9, rho: 2500, nu: 0.22 },
};

// Placa de la simulación: aluminio de 24 cm de lado (L) y 1 mm de espesor (h), en metros.
export const SIM_PLATE = Object.freeze({ L: 0.24, h: 0.001, material: 'aluminio' });

// Placa redonda de la simulación: aluminio de 24 cm de diámetro (L) y 1 mm de espesor.
export const SIM_ROUND_PLATE = Object.freeze({ L: 0.24, h: 0.001, material: 'aluminio' });

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

// Frecuencia base f1 (Hz) de la placa; null si los datos no sirven.
// material puede ser el nombre de un preset o un objeto {E, rho, nu}.
// Cuadrada de lado L: π/(2L²)·√(E·h²/(12ρ(1−ν²))). Redonda de diámetro L (radio a = L/2):
// 1/(2π·a²)·√(E·h²/(12ρ(1−ν²))), que por k² da la frecuencia de cada modo.
export function plateBase({ L, h, material } = {}, shape = 'square') {
  const mat = typeof material === 'string' ? MATERIALS[material] : material;
  if (!positive(L) || !positive(h) || !mat || !positive(mat.E) || !positive(mat.rho)) return null;
  const nu = mat.nu ?? 0.3;
  if (!(nu >= 0 && nu < 0.5)) return null;
  const stiff = Math.sqrt((mat.E * h * h) / (12 * mat.rho * (1 - nu * nu)));
  if (shape === 'round') {
    const a = L / 2;
    return stiff / (2 * Math.PI * a * a);
  }
  return (Math.PI / (2 * L * L)) * stiff;
}

// Los modos «−» suenan un poco más agudos que los «+» del mismo (m,n).
const MINUS = 1.03;
// Orden más alto del catálogo cuadrado.
export const NMAX = 12;

// (0,5) y (3,4) tienen el mismo m²+n² = 25: en una placa real no coinciden, así que
// cada par sube un 2 % por cada par del catálogo con igual m²+n² e índice menor más chico
// (rango), para que cada figura tenga su frecuencia.
const DEGENERATE = 0.02;

function rank(m, n) {
  const k = m * m + n * n;
  let r = 0;
  for (let a = 0; a < m; a++) {
    const b = Math.sqrt(k - a * a);
    if (Number.isInteger(b) && b >= a && b <= NMAX) r++;
  }
  return r;
}

// Frecuencia del modo en una placa de frecuencia base f1 (de su misma forma).
export function modeFrequency(mode, f1) {
  if (mode.shape === 'round') {
    const k = roundK(mode.d, mode.c);
    return f1 * k * k;
  }
  const { m, n, sign } = mode;
  return f1 * (m * m + n * n) * (sign === '-' ? MINUS : 1) * (1 + DEGENERATE * rank(m, n));
}

// Catálogo sin figuras repetidas: 0 ≤ m ≤ n ≤ NMAX, sin (0,0). Con m = n el «−» es
// nulo, y con m+n impar el «−» es el «+» rotado 90°. Ordenado por frecuencia.
export const MODES = (() => {
  const list = [];
  for (let n = 1; n <= NMAX; n++) {
    for (let m = 0; m <= n; m++) {
      list.push(Object.freeze({ shape: 'square', m, n, sign: '+' }));
      if (m !== n && (m + n) % 2 === 0) list.push(Object.freeze({ shape: 'square', m, n, sign: '-' }));
    }
  }
  return Object.freeze(list.sort((a, b) => modeFrequency(a, 1) - modeFrequency(b, 1)));
})();

// ---------- placa redonda ----------

// Bessel J_m(x) de orden entero: (1/π)∫₀^π cos(mτ − x·sinτ)dτ con la regla del trapecio,
// que en esta integral periódica converge muy rápido con unos x + m + 40 tramos.
// Con |x| < 2 se usa la serie de potencias: cerca de 0, J_m con m alto es diminuto y
// la integral solo daría ruido de redondeo, con signo al azar.
export function besselJ(m, x) {
  if (Math.abs(x) < 2 && m >= 0) {
    let term = 1;
    for (let k = 1; k <= m; k++) term *= x / 2 / k;
    let sum = term;
    const q = -(x * x) / 4;
    for (let k = 1; k < 40 && term !== 0; k++) {
      term *= q / (k * (k + m));
      sum += term;
    }
    return sum;
  }
  const N = 40 + Math.ceil(Math.abs(x) + Math.abs(m));
  const h = Math.PI / N;
  let sum = (1 + Math.cos(m * Math.PI)) / 2;
  for (let i = 1; i < N; i++) {
    const t = i * h;
    sum += Math.cos(m * t - x * Math.sin(t));
  }
  return sum / N;
}

const besselJPrime = (d, x) => (d === 0 ? -besselJ(1, x) : (besselJ(d - 1, x) - besselJ(d + 1, x)) / 2);

// Ceros de J_d' (borde libre: la placa no se dobla en el borde) por barrido y bisección.
// Para d ≥ 1 el primero está después de x = d, así que se barre desde ahí y no se
// confunde con el cero de x = 0.
function besselPrimeZeros(d, count) {
  const zeros = [];
  const STEP = 0.05;
  let a = Math.max(d, 0.1);
  let fa = besselJPrime(d, a);
  while (zeros.length < count) {
    const b = a + STEP;
    const fb = besselJPrime(d, b);
    if (fa * fb < 0) {
      let lo = a;
      let hi = b;
      let flo = fa;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        const fm = besselJPrime(d, mid);
        if (flo * fm <= 0) hi = mid;
        else { lo = mid; flo = fm; }
      }
      zeros.push((lo + hi) / 2);
    }
    a = b;
    fa = fb;
  }
  return zeros;
}

// Órdenes de la placa redonda: d diámetros nodales y c círculos nodales.
export const ROUND_DMAX = 8;
export const ROUND_CMAX = 5;

const roundKs = new Map();
// k del modo (d,c): el cero de J_d' que deja c círculos nodales con r < 1 (el c-ésimo
// no nulo de J_0' si d = 0 y el (c+1)-ésimo de J_d' si d ≥ 1).
function roundK(d, c) {
  let zeros = roundKs.get(d);
  if (!zeros) {
    zeros = besselPrimeZeros(d, ROUND_CMAX + 1);
    roundKs.set(d, zeros);
  }
  return zeros[d === 0 ? c - 1 : c];
}

// Tabla radial de J_d(k·r) normalizada a máx |u| = 1 dentro del disco. Llega hasta r = 1.5
// para que el campo siga siendo suave fuera del disco (esquinas del lienzo, gradientes del borde).
const RADIAL_STEPS = 1024; // muestras por unidad de r
const RADIAL_MAX = 1.5;
const radials = new Map();
function radialOf(d, c) {
  const key = d * 16 + c;
  let table = radials.get(key);
  if (!table) {
    const k = roundK(d, c);
    const size = Math.ceil(RADIAL_MAX * RADIAL_STEPS) + 2;
    table = new Float64Array(size);
    let peak = 0;
    for (let i = 0; i < size; i++) {
      table[i] = besselJ(d, (k * i) / RADIAL_STEPS);
      if (i <= RADIAL_STEPS) peak = Math.max(peak, Math.abs(table[i]));
    }
    for (let i = 0; i < size; i++) table[i] /= peak;
    radials.set(key, table);
  }
  return table;
}

// u = J_d(k·r)·cos(d·θ) normalizado, con r y θ desde (0.5, 0.5) y r = 1 en el borde.
function roundField({ d, c }, x, y) {
  const dx = (x - 0.5) * 2;
  const dy = (y - 0.5) * 2;
  const r = Math.min(Math.hypot(dx, dy), RADIAL_MAX);
  const table = radialOf(d, c);
  const p = r * RADIAL_STEPS;
  const i = Math.floor(p);
  const radial = table[i] + (table[i + 1] - table[i]) * (p - i);
  const u = d === 0 ? radial : radial * Math.cos(d * Math.atan2(dy, dx));
  return u > 1 ? 1 : u < -1 ? -1 : u;
}

// Catálogo redondo: d = 0..ROUND_DMAX, c = 0..ROUND_CMAX, sin (0,0) (placa quieta) ni
// (1,0) (inclinación rígida de una placa libre). Ordenado por frecuencia (k²).
export const ROUND_MODES = (() => {
  const list = [];
  for (let d = 0; d <= ROUND_DMAX; d++) {
    for (let c = 0; c <= ROUND_CMAX; c++) {
      if (d <= 1 && c === 0) continue;
      list.push(Object.freeze({ shape: 'round', d, c }));
    }
  }
  return Object.freeze(list.sort((a, b) => modeFrequency(a, 1) - modeFrequency(b, 1)));
})();

const shapeOf = (mode) => (mode && mode.shape === 'round' ? 'round' : 'square');

// Catálogo de una forma: 'square' (MODES) o 'round' (ROUND_MODES).
export const catalogFor = (shape) => (shape === 'round' ? ROUND_MODES : MODES);

// Frecuencia estimada del modo en una placa real, con sus datos {plate} (de la forma del
// modo) o con una frecuencia conocida de otro modo de la misma forma {calibration: {mode, freq}}.
export function realFrequency(mode, { plate, calibration } = {}) {
  let f1 = null;
  if (calibration) {
    const { mode: cal, freq } = calibration;
    if (cal && positive(freq) && shapeOf(cal) === shapeOf(mode)) f1 = freq / modeFrequency(cal, 1);
  } else if (plate) {
    f1 = plateBase(plate, shapeOf(mode));
  }
  return positive(f1) ? modeFrequency(mode, f1) : null;
}

// Modo del catálogo de esa forma más cercano a freq, en escala logarítmica.
export function modeForFrequency(freq, f1, shape = 'square') {
  const catalog = catalogFor(shape);
  let best = catalog[0];
  let bestErr = Infinity;
  for (const d of catalog) {
    const err = Math.abs(Math.log(freq / modeFrequency(d, f1)));
    if (err < bestErr) { bestErr = err; best = d; }
  }
  return best;
}

// Resonancia: 1 en la frecuencia del modo y baja al alejarse (ancho ≈ 4 %).
const RES_WIDTH = 0.04;
export function vibrationAmplitude(freq, modeFreq) {
  const d = Math.log(freq / modeFreq) / RES_WIDTH;
  return Number.isFinite(d) ? 1 / (1 + d * d) : 0;
}

const SEMITONES = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };

// 'A4', 'C#3', 'Bb2' → Hz en temperamento igual (La4 = 440 Hz); null si no es una nota.
export function noteToFrequency(name) {
  const match = /^\s*([A-Ga-g])([#b]?)(-?\d)\s*$/.exec(String(name ?? ''));
  if (!match) return null;
  const [, letter, acc, oct] = match;
  const semi = SEMITONES[letter.toUpperCase()] + (acc === '#' ? 1 : acc === 'b' ? -1 : 0)
    + 12 * (Number(oct) - 4);
  return 440 * 2 ** (semi / 12);
}

// Generador con semilla (mulberry32) para que la arena sea reproducible en los tests.
export function seededRandom(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// count granos repartidos al azar, como Float32Array [x0,y0,x1,y1,…].
// Con round: true quedan repartidos de forma pareja dentro del disco de radio 0.5.
export function createGrains(count, rng = Math.random, { round = false } = {}) {
  const grains = new Float32Array(count * 2);
  for (let i = 0; i < grains.length; i += 2) {
    if (round) {
      const r = RIM * Math.sqrt(rng());
      const t = 2 * Math.PI * rng();
      grains[i] = 0.5 + r * Math.cos(t);
      grains[i + 1] = 0.5 + r * Math.sin(t);
    } else {
      grains[i] = rng();
      grains[i + 1] = rng();
    }
  }
  return grains;
}

// Radio del disco para los granos, un poco menos que 0.5 para que el redondeo a
// Float32 no los deje afuera.
const RIM = 0.5 - 1e-7;

const EPS = 1e-3;
const DRIFT = 2.5; // cuánto avanza un grano por segundo hacia la línea, por unidad de |u|
const SHAKE = 1.2; // temblor por segundo, por unidad de amp·|u|
const KICK = 0.04; // salto de un golpe con kick = 1
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Avanza la arena un paso: cada grano tiembla en proporción a cuánto vibra la placa
// donde está (amp·|u|) y se desliza hacia donde |u| es mínimo. Con kick > 0 los
// granos saltan perpendiculares a las líneas, alejándose de ellas.
// field(x, y) devuelve u; rng() devuelve un número en [0,1). Con round: true los granos
// que salen del disco de radio 0.5 vuelven a su borde.
export function stepGrains(grains, field, { dt = 1 / 60, amp = 1, kick = 0, round = false } = {}, rng = Math.random) {
  for (let i = 0; i < grains.length; i += 2) {
    let x = grains[i];
    let y = grains[i + 1];
    const u = field(x, y);
    const gx = (field(x + EPS, y) - field(x - EPS, y)) / (2 * EPS);
    const gy = (field(x, y + EPS) - field(x, y - EPS)) / (2 * EPS);
    const g = Math.hypot(gx, gy) || 1;
    const a = Math.abs(u) * amp;
    // bajar por −∇|u| = −signo(u)·∇u, sin pasarse de la línea (≈ |u|/|∇u|)
    const step = Math.min(dt * DRIFT * a, Math.abs(u) / g);
    const dir = u > 0 ? -1 : 1;
    x += (dir * gx / g) * step + (rng() - 0.5) * dt * SHAKE * a;
    y += (dir * gy / g) * step + (rng() - 0.5) * dt * SHAKE * a;
    if (kick > 0) {
      const jump = KICK * kick * (0.5 + rng());
      const side = rng() < 0.5 ? -1 : 1;
      x += side * (gx / g) * jump + (rng() - 0.5) * jump * 0.5;
      y += side * (gy / g) * jump + (rng() - 0.5) * jump * 0.5;
    }
    if (round) {
      const dist = Math.hypot(x - 0.5, y - 0.5);
      if (dist > RIM) {
        x = 0.5 + ((x - 0.5) * RIM) / dist;
        y = 0.5 + ((y - 0.5) * RIM) / dist;
      }
    }
    grains[i] = clamp01(x);
    grains[i + 1] = clamp01(y);
  }
  return grains;
}
