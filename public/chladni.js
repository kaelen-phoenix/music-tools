// Cimática de arena: suena un tono (o se escucha el micrófono o el audio del
// dispositivo) y la arena de una placa simulada (cuadrada o redonda) se junta en las líneas nodales.
// Al revés: una foto de una figura se compara con las simuladas de las dos placas para saber qué modo es.
import {
  MODES, ROUND_MODES, MATERIALS, SIM_PLATE, SIM_ROUND_PLATE, plateBase, modeFrequency, modeForFrequency, vibrationAmplitude, noteToFrequency,
  realFrequency, modeField, blendField, createGrains, stepGrains,
} from './chladni-core.js';
import { dominantFrequency, createOnsetDetector } from './chladni-audio.js';
import { identifyMode } from './chladni-identify.js';
import { displayAudioSupport, pickSource, openSource, onSourceEnded } from './sources.js';

const $ = (id) => document.getElementById(id);
const ui = {
  plate: $('plate'), status: $('status'), modeLabel: $('modeLabel'), freqLabel: $('freqLabel'), ampLabel: $('ampLabel'),
  freq: $('freq'), note: $('note'), btnTone: $('btnTone'), sweepFrom: $('sweepFrom'), sweepTo: $('sweepTo'),
  btnSweep: $('btnSweep'), source: $('source'), sourceHint: $('sourceHint'), btnListen: $('btnListen'),
  photoInput: $('photoInput'), photoCamera: $('photoCamera'), photoPreview: $('photoPreview'), btnPhotoPlay: $('btnPhotoPlay'),
  photoResult: $('photoResult'), photoMatches: $('photoMatches'), realFreq: $('realFreq'), plateShape: $('plateShape'),
  plateSide: $('plateSide'), plateThickness: $('plateThickness'), plateMaterial: $('plateMaterial'), calMode: $('calMode'), calFreq: $('calFreq'),
};

const F1 = { square: plateBase(SIM_PLATE), round: plateBase(SIM_ROUND_PLATE, 'round') };
const CATALOG = { square: MODES, round: ROUND_MODES };
const MIN_HZ = 20;
const MAX_HZ = 14000; // cubre el modo más agudo de las dos placas simuladas (~13.3 kHz)
const FADE = 0.6; // s de la transición entre figuras
const SWEEP_SEC = 12; // duración del barrido
const GRAINS = matchMedia('(max-width: 520px)').matches ? 2500 : 4000;

const PHOTO_MAX = 400; // lado mayor, en px, con el que se analiza la foto

const setStatus = (msg) => { ui.status.textContent = msg; };
const clampHz = (f) => Math.min(MAX_HZ, Math.max(MIN_HZ, f));
const modeName = (mode) => (mode.shape === 'round'
  ? `○(${mode.d},${mode.c})`
  : `(${mode.m},${mode.n},${mode.sign === '-' ? '−' : '+'})`);

// ---------- simulación ----------

let shape = 'square'; // forma de la placa simulada: 'square' o 'round'

const sim = {
  grains: createGrains(GRAINS),
  from: modeForFrequency(Number(ui.freq.value), F1.square),
  to: modeForFrequency(Number(ui.freq.value), F1.square),
  fadeStart: -Infinity,
  freq: null, // frecuencia que está excitando la placa (null: quieta)
  amp: 0,
  kick: 0,
};

// Cambia la figura de destino; si ya había una transición, parte de la que domina.
function aimAt(freq) {
  sim.freq = freq;
  const mode = modeForFrequency(freq, F1[shape], shape);
  if (mode === sim.to) return;
  const now = performance.now() / 1000;
  if (now - sim.fadeStart < FADE / 2) sim.to = mode; // recién empezaba: solo cambia el destino
  else { sim.from = sim.to; sim.to = mode; sim.fadeStart = now; }
}

const fadeWeight = (now) => (now - sim.fadeStart) / FADE;

// Cambia la forma de la placa: catálogo, f1 y dibujo nuevos, y la arena repartida de nuevo.
function setShape(next) {
  ui.plateShape.value = next;
  if (next === shape) return;
  shape = next;
  sim.grains = createGrains(GRAINS, Math.random, { round: shape === 'round' });
  sim.from = sim.to = modeForFrequency(sim.freq ?? (Number(ui.freq.value) || 211), F1[shape], shape);
  sim.fadeStart = -Infinity;
  fillCalModes();
  showRealFrequency();
}

function drawPlate() {
  const cv = ui.plate;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(cv.clientWidth * dpr);
  const h = Math.round(cv.clientHeight * dpr);
  if (w > 0 && h > 0 && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
  const g = cv.getContext('2d');
  g.clearRect(0, 0, cv.width, cv.height);
  const side = Math.min(cv.width, cv.height) - 8 * dpr;
  const ox = (cv.width - side) / 2;
  const oy = (cv.height - side) / 2;
  g.fillStyle = '#2b2622';
  if (shape === 'round') {
    g.beginPath();
    g.arc(ox + side / 2, oy + side / 2, side / 2, 0, 2 * Math.PI);
    g.fill();
  } else {
    g.fillRect(ox, oy, side, side);
  }
  // la placa tiembla un poco cuando vibra fuerte o con un golpe
  const jitter = (sim.amp * 0.6 + sim.kick * 3) * dpr;
  const jx = (Math.random() - 0.5) * jitter;
  const jy = (Math.random() - 0.5) * jitter;
  g.fillStyle = '#f2dcb3';
  const r = Math.max(1, 1.4 * dpr);
  const gs = sim.grains;
  for (let i = 0; i < gs.length; i += 2) g.fillRect(ox + jx + gs[i] * side - r / 2, oy + jy + gs[i + 1] * side - r / 2, r, r);
}

let lastFrame = 0;
function frame(ms) {
  const now = ms / 1000;
  const dt = Math.min(0.05, lastFrame ? now - lastFrame : 1 / 60);
  lastFrame = now;
  if (sweep) sweepTick(now);
  if (listen?.analyser) listenTick();
  const w = fadeWeight(now);
  const { from, to } = sim;
  const field = w >= 1 ? (x, y) => modeField(to, x, y) : (x, y) => blendField(from, to, w, x, y);
  if (sim.freq != null) {
    const res = vibrationAmplitude(sim.freq, modeFrequency(sim.to, F1[shape]));
    // con música la figura sigue la nota aunque no caiga justo en la resonancia
    sim.amp = listen ? 0.6 + 0.4 * res : 0.2 + 0.8 * res;
    ui.modeLabel.textContent = modeName(to);
    ui.freqLabel.textContent = `${Math.round(sim.freq)} Hz`;
    ui.ampLabel.textContent = `${Math.round(res * 100)} %`;
  } else {
    sim.amp = 0;
  }
  if (sim.amp > 0 || sim.kick > 0) stepGrains(sim.grains, field, { dt, amp: sim.amp, kick: sim.kick, round: shape === 'round' });
  sim.kick = 0;
  drawPlate();
  requestAnimationFrame(frame);
}

// ---------- tono y barrido ----------

let ctx = null;
let tone = null; // {osc, gain}
let sweep = null; // {from, to, start}

function audioCtx() {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function startTone(freq) {
  const c = audioCtx();
  if (!tone) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'sine';
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(0.25, c.currentTime, 0.03);
    osc.connect(gain).connect(c.destination);
    osc.start();
    tone = { osc, gain };
  }
  tone.osc.frequency.setTargetAtTime(freq, c.currentTime, 0.02);
  ui.btnTone.textContent = 'Parar';
}

function stopTone() {
  sweep = null;
  ui.btnSweep.textContent = 'Barrer';
  if (tone) {
    const { osc, gain } = tone;
    gain.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
    osc.stop(ctx.currentTime + 0.2);
    tone = null;
  }
  ui.btnTone.textContent = 'Sonar';
  if (!listen) sim.freq = null;
}

function playFreq(freq) {
  const f = clampHz(freq);
  aimAt(f);
  if (!listen) startTone(f);
}

// barrido logarítmico de sweepFrom a sweepTo
function sweepTick(now) {
  const k = (now - sweep.start) / SWEEP_SEC;
  if (k >= 1) {
    stopTone();
    setStatus('Barrido terminado');
    return;
  }
  const f = sweep.from * (sweep.to / sweep.from) ** k;
  ui.freq.value = Math.round(f);
  playFreq(f);
}

ui.btnTone.onclick = () => {
  if (tone) return stopTone();
  stopListening();
  sweep = null;
  ui.btnSweep.textContent = 'Barrer';
  playFreq(Number(ui.freq.value) || 211);
  setStatus('Sonando: la arena busca las líneas que no vibran');
};

ui.btnSweep.onclick = () => {
  if (sweep) { stopTone(); setStatus('Barrido detenido'); return; }
  const from = clampHz(Number(ui.sweepFrom.value) || 40);
  const to = clampHz(Number(ui.sweepTo.value) || 2200);
  if (from === to) return setStatus('El barrido necesita dos frecuencias distintas');
  stopListening();
  sweep = { from, to, start: performance.now() / 1000 };
  ui.btnSweep.textContent = 'Parar barrido';
  setStatus('Barriendo: la figura cambia en cada resonancia');
};

ui.freq.onchange = () => {
  const f = Number(ui.freq.value);
  if (!(f > 0)) return;
  ui.freq.value = Math.round(clampHz(f));
  ui.note.value = '';
  if (tone && !sweep) playFreq(f);
  else if (!listen && !sweep) aimAt(clampHz(f));
};

// notas de Do2 a Si6
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
for (let oct = 2; oct <= 6; oct++) {
  for (const n of NAMES) ui.note.add(new Option(`${n}${oct} · ${Math.round(noteToFrequency(`${n}${oct}`))} Hz`, `${n}${oct}`));
}
ui.note.onchange = () => {
  const f = noteToFrequency(ui.note.value);
  if (f == null) return;
  ui.freq.value = Math.round(f);
  if (tone && !sweep) playFreq(f);
  else if (!listen && !sweep) aimAt(f);
};

// ---------- escuchar micrófono o audio del dispositivo ----------

let listen = null; // {stream, analyser, node, spectrum, wave, onset, recent, offEnded}

const displaySupport = displayAudioSupport({
  isSecureContext: window.isSecureContext, mediaDevices: navigator.mediaDevices,
  userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints,
});
if (displaySupport) {
  ui.source.querySelector('option[value="display"]').disabled = true;
  ui.source.value = 'mic';
  ui.sourceHint.textContent = displaySupport;
  ui.sourceHint.hidden = false;
}

async function startListening() {
  if (!navigator.mediaDevices || !window.isSecureContext) return setStatus('Para escuchar hace falta HTTPS');
  stopTone();
  const session = { analyser: null };
  listen = session;
  ui.btnListen.textContent = 'Dejar de escuchar';
  setStatus('Pidiendo permiso…');
  let opened;
  try {
    opened = await openSource(pickSource(ui.source.value, displaySupport), navigator.mediaDevices);
  } catch {
    if (listen === session) stopListening();
    return setStatus('No se pudo abrir el micrófono');
  }
  if (listen !== session) { opened.stream.getTracks().forEach((t) => t.stop()); return; }
  const c = audioCtx();
  const analyser = c.createAnalyser();
  analyser.fftSize = 4096;
  analyser.smoothingTimeConstant = 0.5;
  const node = c.createMediaStreamSource(opened.stream);
  node.connect(analyser); // no va a los parlantes: así no se acopla
  Object.assign(session, {
    stream: opened.stream, node, analyser,
    spectrum: new Float32Array(analyser.frequencyBinCount),
    wave: new Float32Array(analyser.fftSize),
    onset: createOnsetDetector(),
    recent: [],
    offEnded: onSourceEnded(opened.stream, () => {
      stopListening();
      setStatus('Se dejó de compartir el audio');
    }),
  });
  ui.source.value = opened.kind;
  setStatus(opened.notice ?? 'Escuchando: la figura sigue la nota y los golpes sacuden la arena');
}

function stopListening() {
  if (!listen) return;
  const { stream, node, offEnded } = listen;
  listen = null;
  offEnded?.();
  node?.disconnect();
  stream?.getTracks().forEach((t) => t.stop());
  ui.btnListen.textContent = 'Escuchar';
  if (!tone) sim.freq = null;
}

function listenTick() {
  const l = listen;
  l.analyser.getFloatFrequencyData(l.spectrum);
  const f = dominantFrequency(l.spectrum, ctx.sampleRate, l.analyser.fftSize);
  l.analyser.getFloatTimeDomainData(l.wave);
  let energy = 0;
  for (let i = 0; i < l.wave.length; i++) energy += l.wave[i] * l.wave[i];
  if (l.onset(energy / l.wave.length)) sim.kick = 1;
  if (f == null) return;
  // mediana de los últimos cuadros para que la figura no salte con cada armónico suelto
  l.recent.push(f);
  if (l.recent.length > 7) l.recent.shift();
  const sorted = [...l.recent].sort((a, b) => a - b);
  aimAt(sorted[sorted.length >> 1]);
}

ui.btnListen.onclick = () => {
  if (listen) { stopListening(); setStatus('Listo'); } else startListening();
};

ui.source.onchange = () => {
  if (listen) { stopListening(); startListening(); }
};

// ---------- foto → frecuencia ----------

let photo = null; // resultado de identifyMode: {mode, simFrequency, confidence, recognized, matches, ranking}
let chosen = null; // candidato elegido de photo.matches: {mode, simFrequency, similarity}

async function readPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, PHOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * k));
    cv.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, cv.width, cv.height);
    ui.photoPreview.src = cv.toDataURL('image/jpeg', 0.8);
    return g.getImageData(0, 0, cv.width, cv.height);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function onPhoto(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  setStatus('Comparando la foto con las figuras simuladas…');
  let image;
  try {
    image = await readPhoto(file);
  } catch {
    return setStatus('No se pudo leer la foto');
  }
  await new Promise((r) => setTimeout(r, 30)); // deja que se pinte el aviso antes de calcular
  photo = identifyMode(image);
  ui.photoPreview.hidden = false;
  ui.photoResult.hidden = false;
  ui.photoMatches.replaceChildren();
  if (!photo.recognized) {
    // nada se parece de verdad: no se fuerza ninguna figura ni se mueve la simulación
    chosen = null;
    ui.photoMatches.hidden = true;
    ui.btnPhotoPlay.hidden = true;
    ui.realFreq.textContent = '–';
    return setStatus('Ninguna figura de placa se parece a esta imagen: probá con una foto de frente y con la placa entera');
  }
  ui.photoMatches.hidden = false;
  ui.btnPhotoPlay.hidden = false;
  photo.matches.forEach((match, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = `${modeName(match.mode)} · ${Math.round(match.simFrequency)} Hz · ${Math.round(match.similarity * 100)} %`;
    b.onclick = () => { choose(i); playChosen(); };
    ui.photoMatches.append(b);
  });
  choose(0);
  setStatus(`La foto se parece más a ${modeName(chosen.mode)}: tocá una de las 3 figuras para escucharla`);
  if (!listen && !tone) aimAt(chosen.simFrequency); // la simulación muestra la figura al lado
}

// Elige uno de los 3 candidatos: pasa la placa a su forma y calcula su frecuencia real.
function choose(i) {
  chosen = photo.matches[i];
  [...ui.photoMatches.children].forEach((b, k) => b.classList.toggle('chosen', k === i));
  setShape(chosen.mode.shape);
  showRealFrequency();
}

function playChosen() {
  if (!chosen) return;
  stopListening();
  sweep = null;
  ui.btnSweep.textContent = 'Barrer';
  ui.freq.value = Math.round(chosen.simFrequency);
  ui.note.value = '';
  playFreq(chosen.simFrequency);
  setStatus(`Sonando ${modeName(chosen.mode)} de la foto en la placa simulada`);
}

// Datos de placa real: calibración si hay frecuencia conocida, si no lado, espesor y material.
function realOptions() {
  const cal = Number(ui.calFreq.value);
  if (ui.calFreq.value !== '') return { calibration: { mode: CATALOG[shape][Number(ui.calMode.value)], freq: cal } };
  if (ui.plateSide.value === '' && ui.plateThickness.value === '') return null;
  return {
    plate: {
      L: (ui.plateSide.value === '' ? SIM_PLATE.L * 100 : Number(ui.plateSide.value)) / 100,
      h: (ui.plateThickness.value === '' ? SIM_PLATE.h * 1000 : Number(ui.plateThickness.value)) / 1000,
      material: ui.plateMaterial.value,
    },
  };
}

function showRealFrequency() {
  if (!chosen) return;
  const opts = realOptions();
  const f = opts && realFrequency(chosen.mode, opts);
  ui.realFreq.textContent = !opts ? 'sin datos' : f == null ? 'datos inválidos' : `≈ ${Math.round(f)} Hz`;
}

for (const [key, { label }] of Object.entries(MATERIALS)) ui.plateMaterial.add(new Option(label, key));
ui.plateMaterial.value = SIM_PLATE.material;
// #calMode lista los modos de la placa elegida en #plateShape
function fillCalModes() {
  ui.calMode.replaceChildren(...CATALOG[shape].map((mode, i) => new Option(modeName(mode), String(i))));
}
fillCalModes();
for (const el of [ui.plateSide, ui.plateThickness, ui.plateMaterial, ui.calMode, ui.calFreq]) el.oninput = showRealFrequency;

ui.photoInput.onchange = () => onPhoto(ui.photoInput);
ui.photoCamera.onchange = () => onPhoto(ui.photoCamera);

ui.btnPhotoPlay.onclick = playChosen;

ui.plateShape.onchange = () => setShape(ui.plateShape.value);

aimAt(Number(ui.freq.value));
sim.freq = null;
requestAnimationFrame(frame);
