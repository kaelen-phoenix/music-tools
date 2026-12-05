// Foto → modo: compara una imagen de una figura de Chladni con las figuras simuladas.
// Todo en el navegador (o en Node para los tests): la imagen no sale de acá.
import {
  MODES, ROUND_MODES, SIM_PLATE, SIM_ROUND_PLATE, modeField, modeFrequency, plateBase, seededRandom,
} from './chladni-core.js';

// Ancho de las líneas de arena (en unidades de u), en las imágenes sintéticas y en las plantillas.
// Con líneas finas las figuras que comparten nodos, como (1,1,+) y (0,2,−) girada 45°, se distinguen.
// En los modos altos u cambia más rápido, así que el ancho crece con el orden para que la
// línea no quede más fina que un par de píxeles. En la placa redonda u cambia como J_d(k·r)
// con r = 1 en el borde (medio lado), así que 2k/π hace de √(m²+n²).
const LINE = 0.12;
const order = (mode) => (mode.shape === 'round' ? (2 * Math.sqrt(modeFrequency(mode, 1))) / Math.PI : Math.hypot(mode.m, mode.n));
const lineWidth = (mode) => LINE * Math.max(1, order(mode) / 4);
const PLATE_TONE = 0.1; // brillo de la placa sin arena; afuera de la placa es 0

// ¿(x,y) está sobre la placa? La cuadrada ocupa [0,1]², la redonda el disco de radio 0.5.
const onPlate = (mode, x, y) => (mode.shape === 'round'
  ? (x - 0.5) * (x - 0.5) + (y - 0.5) * (y - 0.5) <= 0.25
  : x >= 0 && x <= 1 && y >= 0 && y <= 1);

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
  const w = lineWidth(mode);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const px = ((i + 0.5 - width / 2) / side) * span;
      const py = ((j + 0.5 - height / 2) / side) * span;
      const x = 0.5 + cos * px + sin * py;
      const y = 0.5 - sin * px + cos * py;
      let v = 0;
      if (onPlate(mode, x, y)) v = PLATE_TONE + (1 - PLATE_TONE) * sand(mode, x, y, w);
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

// Búsqueda en tres pasos, con plantillas que se calculan una sola vez y quedan en caché:
// 1) una firma que no cambia al girar la foto (por anillos, el módulo de los armónicos en el
//    ángulo) se compara con la de todos los modos; 2) los SHORTLIST mejores se giran y escalan
//    sobre la foto reducida a COARSE×COARSE; 3) los TOP mejores se afinan sobre FINE×FINE.
const GRID = 64; // plantilla de arena de cada modo, promediada por áreas
const RINGS = 16;
const SPOKES = 96;
const HARMONICS = 40;
const SHORTLIST = 6;
const COARSE = 32;
const FINE = 64;
const TOP = 3;
const ANGLE_STEP = 4; // grados
const SCALES = [0.8, 0.9, 1, 1.1]; // fracción de la placa que ocupa la foto (recortes de hasta 10 %)

// La figura se repite al girar 90° si m+n es par; si es impar, girada 90° da el «−»,
// que no está en el catálogo, así que hay que probar hasta 180°. La redonda con d diámetros
// se repite (salvo el signo, que no cuenta) cada 180/d grados; con d = 0 no cambia al girar.
const period = (mode) => {
  if (mode.shape === 'round') return mode.d === 0 ? ANGLE_STEP : 180 / mode.d;
  return (mode.m + mode.n) % 2 === 0 ? 90 : 180;
};

// Valor interpolado de una grilla N×N que cubre [0,1]²; 0 afuera.
function sampleGrid(t, N, x, y) {
  if (x < 0 || x > 1 || y < 0 || y > 1) return 0;
  const fx = Math.min(N - 1, Math.max(0, x * N - 0.5));
  const fy = Math.min(N - 1, Math.max(0, y * N - 0.5));
  const i = Math.min(N - 2, Math.floor(fx));
  const j = Math.min(N - 2, Math.floor(fy));
  const a = fx - i;
  const b = fy - j;
  const k = j * N + i;
  return (t[k] * (1 - a) + t[k + 1] * a) * (1 - b) + (t[k + N] * (1 - a) + t[k + N + 1] * a) * b;
}

// Centra v y lo deja con norma 1 (en el lugar).
function normalize(v) {
  let mean = 0;
  for (let k = 0; k < v.length; k++) mean += v[k];
  mean /= v.length;
  let norm = 0;
  for (let k = 0; k < v.length; k++) { v[k] -= mean; norm += v[k] * v[k]; }
  norm = Math.sqrt(norm) || 1;
  for (let k = 0; k < v.length; k++) v[k] /= norm;
  return v;
}

const dot = (a, b) => {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += a[k] * b[k];
  return s;
};

const RING_R = Array.from({ length: RINGS }, (_, i) => ((i + 0.5) / RINGS) * 0.5);
const SPOKE_COS = Array.from({ length: SPOKES }, (_, s) => Math.cos((2 * Math.PI * s) / SPOKES));
const SPOKE_SIN = Array.from({ length: SPOKES }, (_, s) => Math.sin((2 * Math.PI * s) / SPOKES));

// Firma de giro de value(x, y), con (x, y) centrados en la foto: por cada anillo, el módulo de
// sus armónicos en el ángulo (girar solo cambia la fase), pesado por √r como el área.
// Invertir la foto solo cambia signos, así que la firma tampoco cambia.
function signature(value) {
  const ring = new Float64Array(RINGS * SPOKES);
  for (let r = 0; r < RINGS; r++) {
    for (let s = 0; s < SPOKES; s++) ring[r * SPOKES + s] = value(RING_R[r] * SPOKE_COS[s], RING_R[r] * SPOKE_SIN[s]);
  }
  normalize(ring);
  const out = new Float64Array(RINGS * HARMONICS);
  for (let r = 0; r < RINGS; r++) {
    const w = Math.sqrt(RING_R[r]);
    for (let h = 0; h < HARMONICS; h++) {
      let re = 0;
      let im = 0;
      for (let s = 0; s < SPOKES; s++) {
        const k = (h * s) % SPOKES;
        re += ring[r * SPOKES + s] * SPOKE_COS[k];
        im += ring[r * SPOKES + s] * SPOKE_SIN[k];
      }
      out[r * HARMONICS + h] = w * Math.hypot(re, im);
    }
  }
  return normalize(out);
}

// Los dos catálogos juntos: primero los cuadrados, después los redondos.
const CATALOG = [...MODES, ...ROUND_MODES];

let templates = null;
function getTemplates() {
  if (templates) return templates;
  templates = CATALOG.map((mode) => {
    // arena promediada en 2×2 puntos por celda, para que las líneas finas no se pierdan.
    // Lleva el tono de la placa, como las fotos: el borde de la placa separa figuras que solo
    // se distinguen por su forma, como (0,2,−) y ○(2,0) (las dos son una X).
    const w = lineWidth(mode);
    const grid = new Float32Array(GRID * GRID);
    for (let j = 0; j < GRID; j++) {
      for (let i = 0; i < GRID; i++) {
        let s = 0;
        for (let b = 0; b < 2; b++) {
          for (let a = 0; a < 2; a++) {
            const x = (i + (a + 0.5) / 2) / GRID;
            const y = (j + (b + 0.5) / 2) / GRID;
            if (onPlate(mode, x, y)) s += PLATE_TONE + (1 - PLATE_TONE) * sand(mode, x, y, w);
          }
        }
        grid[j * GRID + i] = s / 4;
      }
    }
    const signatures = SCALES.map((scale) => signature((x, y) => sampleGrid(grid, GRID, 0.5 + scale * x, 0.5 + scale * y)));
    return { mode, w, grid, signatures };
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
  const px = new Float64Array(N * N);
  const py = new Float64Array(N * N);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      px[j * N + i] = (i + 0.5) / N - 0.5;
      py[j * N + i] = (j + 0.5) / N - 0.5;
    }
  }
  return { px, py, v: normalize(Float64Array.from(gray)) };
}

// Correlación (Pearson) entre la foto y la plantilla value(x, y) girada angle grados y escalada.
function correlate(value, s, angle, scale) {
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad) * scale;
  const sn = Math.sin(rad) * scale;
  const { px, py, v } = s;
  let sumT = 0;
  let sumT2 = 0;
  let sumVT = 0;
  for (let k = 0; k < v.length; k++) {
    const tv = value(0.5 + c * px[k] + sn * py[k], 0.5 - sn * px[k] + c * py[k]);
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
function fit(value, s, angles, scales) {
  let best = { score: -Infinity, angle: 0, scale: 1 };
  for (const angle of angles) {
    for (const scale of scales) {
      const score = Math.abs(correlate(value, s, angle, scale));
      if (score > best.score) best = { score, angle, scale };
    }
  }
  return best;
}

const range = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const byScore = (a, b) => b.score - a.score;

// Puntaje (|Pearson|) → parecido en [0,1]. Con figuras al azar la correlación ronda 0.1–0.25;
// con la figura correcta pasa de 0.6 (limpia) o 0.4 (girada, con ruido y recortada).
const FLOOR = 0.25;
const similarityOf = (score) => Math.min(1, Math.max(0, (score - FLOOR) / 0.45));

// Umbral de recognized, calibrado con los tests: las figuras limpias de los dos catálogos
// dan parecido ≥ 0.7 y confianza ≥ 0.6; el ruido y una chakana (escalones rectos que una
// placa no produce) quedan con puntaje ≤ ~0.3, o sea parecido y confianza muy por debajo de 0.3.
const RECOGNIZED = 0.3;

const simFrequencyOf = (mode) => modeFrequency(mode, mode.shape === 'round'
  ? plateBase(SIM_ROUND_PLATE, 'round')
  : plateBase(SIM_PLATE));

// Identifica el modo de una foto {width, height, data: RGBA} entre los modos de la placa
// cuadrada y de la redonda. Devuelve {mode, simFrequency, confidence, recognized, matches,
// ranking}: matches son las 3 figuras más parecidas {mode, simFrequency, similarity} y
// ranking tiene todos los modos de los dos catálogos, de mejor a peor.
export function identifyMode(image) {
  const all = getTemplates();
  const gray = centralSquare(image, GRID);
  const sig = signature((x, y) => sampleGrid(gray, GRID, 0.5 + x, 0.5 + y));
  const bySignature = all
    .map((t, i) => ({ i, score: Math.max(...t.signatures.map((ts) => dot(sig, ts))), angle: 0, scale: 1 }))
    .sort(byScore);
  const coarse = samples(centralSquare(image, COARSE), COARSE);
  const shortlist = bySignature.slice(0, SHORTLIST)
    .map(({ i }) => ({
      i,
      ...fit((x, y) => sampleGrid(all[i].grid, GRID, x, y), coarse, range(0, period(CATALOG[i]) - ANGLE_STEP, ANGLE_STEP), SCALES),
    }))
    .sort(byScore);
  const fine = samples(centralSquare(image, FINE), FINE);
  const refined = shortlist.slice(0, TOP)
    .map(({ i, angle, scale }) => {
      const { mode, w } = all[i];
      const value = (x, y) => (onPlate(mode, x, y) ? PLATE_TONE + (1 - PLATE_TONE) * sand(mode, x, y, w) : 0);
      return { i, ...fit(value, fine, range(angle - 2, angle + 2, 1), range(scale - 0.05, scale + 0.05, 0.05)) };
    })
    .sort(byScore);
  // los afinados van primero; el resto conserva el puntaje del paso anterior
  const ranking = [...refined, ...shortlist.slice(TOP), ...bySignature.slice(SHORTLIST)]
    .map(({ i, score, angle, scale }) => ({ mode: CATALOG[i], score, angle, scale, simFrequency: simFrequencyOf(CATALOG[i]) }));
  const [first, second] = ranking;
  // margin: qué parte de lo que le falta al segundo para ser perfecto cubre el primero.
  // Si el segundo queda muy cerca, la respuesta es dudosa y la confianza baja.
  const level = similarityOf(first.score);
  const margin = Math.min(1, Math.max(0, (first.score - second.score) / Math.max(1e-6, 1 - second.score)));
  const confidence = level * (0.5 + 0.5 * margin);
  const recognized = level >= RECOGNIZED;
  const matches = ranking.slice(0, 3)
    .map(({ mode, simFrequency, score }) => ({ mode, simFrequency, similarity: similarityOf(score) }));
  return { mode: first.mode, simFrequency: first.simFrequency, confidence, recognized, matches, ranking };
}
