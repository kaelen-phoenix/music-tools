// Física de la placa de Chladni: modos de una placa cuadrada, sus frecuencias
// y la arena que se junta en las líneas nodales. Sin DOM, se puede usar desde Node.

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

// Desplazamiento del modo (m,n,signo) en (x,y) ∈ [0,1]², siempre en [−1, 1]:
// (cos(mπx)·cos(nπy) ± cos(nπx)·cos(mπy)) / 2, normalizado por su máximo.
// Las líneas nodales (donde se junta la arena) son las de u = 0.
export function modeField({ m, n, sign }, x, y) {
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

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

// Frecuencia base f1 (Hz) de la placa; null si los datos no sirven.
// material puede ser el nombre de un preset o un objeto {E, rho, nu}.
export function plateBase({ L, h, material } = {}) {
  const mat = typeof material === 'string' ? MATERIALS[material] : material;
  if (!positive(L) || !positive(h) || !mat || !positive(mat.E) || !positive(mat.rho)) return null;
  const nu = mat.nu ?? 0.3;
  if (!(nu >= 0 && nu < 0.5)) return null;
  return (Math.PI / (2 * L * L)) * Math.sqrt((mat.E * h * h) / (12 * mat.rho * (1 - nu * nu)));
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

// Frecuencia del modo en una placa de frecuencia base f1.
export function modeFrequency({ m, n, sign }, f1) {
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

// Frecuencia estimada del modo en una placa real, con sus datos {plate}
// o con una frecuencia conocida de otro modo {calibration: {mode, freq}}.
export function realFrequency(mode, { plate, calibration } = {}) {
  let f1 = null;
  if (calibration) {
    const { mode: cal, freq } = calibration;
    if (cal && positive(freq)) f1 = freq / modeFrequency(cal, 1);
  } else if (plate) {
    f1 = plateBase(plate);
  }
  return positive(f1) ? modeFrequency(mode, f1) : null;
}

// Modo del catálogo más cercano a freq, en escala logarítmica.
export function modeForFrequency(freq, f1) {
  let best = MODES[0];
  let bestErr = Infinity;
  for (const d of MODES) {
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
export function createGrains(count, rng = Math.random) {
  const grains = new Float32Array(count * 2);
  for (let i = 0; i < grains.length; i++) grains[i] = rng();
  return grains;
}

const EPS = 1e-3;
const DRIFT = 2.5; // cuánto avanza un grano por segundo hacia la línea, por unidad de |u|
const SHAKE = 1.2; // temblor por segundo, por unidad de amp·|u|
const KICK = 0.04; // salto de un golpe con kick = 1
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Avanza la arena un paso: cada grano tiembla en proporción a cuánto vibra la placa
// donde está (amp·|u|) y se desliza hacia donde |u| es mínimo. Con kick > 0 los
// granos saltan perpendiculares a las líneas, alejándose de ellas.
// field(x, y) devuelve u; rng() devuelve un número en [0,1).
export function stepGrains(grains, field, { dt = 1 / 60, amp = 1, kick = 0 } = {}, rng = Math.random) {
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
    grains[i] = clamp01(x);
    grains[i + 1] = clamp01(y);
  }
  return grains;
}
