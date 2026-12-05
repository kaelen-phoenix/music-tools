// Foto → modo: compara una imagen de una figura de Chladni con las figuras simuladas.
// Todo en el navegador (o en Node para los tests): la imagen no sale de acá.
import { MODES, SIM_PLATE, modeField, modeFrequency, plateBase, seededRandom } from './chladni-core.js';

// Ancho de las líneas de arena (en unidades de u), en las imágenes sintéticas y en las plantillas.
// Con líneas finas las figuras que comparten nodos, como (1,1,+) y (0,2,−) girada 45°, se distinguen.
const LINE = 0.12;
const PLATE_TONE = 0.1; // brillo de la placa sin arena; afuera de la placa es 0

// Brillo de la arena en el punto (x,y) de la placa: 1 sobre las líneas nodales.
function sand(mode, x, y, width) {
  const u = modeField(mode, x, y) / width;
  return Math.exp(-u * u);
}

// Imagen sintética {width, height, data: RGBA} del modo, con arena clara sobre placa oscura.
// angle en grados, noise = σ del ruido gaussiano (en [0,1]), crop = fracción recortada por lado,
// invert = arena oscura sobre placa clara.
export function renderChladniImage(mode, {
  size = 160, width = size, height = size, angle = 0, noise = 0, crop = 0, invert = false, seed = 1,
} = {}) {
  const data = new Uint8ClampedArray(width * height * 4);
  const side = Math.min(width, height);
  const span = 1 - 2 * crop;
  const rad = (angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rng = seededRandom(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const px = ((i + 0.5 - width / 2) / side) * span;
      const py = ((j + 0.5 - height / 2) / side) * span;
      const x = 0.5 + cos * px + sin * py;
      const y = 0.5 - sin * px + cos * py;
      let v = 0;
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) v = PLATE_TONE + (1 - PLATE_TONE) * sand(mode, x, y, LINE);
      if (noise > 0) v += noise * gauss();
      if (invert) v = 1 - v;
      const g = Math.round(Math.min(1, Math.max(0, v)) * 255);
      const k = (j * width + i) * 4;
      data[k] = data[k + 1] = data[k + 2] = g;
      data[k + 3] = 255;
    }
  }
  return { width, height, data };
}

// Primero se barren todos los modos sobre la imagen reducida a COARSE×COARSE y después se
// afinan los TOP mejores sobre FINE×FINE.
const COARSE = 24;
const FINE = 48;
const TOP = 5;
const T = 128; // resolución de las plantillas de cada modo
const ANGLE_STEP = 4; // grados; con 180° alcanza porque la figura se repite al girar 180°
const SCALES = [0.8, 0.9, 1, 1.1]; // fracción de la placa que ocupa la foto (recortes de hasta 10 %)

let templates = null;
function getTemplates() {
  if (templates) return templates;
  templates = MODES.map((mode) => {
    const t = new Float32Array((T + 1) * (T + 1));
    for (let j = 0; j <= T; j++) {
      for (let i = 0; i <= T; i++) t[j * (T + 1) + i] = sand(mode, i / T, j / T, LINE);
    }
    return t;
  });
  return templates;
}

// Gris del cuadrado central reducido a N×N promediando áreas.
function centralSquare({ width, height, data }, N) {
  const side = Math.min(width, height);
  const x0 = Math.floor((width - side) / 2);
  const y0 = Math.floor((height - side) / 2);
  const sum = new Float64Array(N * N);
  const count = new Float64Array(N * N);
  for (let j = 0; j < side; j++) {
    const row = Math.min(N - 1, Math.floor((j * N) / side)) * N;
    for (let i = 0; i < side; i++) {
      const k = ((y0 + j) * width + x0 + i) * 4;
      const cell = row + Math.min(N - 1, Math.floor((i * N) / side));
      sum[cell] += 0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2];
      count[cell]++;
    }
  }
  const out = new Float64Array(N * N);
  for (let c = 0; c < out.length; c++) out[c] = count[c] ? sum[c] / count[c] / 255 : 0;
  return out;
}

// Píxeles del cuadrado entero (las esquinas muestran dónde termina la placa, y eso separa
// figuras que dentro del círculo central son casi iguales girándolas 45°):
// coordenadas centradas p ∈ [−0.5, 0.5]² y su gris centrado y normalizado.
function samples(gray, N) {
  const px = [];
  const py = [];
  const v = [];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x = (i + 0.5) / N - 0.5;
      const y = (j + 0.5) / N - 0.5;
      px.push(x);
      py.push(y);
      v.push(gray[j * N + i]);
    }
  }
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  let norm = 0;
  for (let k = 0; k < v.length; k++) { v[k] -= mean; norm += v[k] * v[k]; }
  norm = Math.sqrt(norm) || 1;
  return { px: Float64Array.from(px), py: Float64Array.from(py), v: Float64Array.from(v, (a) => a / norm) };
}

function sampleTemplate(t, x, y) {
  if (x < 0 || x > 1 || y < 0 || y > 1) return 0;
  const fx = x * T;
  const fy = y * T;
  const i = Math.min(T - 1, Math.floor(fx));
  const j = Math.min(T - 1, Math.floor(fy));
  const a = fx - i;
  const b = fy - j;
  const k = j * (T + 1) + i;
  return (t[k] * (1 - a) + t[k + 1] * a) * (1 - b) + (t[k + T + 1] * (1 - a) + t[k + T + 2] * a) * b;
}

// Correlación (Pearson) entre la foto y la plantilla girada angle grados y escalada.
function correlate(t, s, angle, scale) {
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad) * scale;
  const sn = Math.sin(rad) * scale;
  const { px, py, v } = s;
  let sumT = 0;
  let sumT2 = 0;
  let sumVT = 0;
  for (let k = 0; k < v.length; k++) {
    const tv = sampleTemplate(t, 0.5 + c * px[k] + sn * py[k], 0.5 - sn * px[k] + c * py[k]);
    sumT += tv;
    sumT2 += tv * tv;
    sumVT += v[k] * tv;
  }
  const varT = sumT2 - (sumT * sumT) / v.length;
  // v ya está centrado y con norma 1, así que Σv·t sobre la norma de t es la correlación
  return varT > 1e-12 ? sumVT / Math.sqrt(varT) : 0;
}

// Mejor ajuste de un modo entre los ángulos y escalas dados.
// El signo de la correlación dice la polaridad (arena clara u oscura); se toma el absoluto.
function fit(t, s, angles, scales) {
  let best = { score: -Infinity, angle: 0, scale: 1 };
  for (const angle of angles) {
    for (const scale of scales) {
      const score = Math.abs(correlate(t, s, angle, scale));
      if (score > best.score) best = { score, angle, scale };
    }
  }
  return best;
}

const range = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const COARSE_ANGLES = range(0, 180 - ANGLE_STEP, ANGLE_STEP);

// Identifica el modo de una foto {width, height, data: RGBA}.
// Devuelve {mode, simFrequency, confidence, ranking}; ranking va de mejor a peor.
export function identifyMode(image) {
  const f1 = plateBase(SIM_PLATE);
  const all = getTemplates();
  const coarse = samples(centralSquare(image, COARSE), COARSE);
  const ranked = all
    .map((t, i) => ({ i, ...fit(t, coarse, COARSE_ANGLES, SCALES) }))
    .sort((a, b) => b.score - a.score);
  const fine = samples(centralSquare(image, FINE), FINE);
  const refined = ranked.slice(0, TOP)
    .map(({ i, angle, scale }) => ({
      i,
      ...fit(all[i], fine, range(angle - ANGLE_STEP / 2, angle + ANGLE_STEP / 2, 1), range(scale - 0.05, scale + 0.05, 0.025)),
    }))
    .sort((a, b) => b.score - a.score);
  // los afinados van primero; el resto conserva el puntaje del barrido grueso
  const ranking = [...refined, ...ranked.slice(TOP)]
    .map(({ i, score, angle, scale }) => ({ mode: MODES[i], score, angle, scale, simFrequency: modeFrequency(MODES[i], f1) }));
  const [first, second] = ranking;
  // la correlación con figuras al azar ronda 0.1–0.2; con la figura correcta pasa de 0.6.
  // margin: qué parte de lo que le falta al segundo para ser perfecto cubre el primero.
  // Si el segundo queda muy cerca, la respuesta es dudosa y la confianza baja.
  const level = Math.min(1, Math.max(0, (first.score - 0.2) / 0.5));
  const margin = Math.min(1, Math.max(0, (first.score - second.score) / Math.max(1e-6, 1 - second.score)));
  const confidence = level * (0.5 + 0.5 * margin);
  return { mode: first.mode, simFrequency: first.simFrequency, confidence, ranking };
}
