// Análisis del audio escuchado para la cimática: el tono dominante (que elige la figura)
// y los golpes (que sacuden la arena). Sin DOM, se puede usar desde Node.

const MIN_HZ = 40;
const MAX_HZ = 4000;
const SILENCE_DB = -75; // un pico más bajo que esto es silencio o ruido de fondo

// Frecuencia (Hz) del pico más alto entre 40 y 4000 Hz de un espectro en dB
// (como el de AnalyserNode.getFloatFrequencyData), afinada con interpolación
// parabólica entre el pico y sus vecinos. null si es silencio.
export function dominantFrequency(spectrumDb, sampleRate, fftSize) {
  const binHz = sampleRate / fftSize;
  const lo = Math.max(1, Math.ceil(MIN_HZ / binHz));
  const hi = Math.min(spectrumDb.length - 2, Math.floor(MAX_HZ / binHz));
  let best = -1;
  let bestDb = -Infinity;
  for (let k = lo; k <= hi; k++) {
    if (spectrumDb[k] > bestDb) { bestDb = spectrumDb[k]; best = k; }
  }
  if (best < 0 || !(bestDb > SILENCE_DB)) return null;
  const a = spectrumDb[best - 1];
  const c = spectrumDb[best + 1];
  const den = a - 2 * bestDb + c;
  const shift = Number.isFinite(den) && den < 0 ? (0.5 * (a - c)) / den : 0;
  return (best + Math.max(-0.5, Math.min(0.5, shift))) * binHz;
}

const HISTORY = 43; // cuadros del promedio reciente (≈ 0.7 s a 60 cuadros por segundo)
const RATIO = 1.5;
const FLOOR = 1e-4; // energía mínima (media de los cuadrados, ≈ −40 dBFS) para contar un golpe

// Detector de golpes: se llama con la energía de cada cuadro y devuelve true cuando
// supera 1.5 veces el promedio de los cuadros anteriores y el piso mínimo.
export function createOnsetDetector() {
  const history = [];
  let sum = 0;
  return (energy) => {
    const e = Number.isFinite(energy) && energy > 0 ? energy : 0;
    const hit = history.length > 0 && e > FLOOR && e > RATIO * (sum / history.length);
    history.push(e);
    sum += e;
    if (history.length > HISTORY) sum -= history.shift();
    return hit;
  };
}
