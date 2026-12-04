// Fuentes de audio: micrófono o el audio que suena en el dispositivo
// (captura de pantalla con audio, solo en Chrome/Edge de computadora).
import { inputLatency } from './mic-support.js';

const MOBILE_MSG = 'En el celular solo funciona el micrófono';
const DESKTOP_MSG = 'El audio del dispositivo necesita Chrome o Edge en la computadora';

// El procesamiento "de voz" del navegador destruye la música: lo apagamos.
const RAW_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

// Revisa si se puede capturar el audio del dispositivo.
// Devuelve null si se puede, o un mensaje corto para mostrar si no.
export function displayAudioSupport({ isSecureContext, mediaDevices, userAgent, maxTouchPoints } = {}) {
  const ua = String(userAgent ?? '');
  const mobile = /Android|iPhone|iPad|iPod|Mobile|CriOS|FxiOS|EdgiOS/i.test(ua)
    // el iPad se presenta como Mac, pero tiene pantalla táctil
    || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  if (mobile) return MOBILE_MSG;
  const chromium = /Chrome\/|Edg\//.test(ua) && !/OPR\/|SamsungBrowser/.test(ua);
  if (!chromium || !isSecureContext || typeof mediaDevices?.getDisplayMedia !== 'function') {
    return DESKTOP_MSG;
  }
  return null;
}

// Fuente que se va a usar: 'display' solo si se pidió y hay soporte.
export function pickSource(requested, supportMessage) {
  return requested === 'display' && supportMessage == null ? 'display' : 'mic';
}

// Demora a compensar (s) según la fuente. El audio del dispositivo no pasa
// por el micrófono: solo queda el bloque del AudioWorklet.
export function sourceLatency(kind, settings, sampleRate) {
  if (kind === 'mic') return inputLatency(settings, sampleRate);
  if (kind === 'display') return 128 / sampleRate;
  return 0;
}

const stopAll = (stream) => stream?.getTracks().forEach((t) => t.stop());

const openMic = (mediaDevices) => mediaDevices.getUserMedia({ audio: { ...RAW_AUDIO } });

// Abre la fuente pedida. Si el audio del dispositivo se cancela o llega sin
// audio, vuelve al micrófono y devuelve un aviso en notice.
export async function openSource(kind, mediaDevices) {
  if (kind !== 'display') {
    return { kind: 'mic', stream: await openMic(mediaDevices), notice: null };
  }
  let notice;
  try {
    const stream = await mediaDevices.getDisplayMedia({
      video: true, // Chrome exige pedir video; lo cortamos enseguida
      audio: { ...RAW_AUDIO },
      systemAudio: 'include',
    });
    if (stream.getAudioTracks().length > 0) {
      stream.getVideoTracks().forEach((t) => t.stop());
      return { kind: 'display', stream, notice: null };
    }
    stopAll(stream);
    notice = 'No llegó audio: al compartir, activá «Compartir audio». Sigo con el micrófono';
  } catch {
    notice = 'No se compartió el audio del dispositivo: sigo con el micrófono';
  }
  return { kind: 'mic', stream: await openMic(mediaDevices), notice };
}

// Llama a callback una sola vez cuando termina alguna pista de audio
// (por ejemplo, si el usuario deja de compartir). Devuelve cómo desuscribirse.
export function onSourceEnded(stream, callback) {
  const tracks = stream.getAudioTracks();
  let done = false;
  const off = () => tracks.forEach((t) => t.removeEventListener('ended', handler));
  function handler() {
    if (done) return;
    done = true;
    off();
    callback();
  }
  tracks.forEach((t) => t.addEventListener('ended', handler));
  return off;
}
