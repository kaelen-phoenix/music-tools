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
