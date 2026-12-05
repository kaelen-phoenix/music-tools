// Seguimiento de tempo y fase a partir del onset envelope (sin dependencias,
// funciona igual en el navegador y en Node para tests).
//
//  1. Tempo: autocorrelación del envelope de los últimos ~8 s (con armónicos),
//     ACUMULADA desde que empezó el tema: al principio se mueve rápido y
//     cada vez se afina más. Dentro de un tema el tempo no se recalcula de cero.
//  2. Fase: filtro "comb" — qué desplazamiento alinea mejor un tren de pulsos
//     con ese período sobre los ataques recientes. Se corrige entera en el
//     próximo tiempo sin emitir (un desfase grande, después de confirmarlo
//     durante un tiempo), sin repetir ni saltear números.
//     La fase se afina por debajo de un frame y se compensa la demora de la
//     ventana de análisis y del micrófono (opción `latency`).
//  3. Reloj: sigue contando en cortes/breaks del tema (no se pierde el conteo);
//     sin un pulso claro reciente queda en "pausa de escucha" y no se corrige.
//     Sólo se vuelve a calcular con un tema nuevo: silencio de 2 s, resetSong(),
//     o un tempo distinto claro durante ~8 s seguidos.
//  4. Conteos: la estimación sigue en el pulso (blanca, más estable); la
//     salsa se cuenta en corcheas, así que cada pulso son `countFactor`
//     conteos (el pulso y los intermedios equiespaciados): emitCounts().
//     Un árbitro de octava elige countFactor (1, 2 o 4) por el contraste de
//     onsets en la grilla de conteos contra la mitad de cada conteo.
//  5. "El 1": heurística sobre los acentos de graves en cada posición del
//     compás (experimental; el usuario puede fijarlo con "Marcar el 1").

const lowerBound = (arr, x) => {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
};

/** Índice (fraccionario, por interpolación parabólica) del máximo de arr. */
const peak = (arr) => {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
  if (best > 0 && best < arr.length - 1) {
    const a = arr[best - 1], b = arr[best], c = arr[best + 1];
    const den = a - 2 * b + c;
    if (den < 0) return best + (0.5 * (a - c)) / den;
  }
  return best;
};

/** Como peak(), pero buscando sólo entre los índices lo..hi. */
const peakIn = (arr, lo, hi) => {
  const a = Math.max(0, Math.floor(lo)), b = Math.min(arr.length - 1, Math.ceil(hi));
  return a + peak(arr.subarray(a, b + 1));
};

export const FACTOR_MARGIN = 0.15; // el candidato tiene que superar al actual por 15 %
export const FACTOR_CONFIRM = 4; // ... durante tantas actualizaciones seguidas (~1 s)

/**
 * Árbitro de octava (puro): scores = { 1, 2, 4 } puntaje on − off de cada
 * nivel de conteo, current el countFactor actual, midOnsets si hay onsets
 * reales a mitad de pulso (sin ellos un factor ≥ 2 no se adopta ni se
 * mantiene), cand el candidato en confirmación { factor, n } (o null).
 * Devuelve { factor, cand }.
 */
export function chooseCountFactor(scores, current, midOnsets, cand = null) {
  const allowed = [1, 2, 4].filter((f) => f === 1 || midOnsets);
  let best = allowed[0];
  for (const f of allowed) if (scores[f] > scores[best]) best = f;
  const ok = allowed.includes(current);
  const cur = scores[current];
  const clear = best !== current && (!ok || scores[best] - cur >= FACTOR_MARGIN * Math.abs(cur));
  if (!clear) return { factor: current, cand: null };
  const n = cand && cand.factor === best ? cand.n + 1 : 1;
  if (n >= FACTOR_CONFIRM) return { factor: best, cand: null };
  return { factor: current, cand: { factor: best, n } };
}

export class BeatTracker {
  static DEFAULTS = {
    minBpm: 60,
    maxBpm: 200,
    preferBpm: 100, // centro de la preferencia: convención de software de DJ (salsa ≈ 90–110)
    priorOctaves: 0.5, // qué tan fuerte es esa preferencia (menos = más fuerte)
    harmonics: [1, 0.5, 0.25], // peso del pulso y de sus múltiplos 2x y 4x
    subdivision: 1, // bonus si el pulso tiene su subdivisión (el doble) marcada
    windowSec: 8,
    latency: 0, // s: demora del audio de entrada (micrófono) a compensar
  };

  constructor(opts = {}) {
    const { frameDur, minBpm, maxBpm, preferBpm, priorOctaves, harmonics, subdivision, windowSec, latency = 0 } = { ...BeatTracker.DEFAULTS, ...opts };
    this.subdivision = subdivision;
    this.frameDur = frameDur;
    this.preferBpm = preferBpm;
    this.priorOctaves = priorOctaves;
    this.harmonics = harmonics;
    this.minBpm = minBpm;
    this.maxBpm = maxBpm;
    this.windowSec = windowSec;
    this.t = [];
    this.flux = [];
    this.low = [];
    this.rms = [];
    this.bass = []; // flux por banda: bajo, conga abierta, campana/clave
    this.conga = [];
    this.bell = [];
    this.minConf = 0.08;
    this.trustConf = 0.25; // confianza mínima para que una estimación corrija el reloj
    this.silenceRms = 0.002; // piso absoluto de silencio
    this.silenceRel = 0.08; // silencio = menos del 8 % del volumen típico del tema
    this.silenceSec = 2; // silencio que se toma como "terminó el tema"
    this.songLevel = 0; // volumen típico (promedio lento), para el umbral relativo
    // el pico del flux de un golpe cae un poco antes del golpe (la ventana de
    // 2048 muestras ya lo "ve" antes de que llegue a su centro): se compensa
    // (calibrado con la señal sintética: ~0.6 de un salto de 512 muestras)
    this.analysisDelay = 0.6 * frameDur;
    this.latency = latency; // s: demora de entrada (micrófono), se resta a cada frame
    this.phaseDeadZone = 0.008; // s: errores de fase menores se ignoran (evita temblequeo)
    this.pauseWindow = 1.5; // s de audio reciente para saber si el pulso sigue claro
    this.pauseContrast = 2.5; // ataque en los tiempos / flux medio mínimo de un pulso claro
    this.pauseStrength = 0.2; // ... y al menos esta fracción del ataque típico del tema
    this.midOnsetRatio = 0.25; // golpes a mitad de pulso: al menos esta fracción del ataque en el pulso
    this.resumeUpdates = 2; // actualizaciones claras seguidas para salir de la pausa
    this.coastUpdates = 40; // ~10 s sin pulso claro antes de soltar el conteo
    this.tgMemory = 160; // memoria del tempo acumulado (~40 s de análisis)
    this.settleUpdates = 40; // ~10 s afinando libremente; después el tempo queda fijo
    this.songChangeUpdates = 80; // ~20 s de otro tempo claro = otro tema
    this.resetSong();
  }

  /** Olvida el tempo acumulado: empieza un tema nuevo desde el tiempo `from`. */
  resetSong(from = this.t[this.t.length - 1] ?? null) {
    // { period, next, index, age, last, lastCount, countIndex, sub }: lastCount
    // es el último conteo emitido y sub cuántos intermedios se emitieron desde last
    this.clock = null;
    this.tempogram = null;
    this.tgCount = 0;
    this.songStart = from;
    this.disagree = 0;
    this.lowConf = 0;
    this.silentFor = 0;
    this.phaseCand = null; // desfase grande en observación: { err, since }
    this.autoPeriod = null;
    this.trackLag = null; // tempo del tema (en frames), fijo una vez afinado
    this.rethink = 0;
    this.relock = false;
    this.beatObs = []; // tiempos de beat observados, para afinar el BPM con decimales
    this.precise = false;
    this.paused = false; // pausa de escucha: sin pulso claro reciente, cuenta sin corregir
    this.clearFor = 0;
    this.pulseRef = null; // ataque típico en los tiempos del tema (promedio lento)
    this.countFactor = 2; // conteos por pulso (8 conteos = 2 compases = un ciclo de clave)
    this.nextFactor = null; // countFactor elegido, se aplica en el próximo pulso
    this.factorCand = null; // árbitro de octava: candidato en confirmación
    this.factorScores = null;
  }

  /**
   * Cambio de fuente de audio (micrófono ↔ audio del dispositivo) sin reiniciar
   * el conteo: se conservan el reloj, el tempo acumulado y los beats observados.
   * Se vacía el historial (otra demora, otro nivel: no se mezclan fuentes ni
   * quedan tiempos no monótonos) y se queda en pausa de escucha, contando con el
   * último tempo, hasta que la fuente nueva muestre un pulso claro y se realinee.
   */
  changeSource({ latency = 0 } = {}) {
    this.latency = latency;
    this.t = [];
    this.flux = [];
    this.low = [];
    this.rms = [];
    this.bass = [];
    this.conga = [];
    this.bell = [];
    this.songLevel = 0;
    this.pulseRef = null;
    this.silentFor = 0;
    this.lowConf = 0;
    this.phaseCand = null;
    this.factorCand = null;
    this.paused = true;
    this.clearFor = 0;
  }

  setRange(minBpm, maxBpm) {
    this.minBpm = minBpm;
    this.maxBpm = maxBpm;
    this.resetSong(null); // con otro rango sirve todo el audio ya escuchado
  }

  /** Cuánto se afinó el tempo de este tema (0..1). */
  settled() {
    return Math.min(1, this.tgCount / 40);
  }

  push({ t, flux, low, rms, bass = 0, conga = 0, bell = 0 }) {
    // el audio llegó `latency` tarde: el golpe sonó antes de lo que dice el frame
    this.t.push(t - this.latency);
    this.flux.push(flux);
    this.low.push(low);
    this.rms.push(rms);
    this.bass.push(bass);
    this.conga.push(conga);
    this.bell.push(bell);
    const max = Math.ceil((this.windowSec * 2) / this.frameDur);
    if (this.t.length > max * 1.5) {
      const cut = this.t.length - max;
      this.t.splice(0, cut);
      this.flux.splice(0, cut);
      this.low.splice(0, cut);
      this.rms.splice(0, cut);
      this.bass.splice(0, cut);
      this.conga.splice(0, cut);
      this.bell.splice(0, cut);
    }
  }

  /** Nivel de señal de los últimos ~0.5 s (para detectar silencio). */
  level() {
    const n = Math.min(this.rms.length, Math.round(0.5 / this.frameDur));
    if (!n) return 0;
    let s = 0;
    for (let i = this.rms.length - n; i < this.rms.length; i++) s += this.rms[i];
    return s / n;
  }

  /**
   * Qué tan marcado está el pulso AHORA: ataque promedio (flux menos la media
   * de la ventana) cerca de los tiempos del reloj de los últimos ~1.5 s, y su
   * contraste contra esa media. null si todavía no alcanza el audio.
   */
  recentPulse() {
    const c = this.clock;
    const n = this.t.length;
    if (!c || n < 2) return null;
    const tLast = this.t[n - 1];
    const from = lowerBound(this.t, tLast - this.pauseWindow);
    let mean = 0;
    for (let i = from; i < n; i++) mean += this.flux[i];
    mean /= Math.max(1, n - from);
    // tolerante a un corrimiento de hasta ¼ de tiempo (el que el reloj todavía
    // tiene que corregir): el mejor de varios desplazamientos de la grilla
    const tol = 0.08 * c.period;
    let strength = -Infinity;
    for (const o of [-0.25, -0.125, 0, 0.125, 0.25]) {
      let s = 0, k = 0;
      let b = c.next + o * c.period;
      b -= Math.ceil((b - (tLast - tol)) / c.period) * c.period;
      for (; b - tol >= this.t[from]; b -= c.period) {
        let pk = 0;
        for (let i = lowerBound(this.t, b - tol); i < n && this.t[i] <= b + tol; i++) pk = Math.max(pk, this.flux[i]);
        s += pk - mean;
        k++;
      }
      if (k) strength = Math.max(strength, s / k);
    }
    if (strength === -Infinity) return null;
    return { strength, contrast: strength / (mean + 1e-9) };
  }

  /**
   * Ataque promedio (pico de flux menos la media de la ventana) en la grilla
   * clock.next + offset − k·step de los últimos `win` s. null si no alcanza.
   */
  gridEnergy(offset, step, tol, win) {
    const c = this.clock;
    const n = this.t.length;
    if (!c || n < 2) return null;
    const tLast = this.t[n - 1];
    let from = lowerBound(this.t, tLast - win);
    if (this.songStart != null) from = Math.max(from, lowerBound(this.t, this.songStart));
    if (from >= n - 1) return null;
    let mean = 0;
    for (let i = from; i < n; i++) mean += this.flux[i];
    mean /= n - from;
    let s = 0, k = 0;
    let b = c.next + offset;
    b -= Math.ceil((b - (tLast - tol)) / step) * step;
    for (; b - tol >= this.t[from]; b -= step) {
      let pk = 0;
      for (let i = lowerBound(this.t, b - tol); i < n && this.t[i] <= b + tol; i++) pk = Math.max(pk, this.flux[i]);
      s += pk - mean;
      k++;
    }
    return k >= 4 ? s / k : null;
  }

  /**
   * Árbitro de octava: puntaje de cada nivel de conteo (countFactor 1, 2, 4)
   * = ataque en la grilla de conteos − ataque a mitad de cada conteo, y
   * validación de que a mitad de pulso hay golpes reales (conga, campana).
   * Sólo con el reloj en fase y un pulso claro; el cambio se aplica en el
   * próximo pulso (emitCounts) para no romper la secuencia de conteos.
   */
  updateCountFactor(est) {
    const c = this.clock;
    // con la fase todavía buscándose (o un desfase grande en observación) la
    // grilla puede estar medio pulso corrida y los puntajes se invierten
    const settling = this.tgCount < this.settleUpdates / 2 || this.phaseCand;
    if (!c || this.paused || !est || est.conf < this.trustConf || c.age < 4 || settling) { this.factorCand = null; return; }
    const P = c.period;
    const tol = P / 20;
    const win = 6;
    const scores = {};
    for (const F of [1, 2, 4]) {
      const on = this.gridEnergy(0, P / F, tol, win);
      const off = this.gridEnergy(P / F / 2, P / F, tol, win);
      if (on == null || off == null) { this.factorCand = null; return; }
      scores[F] = on - off;
    }
    const pulse = this.gridEnergy(0, P, tol, win);
    const mid = this.gridEnergy(P / 2, P, tol, win);
    const midOnsets = pulse > 0 && mid >= this.midOnsetRatio * pulse;
    this.factorScores = { ...scores, midOnsets };
    const current = this.nextFactor ?? this.countFactor;
    const r = chooseCountFactor(scores, current, midOnsets, this.factorCand);
    this.factorCand = r.cand;
    if (r.factor !== current) this.nextFactor = r.factor;
  }

  /** Envelope de onsets: flux menos su media local, rectificado y sin media. */
  envelope(L) {
    const n = this.flux.length;
    const start = n - L;
    const half = Math.max(1, Math.round(0.08 / this.frameDur));
    const env = new Float32Array(L);
    // media móvil con suma acumulada
    const cum = new Float64Array(L + 1);
    for (let i = 0; i < L; i++) cum[i + 1] = cum[i] + this.flux[start + i];
    for (let i = 0; i < L; i++) {
      const a = Math.max(0, i - half);
      const b = Math.min(L, i + half + 1);
      const mean = (cum[b] - cum[a]) / (b - a);
      env[i] = Math.max(0, this.flux[start + i] - mean);
    }
    let m = 0;
    for (let i = 0; i < L; i++) m += env[i];
    m /= L;
    for (let i = 0; i < L; i++) env[i] -= m;
    return env;
  }

  /** Estima { bpm, period, lastBeat, conf, instPeriod } (tempo acumulado del tema). */
  estimate() {
    const fps = 1 / this.frameDur;
    const n = this.flux.length;
    let L = Math.min(n, Math.round(this.windowSec * fps));
    if (this.songStart != null) L = Math.min(L, n - lowerBound(this.t, this.songStart));
    if (L < 3 * fps) return null;
    const env = this.envelope(L);

    const minLag = Math.ceil((60 * fps) / this.maxBpm);
    const maxLag = Math.ceil((60 * fps) / this.minBpm);
    const acLen = Math.min(L - 1, 4 * maxLag + 2);
    const ac = new Float32Array(acLen + 1);
    for (let lag = 0; lag <= acLen; lag++) {
      let s = 0;
      for (let i = lag; i < L; i++) s += env[i] * env[i - lag];
      ac[lag] = s / (L - lag);
    }
    if (ac[0] <= 1e-9) return null;

    const at = (x) => (x <= acLen ? ac[x] : 0);
    // el pulso y sus múltiplos (2x, 4x): un pulso real se repite a lo largo del compás
    const [h1, h2, h4] = this.harmonics;
    const atF = (x) => { const i = Math.floor(x), f = x - i; return (1 - f) * at(i) + f * at(i + 1); };
    // + subdivisión: el pulso real tiene corcheas marcadas en el medio; un ritmo
    // cruzado (p. ej. 4:3, típico de la percusión latina) no
    const score = (lag) => h1 * at(lag) + h2 * at(2 * lag) + h4 * at(4 * lag) + this.subdivision * atF(lag / 2);

    // puntaje de esta ventana, normalizado (partes fuertes y suaves pesan igual)
    const nl = maxLag - minLag + 1;
    const sc = new Float32Array(nl);
    for (let i = 0; i < nl; i++) sc[i] = Math.max(0, score(minLag + i) / ac[0]);

    // acumulado del tema: promedio con peso 1/n (rápido al principio, después
    // cada vez más firme), con memoria máxima tgMemory
    if (!this.tempogram || this.tempogram.length !== nl) {
      this.tempogram = new Float32Array(nl);
      this.tgCount = 0;
    }
    this.tgCount = Math.min(this.tgCount + 1, this.tgMemory);
    const g = 1 / this.tgCount;
    for (let i = 0; i < nl; i++) this.tempogram[i] += g * (sc[i] - this.tempogram[i]);

    // preferencia suave por tempos habituales: resuelve mitad/doble sin prohibir nada
    const fpm = 60 * fps;
    const prior = (i) => Math.exp(-0.5 * (Math.log2(fpm / (minLag + i) / this.preferBpm) / this.priorOctaves) ** 2);
    const pick = this.tempogram.map((v, i) => v * prior(i));

    // los primeros ~10 s el tempo se afina libremente; después queda FIJO para
    // el tema: sólo se sigue dentro de ±4 % y nunca salta a otro candidato
    const globalLagF = minLag + peak(pick);
    let autoLagF = globalLagF;
    if (this.trackLag != null && this.tgCount >= this.settleUpdates) {
      autoLagF = minLag + peakIn(this.tempogram, this.trackLag * 0.96 - minLag, this.trackLag * 1.04 - minLag);
      // ¿se fijó mal? sólo se corrige si otro tempo es claramente más fuerte
      // (×1.25) durante ~15 s seguidos; si no, se mantiene el del tema
      const atPick = (lag) => pick[Math.max(0, Math.min(nl - 1, Math.round(lag - minLag)))];
      const otherTempo = Math.abs(globalLagF / autoLagF - 1) > 0.04;
      if (otherTempo && atPick(globalLagF) > 1.25 * atPick(autoLagF)) {
        if (++this.rethink >= 60) {
          autoLagF = globalLagF;
          this.rethink = 0;
          this.relock = true; // el reloj vuelve a enganchar con el tempo corregido
        }
      } else {
        this.rethink = Math.max(0, this.rethink - 2);
      }
    }
    this.trackLag = autoLagF;
    this.autoPeriod = autoLagF * this.frameDur;
    const lagF = autoLagF;
    // lo que sugiere sólo esta ventana (para notar un tema nuevo sin silencio)
    const instLagF = minLag + peak(sc.map((v, i) => v * prior(i)));
    const conf = Math.max(0, at(Math.round(lagF)) / ac[0]);

    // fase: peine de pulsos con período lagF anclado al final de la ventana
    const P = lagF;
    let bestPhi = 0;
    let bestPhiS = -Infinity;
    for (let phi = 0; phi < Math.ceil(P); phi++) {
      let s = 0;
      let w = 1;
      for (let k = 0; ; k++) {
        const idx = Math.round(L - 1 - phi - k * P);
        if (idx < 1) break;
        s += w * Math.max(env[idx - 1], env[idx], idx + 1 < L ? env[idx + 1] : -Infinity);
        w *= 0.85;
      }
      if (s > bestPhiS) { bestPhiS = s; bestPhi = phi; }
    }
    const period = lagF * this.frameDur;
    const lastBeat = this.t[n - 1] - this.refinePhase(env, P, bestPhi) * this.frameDur + this.analysisDelay;
    const instConf = Math.max(0, at(Math.round(instLagF)) / ac[0]);
    return { bpm: 60 / period, period, lastBeat, conf, instPeriod: instLagF * this.frameDur, instConf, autoPeriod: this.autoPeriod };
  }

  /**
   * Afina la fase del peine (en frames desde el final de la ventana, con
   * decimales): busca el pico de cada diente cerca de donde lo puso el peine y
   * ajusta una recta (pesos 0.85^k) a esas posiciones. Así un período apenas
   * corrido no arrastra el último tiempo hacia los viejos, y no queda
   * redondeado a un frame entero.
   */
  refinePhase(env, P, phi) {
    const L = env.length;
    let sw = 0, sk = 0, sx = 0, skk = 0, skx = 0;
    let w = 1;
    for (let k = 0; ; k++, w *= 0.85) {
      const c = Math.round(L - 1 - phi - k * P);
      if (c < 4) break;
      let j = c;
      for (let i = Math.max(1, c - 3); i <= Math.min(L - 2, c + 3); i++) if (env[i] > env[j]) j = i;
      if (j < 1 || j > L - 2 || env[j] <= 0) continue;
      const a = env[j - 1], b = env[j], d = env[j + 1];
      const den = a - 2 * b + d;
      const x = L - 1 - (den < 0 ? j + (0.5 * (a - d)) / den : j); // frames antes del final
      const ww = w * b;
      sw += ww; sk += ww * k; sx += ww * x; skk += ww * k * k; skx += ww * k * x;
    }
    const det = sw * skk - sk * sk;
    if (!(sw > 0) || det <= 1e-9 * sw * sw) return phi;
    const x0 = (sx * skk - sk * skx) / det; // la recta en k = 0: el último tiempo
    return Math.abs(x0 - phi) <= 3 ? x0 : phi;
  }

  /**
   * Un paso de análisis (llamar ~4 veces por segundo).
   * Devuelve { event: 'lock' | 'lost' | null, est, silent, paused }.
   */
  step(now, dt = 0.25) {
    const lvl = this.level();
    if (lvl < Math.max(this.silenceRms, this.silenceRel * this.songLevel)) {
      this.silentFor += dt;
      if (this.silentFor >= this.silenceSec && (this.clock || this.tempogram)) {
        this.resetSong();
        return { event: 'lost', est: null, silent: true, paused: false };
      }
      return { event: null, est: null, silent: true, paused: this.paused };
    }
    this.silentFor = 0;
    this.songLevel = this.songLevel ? 0.98 * this.songLevel + 0.02 * lvl : lvl;
    const est = this.estimate();
    this.updatePause();
    const event = this.updateClock(est, now);
    this.updateCountFactor(est);
    return { event, est, silent: false, paused: this.paused };
  }

  /**
   * Pausa de escucha: si en el audio reciente no hay ataques claros en los
   * tiempos del reloj (break, sólo voces, ruido), se sigue contando parejo sin
   * corregir. No alcanza con est.conf: mira 8 s y todavía tiene la música de antes.
   */
  updatePause() {
    // recién cambiada la fuente todavía no hay audio suficiente para decidir
    const n = this.t.length;
    if (this.clock && this.paused && (n < 2 || this.t[n - 1] - this.t[0] < this.pauseWindow)) { this.clearFor = 0; return; }
    const p = this.clock ? this.recentPulse() : null;
    if (!p) { this.paused = false; this.clearFor = 0; return; }
    const clear = p.contrast >= this.pauseContrast && (this.pulseRef == null || p.strength >= this.pauseStrength * this.pulseRef);
    if (!clear) {
      this.paused = true;
      this.clearFor = 0;
      return;
    }
    this.pulseRef = this.pulseRef == null ? p.strength : 0.95 * this.pulseRef + 0.05 * p.strength;
    if (this.paused && ++this.clearFor >= this.resumeUpdates) this.paused = false;
  }

  /**
   * Actualiza el reloj de tiempos con una estimación.
   * Devuelve 'lock' cuando arranca/reinicia el conteo, 'lost' si lo pierde.
   */
  updateClock(est, now) {
    if (est && this.tgCount >= this.settleUpdates) {
      // ¿empezó otro tema sin silencio en el medio? Sólo si durante ~20 s se oye
      // claramente otro tempo que no sea mitad/doble/3:2/4:3 del actual (esas
      // relaciones aparecen solas dentro de un mismo tema: secciones, síncopas)
      const r = est.instPeriod / est.autoPeriod;
      const related = [1, 2, 0.5, 1.5, 2 / 3, 4 / 3, 0.75, 3, 1 / 3].some((k) => Math.abs(r / k - 1) < 0.05);
      if (!related && est.instConf > 0.2) {
        // si el tempo del tema directamente desapareció, cuenta doble (~10 s)
        this.disagree += est.conf < this.minConf ? 2 : 1;
        if (this.disagree >= this.songChangeUpdates) {
          this.resetSong(now - 10); // el tema nuevo ya venía sonando
          return 'lost';
        }
      } else {
        this.disagree = Math.max(0, this.disagree - 2);
      }
    }

    if (this.relock) {
      this.relock = false;
      this.clock = null;
      this.beatObs = [];
    }

    if (!est || est.conf < this.minConf) {
      // break, corte o parte suave: seguimos contando con el tempo que ya tenemos
      if (++this.lowConf >= this.coastUpdates && this.clock) { this.clock = null; return 'lost'; }
      return null;
    }
    this.lowConf = 0;

    if (!this.clock) {
      let next = est.lastBeat;
      while (next < now) next += est.period;
      this.clock = { period: est.period, next, index: 0, age: 0, last: null, lastCount: null, countIndex: 0, sub: 0 };
      this.disagree = 0;
      this.beatObs = [];
      return 'lock';
    }

    const c = this.clock;
    c.age++;

    // pausa de escucha: el reloj sigue con el último tempo, sin corregir nada
    if (this.paused) return null;

    // pulso poco claro (break, sólo pads, ruido): seguimos contando sin
    // dejar que eso mueva el tempo ni la fase
    if (est.conf < this.trustConf && this.tgCount >= this.settleUpdates) return null;

    // período: el tempo acumulado, y una vez fijo, la recta de los beats
    // observados (da los decimales exactos, como un software de DJ)
    const fitted = this.fitPeriod(est.period);
    this.precise = !!fitted; // BPM exacto (para mostrar con decimales)
    if (fitted) c.period = fitted;
    else c.period += 0.3 * (est.period - c.period);
    // fase: el error se corrige entero en el próximo tiempo sin emitir
    let err = est.lastBeat - c.next;
    err -= Math.round(err / c.period) * c.period;
    // un salto grande y aislado no es real (p. ej. a medio tempo hay dos fases
    // igual de buenas): sólo se acepta si se mantiene durante un tiempo
    if (Math.abs(err) >= 0.2 * c.period) {
      const cand = this.phaseCand;
      let diff = cand ? err - cand.err : 0;
      diff -= Math.round(diff / c.period) * c.period;
      if (!cand || Math.abs(diff) > 0.1 * c.period) {
        this.phaseCand = { err, since: now };
        return null;
      }
      if (now - cand.since < c.period) return null;
      // la fase cambió de verdad
      this.phaseCand = null;
      this.beatObs = [];
      this.shiftPhase(err, now);
      return null;
    }
    this.phaseCand = null;
    // registrar el beat observado con su número de beat en el reloj (ya con tempo fijo)
    if (this.tgCount >= this.settleUpdates) {
      this.beatObs.push({ n: c.index + Math.round((est.lastBeat - c.next) / c.period), t: est.lastBeat });
      if (this.beatObs.length > 160) this.beatObs.shift();
    }
    if (Math.abs(err) > this.phaseDeadZone) this.shiftPhase(err, now);
    return null;
  }

  /**
   * Mueve el próximo tiempo sin emitir para que quede en fase, sin que el
   * conteo vuelva atrás ni se apure o se estire más de medio tiempo:
   * clock.next queda entre max(último + ½ período, now) y último + 1½ período.
   * Si se emiten conteos (emitCounts), también entre el último conteo + ½ y
   * + 1½ conteo, y los intermedios que faltan no quedan antes de `now`.
   */
  shiftPhase(err, now) {
    const c = this.clock;
    const P = c.period;
    let lo = Math.max(c.last != null ? c.last + 0.5 * P : -Infinity, now);
    let hi = c.last != null ? c.last + 1.5 * P : Infinity;
    const b = this.countBounds();
    if (b) {
      lo = Math.max(lo, b.lo, b.at(now));
      hi = Math.min(hi, b.hi);
    }
    // misma fase, un tiempo antes o después: la que entre en el margen y mueva menos
    let best = null;
    for (const k of [0, -1, 1]) {
      const t = c.next + err + k * P;
      if (t >= lo && t <= hi && (best == null || Math.abs(t - c.next) < Math.abs(best - c.next))) best = t;
    }
    c.next = best ?? Math.min(hi, Math.max(lo, c.next + err));
  }

  /** Emite los tiempos del reloj hasta `until` (inclusive): [{ t, idx }]. */
  emit(until) {
    const c = this.clock;
    const out = [];
    while (c && c.next <= until) {
      out.push({ t: c.next, idx: c.index++ });
      c.last = c.next;
      c.next += c.period;
      this.applyFactor();
    }
    return out;
  }

  /**
   * Cotas de clock.next a nivel de conteo: el próximo conteo sin emitir (el
   * intermedio j o, con j = countFactor, el pulso) cae en
   * last + j·(next − last)/F, y tiene que quedar entre el último conteo + ½ y
   * + 1½ conteo. at(t): el next con el que ese conteo cae en t. null si no hay
   * conteos emitidos.
   */
  countBounds() {
    const c = this.clock;
    if (!c || c.last == null || c.lastCount == null) return null;
    const F = this.countFactor;
    const C = c.period / F;
    const j = c.sub + 1;
    const at = (t) => c.last + ((t - c.last) * F) / j;
    return { lo: at(c.lastCount + 0.5 * C), hi: at(c.lastCount + 1.5 * C), at };
  }

  /**
   * Emite los conteos hasta `until` (inclusive): [{ t, idx, pulse }]. Cada
   * pulso del reloj es un conteo (pulse: true) y entre clock.last y clock.next
   * van countFactor − 1 conteos intermedios equiespaciados. idx es consecutivo.
   */
  emitCounts(until) {
    const c = this.clock;
    const out = [];
    if (!c) return out;
    if (c.last == null) this.applyFactor();
    for (;;) {
      const F = this.countFactor;
      // el conteo no se apura ni se estira más de medio conteo, aunque
      // clock.next se haya movido por fuera de shiftPhase
      const b = this.countBounds();
      if (b) c.next = Math.min(b.hi, Math.max(b.lo, c.next));
      if (c.last != null && c.sub < F - 1) {
        const t = c.last + ((c.sub + 1) * (c.next - c.last)) / F;
        if (t > until) break;
        out.push({ t, idx: c.countIndex++, pulse: false });
        c.sub++;
        c.lastCount = t;
        continue;
      }
      if (c.next > until) break;
      out.push({ t: c.next, idx: c.countIndex++, pulse: true });
      c.index++;
      c.last = c.lastCount = c.next;
      c.sub = 0;
      c.next += c.period;
      this.applyFactor();
    }
    return out;
  }

  /** Aplica el countFactor elegido por el árbitro (sólo en un límite de pulso). */
  applyFactor() {
    if (this.nextFactor == null) return;
    this.countFactor = this.nextFactor;
    this.nextFactor = null;
  }

  /** BPM de conteo (lo que se cuenta al bailar): countFactor · BPM del pulso. */
  countBpm() {
    return this.clock ? (this.countFactor * 60) / this.clock.period : null;
  }

  /** Período por mínimos cuadrados sobre los beats observados (null si no alcanza). */
  fitPeriod(reference) {
    const obs = this.beatObs;
    if (this.tgCount < this.settleUpdates || obs.length < 30) return null;
    if (obs.at(-1).n - obs[0].n < 16) return null;
    const fit = (pts) => {
      let sn = 0, st = 0, snn = 0, snt = 0;
      for (const { n, t } of pts) { sn += n; st += t; snn += n * n; snt += n * t; }
      const k = pts.length;
      const b = (k * snt - sn * st) / (k * snn - sn * sn);
      return { a: (st - b * sn) / k, b };
    };
    // ajuste, descartar lo que no encaja (> 6 % de un beat) y reajustar
    const first = fit(obs);
    const good = obs.filter(({ n, t }) => Math.abs(t - (first.a + first.b * n)) < 0.06 * first.b);
    if (good.length < 24) return null;
    const period = fit(good).b;
    return Math.abs(period / reference - 1) < 0.03 ? period : null;
  }

  /**
   * Acento de graves promedio en cada posición del compás (índice mod 4).
   * beats: [{ t, idx }] — tiempos ya emitidos por el reloj.
   */
  barAccents(beats) {
    const sums = [0, 0, 0, 0];
    const counts = [0, 0, 0, 0];
    const tLast = this.t[this.t.length - 1];
    const tol = 0.04;
    for (const b of beats.slice(-32)) {
      if (b.t > tLast - tol || b.t < this.t[0] + tol) continue;
      let i = lowerBound(this.t, b.t - tol);
      let peak = 0;
      for (; i < this.t.length && this.t[i] <= b.t + tol; i++) peak = Math.max(peak, this.low[i]);
      const pos = ((b.idx % 4) + 4) % 4;
      sums[pos] += peak;
      counts[pos]++;
    }
    if (counts.some((c) => c < 2)) return null;
    const avg = sums.map((s, i) => s / counts[i]);
    const order = [0, 1, 2, 3].sort((a, b) => avg[b] - avg[a]);
    const conf = avg[order[0]] > 0 ? (avg[order[0]] - avg[order[1]]) / avg[order[0]] : 0;
    return { strongest: order[0], conf, avg };
  }
}
