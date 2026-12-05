import { BeatTracker } from './beat-tracker.js';
import { accumulate, findOne, confirmOne, accentOf, numberCount } from './downbeat.js';
import { micSupportError } from './mic-support.js';
import { displayAudioSupport, pickSource, openSource, onSourceEnded, sourceLatency } from './sources.js';

const $ = (id) => document.getElementById(id);
const ui = {
  source: $('source'), sourceHint: $('sourceHint'), btnMic: $('btnMic'), btnStop: $('btnStop'), fileInput: $('fileInput'), player: $('player'),
  btnTap: $('btnTap'), btnAuto: $('btnAuto'),
  btnNewSong: $('btnNewSong'), settled: $('settled'),
  status: $('status'), big: $('big'), cells: [...$('cells').children],
  bpm: $('bpm'), pulseBpm: $('pulseBpm'), conf: $('conf'), oneMode: $('oneMode'),
  onMode: $('onMode'),
  offset: $('offset'), offsetVal: $('offsetVal'), click: $('click'),
  scope: $('scope'),
};

const LOOKAHEAD = 0.1; // s: cuánto antes se agenda cada tiempo

let s = null; // estado de la sesión de audio

function freshSession() {
  return {
    ctx: null, stream: null, sourceNode: null, worklet: null, fileMode: false,
    kind: 'mic', offEnded: null, switching: false,
    tracker: null, beats: [], queue: [], shown: null,
    // one.offset: idx mod 8 del 1 vigente; one.next: 1 confirmado que se aplica cuando toca un 1
    one: { offset: 0, next: null }, manualOne: false, pending: null, pendingCount: 0, oneFound: null,
    analysisTimer: 0, raf: 0, lastEst: null,
  };
}

// ---------- arranque / parada ----------

async function start({ file } = {}) {
  let notice = null;
  // el AudioContext se crea antes de cualquier await: en iPhone tiene que
  // nacer dentro del toque del usuario o queda mudo
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const resumed = ctx.resume();
  await stop();
  s = freshSession();
  s.ctx = ctx;
  await ctx.audioWorklet.addModule('onset-processor.js');

  if (file) {
    s.fileMode = true;
    s.kind = 'file';
    ui.player.src = URL.createObjectURL(file);
    ui.player.hidden = false;
    s.sourceNode = ctx.createMediaElementSource(ui.player);
    s.sourceNode.connect(ctx.destination);
    await ui.player.play();
  } else {
    // micrófono o audio del dispositivo; si se cancela el compartir, vuelve al micrófono
    const opened = await openSource(pickSource(ui.source.value, displaySupport), navigator.mediaDevices);
    s.stream = opened.stream;
    s.kind = opened.kind;
    notice = opened.notice;
    ui.source.value = s.kind;
    s.sourceNode = ctx.createMediaStreamSource(s.stream);
    watchSharing();
  }
  await resumed;
  await ctx.resume();

  s.worklet = new AudioWorkletNode(ctx, 'onset-processor');
  const mute = ctx.createGain();
  mute.gain.value = 0;
  s.sourceNode.connect(s.worklet).connect(mute).connect(ctx.destination);

  s.tracker = new BeatTracker({
    frameDur: 512 / ctx.sampleRate,
    // con micrófono el audio llega tarde (placa + navegador + bloque del worklet)
    // con el audio del dispositivo solo queda el bloque del worklet
    latency: sourceLatency(s.kind, s.stream?.getAudioTracks()[0]?.getSettings?.(), ctx.sampleRate),
  });
  s.worklet.port.onmessage = (e) => {
    if (e.data.type !== 'init') s.tracker.push(e.data);
  };

  s.analysisTimer = setInterval(analyze, 250);
  s.raf = requestAnimationFrame(tick);

  ui.btnStop.disabled = false;
  ui.btnTap.disabled = false;
  setStatus(notice || 'Escuchando… buscando el pulso');
  setOneMode();
  keepScreenOn();
}

async function stop() {
  if (!s) return;
  clearInterval(s.analysisTimer);
  cancelAnimationFrame(s.raf);
  s.offEnded?.();
  s.stream?.getTracks().forEach((t) => t.stop());
  if (s.fileMode) { ui.player.pause(); ui.player.hidden = true; }
  await s.ctx?.close();
  s = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  ui.btnStop.disabled = true;
  ui.btnTap.disabled = true;
  showBeat(null);
  setStatus('Detenido');
}

// ---------- cambio de fuente en caliente ----------

/** Con el audio del dispositivo, si el usuario deja de compartir volvemos al micrófono. */
function watchSharing() {
  s.offEnded?.();
  s.offEnded = s.kind === 'display' ? onSourceEnded(s.stream, sharingEnded) : null;
}

function sharingEnded() {
  if (!s || s.kind !== 'display') return;
  ui.source.value = 'mic';
  setStatus('Dejaste de compartir el audio: vuelvo al micrófono y sigo con el último tempo');
  switchSource();
}

/**
 * Cambia de fuente sin cerrar el AudioContext ni el worklet: el conteo sigue
 * con el último tempo y el tracker se realinea con la fuente nueva.
 */
async function switchSource() {
  const want = pickSource(ui.source.value, displaySupport);
  if (!s || s.fileMode) return; // sin sesión: se usa al presionar “Empezar”
  if (s.switching || want === s.kind) return;
  const session = s;
  session.switching = true;
  let opened;
  try {
    // mientras se espera el diálogo, la fuente anterior sigue alimentando el análisis
    opened = await openSource(want, navigator.mediaDevices);
  } catch (e) {
    if (s === session) ui.source.value = session.kind;
    setStatus(`No pude abrir la fuente nueva: ${e.message}`);
    return;
  } finally {
    session.switching = false;
  }
  if (s !== session || opened.kind === session.kind) {
    // se detuvo mientras tanto, o se canceló y ya estábamos en el micrófono
    opened.stream.getTracks().forEach((t) => t.stop());
    if (s === session) {
      ui.source.value = session.kind;
      if (opened.notice) setStatus(opened.notice);
    }
    return;
  }

  const oldStream = s.stream;
  const oldNode = s.sourceNode;
  s.offEnded?.();
  s.stream = opened.stream;
  s.kind = opened.kind;
  s.sourceNode = s.ctx.createMediaStreamSource(s.stream);
  s.sourceNode.connect(s.worklet);
  oldNode.disconnect();
  oldStream.getTracks().forEach((t) => t.stop());
  watchSharing();
  ui.source.value = s.kind;

  const latency = sourceLatency(s.kind, s.stream.getAudioTracks()[0]?.getSettings?.(), s.ctx.sampleRate);
  s.tracker.changeSource({ latency });
  s.paused = !!s.tracker.clock; // cuando vuelva el pulso, analyze avisa que se realinea
  const name = s.kind === 'display' ? 'el audio del dispositivo' : 'el micrófono';
  setStatus(opened.notice || (s.tracker.clock
    ? `Ahora escucho ${name}: sigo con el último tempo y me realineo`
    : `Ahora escucho ${name}… buscando el pulso`));
}

// ---------- análisis (4 veces por segundo) ----------

function analyze() {
  const { tracker, ctx } = s;
  const { event, est, silent, paused } = tracker.step(ctx.currentTime);
  s.lastEst = est;

  if (event === 'lock') {
    s.beats = [];
    s.queue = [];
    s.one = { offset: 0, next: null };
    s.manualOne = false;
    s.pending = null;
    s.oneFound = null;
    setOneMode();
    s.announcedStable = false;
    setStatus('¡Pulso encontrado! Afinando el tempo…');
  } else if (event === 'lost') {
    s.queue = [];
    showBeat(null);
    setStatus(silent ? 'Silencio… el próximo tema se calcula de cero' : 'Escuchando el tema nuevo…');
  }
  // break, sólo voces o ruido: sigue contando con el último tempo sin corregir
  if (tracker.clock && !silent && paused !== s.paused) {
    if (paused) setStatus('En pausa de escucha… sigo contando con el último tempo');
    else if (s.paused) setStatus('Volvió el pulso: realineando el conteo');
  }
  s.paused = !!(tracker.clock && paused);
  if (tracker.clock && !s.announcedStable && tracker.settled() >= 1) {
    s.announcedStable = true;
    setStatus('Tempo estable. Si el “1” no coincide, tocá “Marcar el 1” sobre el 1');
  }

  showBpm(est);
  ui.conf.textContent = est ? `${Math.round(Math.min(1, est.conf * 2) * 100)}%` : '–';
  ui.settled.textContent = tracker.clock ? (tracker.settled() >= 1 ? 'estable' : `afinando ${Math.round(tracker.settled() * 100)}%`) : '–';
  if (!tracker.clock && silent) {
    setStatus(s.kind === 'display' ? 'Silencio… ¿está sonando algo en lo que compartiste?' : 'Silencio… acercá el micrófono a la música');
  }

  updateDownbeat();
}

/** El "1" automático: plantillas de conga, bajo, campana y clave (downbeat.js). */
function updateDownbeat() {
  const { tracker } = s;
  if (s.manualOne || !tracker.clock) return;
  s.oneFound = findOne(accumulate(tracker, s.beats, tracker.clock.period / tracker.countFactor));
  // se compara con el 1 que ya está por aplicarse, si lo hay
  const target = s.one.next ?? s.one.offset;
  const st = confirmOne({ offset: target, pending: s.pending, n: s.pendingCount }, s.oneFound);
  if (st.offset !== target) s.one.next = st.offset === s.one.offset ? null : st.offset;
  s.pending = st.pending;
  s.pendingCount = st.n;
  setOneMode();
}

function tapOne() {
  if (!s?.tracker.clock) return;
  // el usuario toca cuando oye el 1; lo llevamos al dominio de tiempo del análisis
  const t = s.ctx.currentTime - displayOffset();
  const c = s.tracker.clock;
  // conteos emitidos y el próximo (si el toque se adelanta un poco)
  const next = c.lastCount != null ? { t: c.lastCount + c.period / s.tracker.countFactor, idx: c.countIndex } : null;
  const candidates = [...s.beats.slice(-4), ...(next ? [next] : [])];
  if (!candidates.length) return;
  const nearest = candidates.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  s.one = { offset: ((nearest.idx % 8) + 8) % 8, next: null };
  s.manualOne = true;
  s.pending = null;
  // lo ya agendado se renumera con el 1 marcado
  for (const q of s.queue) q.n = countOf(q.idx);
  setOneMode();
}

// ---------- reloj visual / clic ----------

function displayOffset() {
  const manual = Number(ui.offset.value) / 1000;
  // con archivo o audio del dispositivo, lo que se oye sale por los parlantes con
  // outputLatency de retraso; con micrófono el sonido ya se oyó antes de entrar
  const out = s.kind !== 'mic' ? (s.ctx.outputLatency || s.ctx.baseLatency || 0) : 0;
  return manual + out;
}

function countOf(idx) {
  return ((((idx - s.one.offset) % 8) + 8) % 8) + 1;
}

function tick() {
  s.raf = requestAnimationFrame(tick);
  const { ctx, tracker } = s;
  const now = ctx.currentTime;

  for (const beat of tracker.emitCounts(now + LOOKAHEAD)) {
    // el número se fija al emitir el conteo, con el 1 vigente en ese momento
    const { n, state } = numberCount(s.one, beat.idx);
    s.one = state;
    s.beats.push({ ...beat, n });
    if (s.beats.length > 64) s.beats.shift();
    const at = beat.t + displayOffset();
    s.queue.push({ at, idx: beat.idx, n });
    if (ui.click.checked) scheduleClick(at, n);
  }

  let current = null;
  while (s.queue.length && s.queue[0].at <= now) current = s.queue.shift();
  if (current) showBeat(current.n);

  drawScope(now);
}

function scheduleClick(at, n) {
  const { ctx } = s;
  if (at < ctx.currentTime) return;
  if (n === 4 || n === 8) return;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.frequency.value = accentOf(n, ui.onMode.value) ? (n <= 2 ? 1760 : 1320) : 880;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(0.4, at + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
  osc.connect(g).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + 0.06);
}

function showBeat(n) {
  const pause = n === 4 || n === 8;
  // sólo se marcan los pasos (1 2 3 · 5 6 7 ·): en el 4 y el 8 no se pisa
  ui.cells.forEach((el, i) => el.classList.toggle('on', !pause && i + 1 === n));
  const big = ui.big;
  big.className = 'big';
  if (n == null) { big.textContent = '–'; return; }
  if (pause) { big.textContent = '·'; big.classList.add('pause'); return; }
  big.textContent = n;
  if (accentOf(n, ui.onMode.value)) big.classList.add(n <= 2 ? 'one' : 'five');
  void big.offsetWidth; // reinicia la animación
  big.classList.add('hit');
  setTimeout(() => big.classList.remove('hit'), 70);
}

// ---------- osciloscopio de onsets (útil para ver qué escucha) ----------

function drawScope(now) {
  const cv = ui.scope;
  const g = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  g.clearRect(0, 0, W, H);
  const { tracker } = s;
  const span = 4;
  const t0 = now - span;
  const x = (t) => ((t - t0) / span) * W;

  const draw = (arr, color) => {
    let max = 1e-6;
    const start = tracker.t.findIndex((t) => t >= t0);
    if (start < 0) return;
    for (let i = start; i < arr.length; i++) max = Math.max(max, arr[i]);
    g.strokeStyle = color;
    g.beginPath();
    for (let i = start; i < arr.length; i++) {
      const y = H - 18 - (arr[i] / max) * (H - 30);
      i === start ? g.moveTo(x(tracker.t[i]), y) : g.lineTo(x(tracker.t[i]), y);
    }
    g.stroke();
  };
  draw(tracker.flux, '#a39486');
  draw(tracker.low, '#ff5a36');

  g.font = '12px system-ui';
  for (const b of s.beats) {
    if (b.t < t0) continue;
    const { n } = b;
    g.fillStyle = !accentOf(n, ui.onMode.value) ? '#5a4d44' : n <= 2 ? '#ff5a36' : '#ffb238';
    g.fillRect(x(b.t) - 1, 0, 2, H - 16);
    g.fillText(String(n), x(b.t) - 3, H - 3);
  }
}

// ---------- celular: pantalla encendida mientras cuenta ----------

let wakeLock = null;
async function keepScreenOn() {
  try {
    if (s && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch { /* no soportado o sin permiso: no es grave */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && s) {
    keepScreenOn();
    s.ctx.resume(); // iOS suspende el audio al pasar a segundo plano
  }
});

// ---------- UI ----------

function setStatus(text) { ui.status.textContent = text; }
function showBpm(est = s?.lastEst) {
  const t = s?.tracker;
  // grande: el BPM de conteo (lo que se baila, 1..8); chico: el del pulso que sigue el reloj
  const bpm = t?.clock ? t.countBpm() : null;
  const pulse = t?.clock ? 60 / t.clock.period : est?.bpm;
  // 2 decimales cuando el BPM ya es exacto (como Virtual DJ), 1 mientras se afina
  ui.bpm.textContent = bpm ? bpm.toFixed(t.precise ? 2 : 1) : est && t ? `~${(est.bpm * t.countFactor).toFixed(1)}` : '–';
  ui.bpm.classList.toggle('tuning', !t?.precise);
  ui.pulseBpm.textContent = pulse ? `(pulso ${pulse.toFixed(1)})` : '';
}
function setOneMode() {
  const found = s?.oneFound;
  ui.oneMode.textContent = s?.manualOne ? 'manual' : found ? `auto ${Math.round(found.conf * 100)}%` : 'auto –';
  ui.btnAuto.hidden = !s?.manualOne;
}

// el audio del dispositivo solo anda en Chrome/Edge de computadora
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
ui.source.onchange = () => switchSource();

ui.btnMic.onclick = () => {
  // sin HTTPS o sin soporte no pedimos el micrófono: explicamos por qué
  const problem = micSupportError({ isSecureContext: window.isSecureContext, mediaDevices: navigator.mediaDevices });
  if (problem) return setStatus(problem);
  start().catch((e) => setStatus(`No pude abrir el audio: ${e.message}`));
};
ui.fileInput.onchange = () => {
  const f = ui.fileInput.files[0];
  if (f) start({ file: f }).catch((e) => setStatus(`Error: ${e.message}`));
  ui.fileInput.value = '';
};
ui.btnStop.onclick = () => stop();
ui.btnTap.onclick = () => tapOne();
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); tapOne(); }
});
ui.btnAuto.onclick = () => { if (s) { s.manualOne = false; s.pending = null; setOneMode(); } };
try { if (localStorage.getItem('tiempo.onMode') === 'on2') ui.onMode.value = 'on2'; } catch { /* sin almacenamiento */ }
ui.onMode.onchange = () => {
  try { localStorage.setItem('tiempo.onMode', ui.onMode.value); } catch { /* sin almacenamiento */ }
};
ui.offset.oninput = () => (ui.offsetVal.textContent = ui.offset.value);
ui.btnNewSong.onclick = () => {
  if (!s) return;
  s.tracker.resetSong();
  s.queue = [];
  showBeat(null);
  setStatus('Tema nuevo: buscando el pulso…');
};

try { localStorage.removeItem('tiempo.range'); } catch { /* rango viejo, ya no se usa */ }

if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
