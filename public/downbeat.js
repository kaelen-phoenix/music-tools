// Dónde cae "el 1" en salsa (sin dependencias, navegador y Node para tests).
//
// No se usa el acento de graves: el bajo tumbao anticipa y evita el 1. Se
// acumula la energía de ataques de tres bandas (bajo, conga abierta,
// campana/clave) en las 16 posiciones (medios conteos) del ciclo de 8 conteos
// y se correlaciona con plantillas de la salsa para las 8 rotaciones.
//  - conga, bajo y campana se repiten cada 4 conteos: deciden el 1 módulo 4;
//  - la clave (3-2) distingue el 1 del 5, sólo si su confianza alcanza.

const POSITIONS = 16;

/** Posición (0..15) de un conteo 1..8, más medio conteo si half. */
const pos = (count, half = false) => (count - 1) * 2 + (half ? 1 : 0);
const template = (...ps) => {
  const t = new Float64Array(POSITIONS);
  for (const p of ps) t[p] = 1;
  return t;
};

/** Plantillas relativas al 1 (posición 0 = el 1). */
export const TEMPLATES = {
  conga: template(pos(4), pos(4, true), pos(8), pos(8, true)), // tono abierto en 4, 4½, 8, 8½
  bell: template(pos(1), pos(3), pos(5), pos(7)), // campana en 1, 3, 5, 7
  bass: template(pos(2, true), pos(4), pos(6, true), pos(8)), // tumbao en 2½, 4, 6½, 8
  clave: template(pos(1), pos(2, true), pos(4), pos(6), pos(7)), // clave 3-2
};

export const CLAVE_MIN = 0.35; // confianza mínima de la clave para decidir entre 1 y 5
export const ONE_CONFIRM = 3; // actualizaciones iguales seguidas para cambiar el 1 automático

const BANDS = ['bass', 'conga', 'bell'];

const lowerBound = (arr, x) => {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
};

/**
 * Acumula, por banda, el pico de flux cerca de cada conteo emitido y de su
 * mitad, en la posición (idx mod 8)·2 (+1 a mitad de conteo) del ciclo.
 * hist: { t, bass, conga, bell } (el BeatTracker), counts: [{ t, idx }],
 * C: duración de un conteo en s. Devuelve { bass, conga, bell } (promedios
 * por posición, Float64Array(16)) o null si alguna posición tiene < 2 muestras.
 */
export function accumulate(hist, counts, C) {
  const { t } = hist;
  if (!t.length || !(C > 0)) return null;
  const tol = Math.min(0.04, C / 6);
  const sums = Object.fromEntries(BANDS.map((b) => [b, new Float64Array(POSITIONS)]));
  const n = new Float64Array(POSITIONS);
  const t0 = t[0] + tol, t1 = t[t.length - 1] - tol;
  for (const c of counts) {
    const base = (((c.idx % 8) + 8) % 8) * 2;
    for (const [at, p] of [[c.t, base], [c.t + C / 2, base + 1]]) {
      if (at < t0 || at > t1) continue;
      const from = lowerBound(t, at - tol);
      for (const b of BANDS) {
        const v = hist[b];
        let pk = 0;
        for (let i = from; i < t.length && t[i] <= at + tol; i++) pk = Math.max(pk, v[i]);
        sums[b][p] += pk;
      }
      n[p]++;
    }
  }
  if (n.some((k) => k < 2)) return null;
  for (const b of BANDS) for (let p = 0; p < POSITIONS; p++) sums[b][p] /= n[p];
  return sums;
}

/** Correlación (Pearson) de acc con la plantilla tpl con el 1 en el conteo idx ≡ r. */
function corr(acc, tpl, r) {
  let ma = 0, mt = 0;
  for (let p = 0; p < POSITIONS; p++) { ma += acc[p]; mt += tpl[p]; }
  ma /= POSITIONS; mt /= POSITIONS;
  let sat = 0, saa = 0, stt = 0;
  for (let q = 0; q < POSITIONS; q++) {
    const a = acc[(q + 2 * r) % POSITIONS] - ma, b = tpl[q] - mt;
    sat += a * b; saa += a * a; stt += b * b;
  }
  return saa > 1e-18 ? sat / Math.sqrt(saa * stt) : null;
}

/**
 * Ubica el 1 (función pura). acc: salida de accumulate(). Devuelve
 * { one, conf, claveConf } o null: one (0..7) es el resto mod 8 del idx del
 * conteo que es el 1; conf (0..1) qué tan clara es la ubicación módulo 4;
 * claveConf (0..1) qué tan clara es la clave. Si claveConf < CLAVE_MIN, one es
 * el 1 o el 5 indistintamente (one < 4) y quien llama elige el más cercano.
 */
export function findOne(acc) {
  if (!acc) return null;
  // módulo 4: conga, bajo y campana (las tres se repiten cada 4 conteos)
  const score = [0, 1, 2, 3].map((r) => {
    const cs = [corr(acc.conga, TEMPLATES.conga, r), corr(acc.bass, TEMPLATES.bass, r), corr(acc.bell, TEMPLATES.bell, r)].filter((c) => c != null);
    return cs.length ? cs.reduce((a, b) => a + b, 0) / cs.length : null;
  });
  if (score[0] == null) return null;
  const order = [0, 1, 2, 3].sort((a, b) => score[b] - score[a]);
  const [best, second] = [score[order[0]], score[order[1]]];
  const conf = Math.max(0, Math.min(1, (best - second) / Math.max(1e-9, 1 - second)));
  // 1 o 5: la clave 3-2 en un caso es la 2-3 en el otro (media vuelta)
  const r = order[0];
  const c1 = corr(acc.bell, TEMPLATES.clave, r) ?? 0;
  const c5 = corr(acc.bell, TEMPLATES.clave, r + 4) ?? 0;
  // con la clave exacta la diferencia es ~1.45; sin clave (campana sola) es 0
  const claveConf = Math.max(0, Math.min(1, Math.abs(c1 - c5) / 1.45 * Math.max(0, Math.max(c1, c5))));
  const one = claveConf >= CLAVE_MIN && c5 > c1 ? r + 4 : r;
  return { one, conf, claveConf };
}

const dist8 = (a, b) => { const d = (((a - b) % 8) + 8) % 8; return Math.min(d, 8 - d); };

/**
 * Confirma el 1 automático: state { offset, pending, n }. found = findOne().
 * Sin clave clara elige entre one y one + 4 el más cercano al actual (no salta
 * 1↔5 sin motivo). El cambio se confirma tras ONE_CONFIRM resultados iguales
 * seguidos. Devuelve el state nuevo.
 */
export function confirmOne(state, found, minConf = 0.2) {
  if (!found || found.conf < minConf) return state;
  const cand = found.claveConf >= CLAVE_MIN
    ? found.one
    : [found.one % 4, (found.one % 4) + 4].sort((a, b) => dist8(a, state.offset) - dist8(b, state.offset))[0];
  if (cand === state.offset) return { ...state, pending: null, n: 0 };
  const n = state.pending === cand ? state.n + 1 : 1;
  if (n >= ONE_CONFIRM) return { offset: cand, pending: null, n: 0 };
  return { ...state, pending: cand, n };
}

/**
 * Número (1..8) del conteo idx. state { offset, next }: next es un 1 confirmado
 * que todavía no se aplicó; se aplica cuando llega el conteo que es su 1, así
 * el próximo número mostrado es 1 y fuera de eso la secuencia no salta ni
 * vuelve atrás. Devuelve { n, state }.
 */
export function numberCount(state, idx) {
  const mod8 = (x) => ((x % 8) + 8) % 8;
  const st = state.next != null && mod8(idx) === state.next ? { offset: state.next, next: null } : state;
  return { n: mod8(idx - st.offset) + 1, state: st };
}

/** Conteos resaltados (y con otro clic): 1 y 5 bailando On1, 2 y 6 On2. */
export function accentOf(n, mode = 'on1') {
  return mode === 'on2' ? n === 2 || n === 6 : n === 1 || n === 5;
}
