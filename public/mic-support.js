// Revisa si se puede usar el micrófono antes de pedirlo.
// Devuelve null si está disponible, o un mensaje para mostrar si no.
export function micSupportError({ isSecureContext, mediaDevices } = {}) {
  if (!isSecureContext) {
    return 'El micrófono necesita HTTPS: abrí la app desde una dirección https:// (o localhost)';
  }
  if (typeof mediaDevices?.getUserMedia !== 'function') {
    return 'Este navegador no permite usar el micrófono. Probá con Chrome, Safari o Firefox actualizados';
  }
  return null;
}

// Demora de entrada del micrófono (s): la que informa el navegador en
// MediaTrackSettings.latency (si es razonable, 0..0.5 s) más un bloque del
// AudioWorklet (128 muestras), que llega entero recién cuando termina.
export function inputLatency(settings, sampleRate) {
  const lat = settings?.latency;
  const reported = Number.isFinite(lat) && lat >= 0 && lat <= 0.5 ? lat : 0;
  return reported + 128 / sampleRate;
}
