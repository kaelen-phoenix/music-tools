// Revisa que el despliegue en Vercel y los archivos offline estén bien armados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { micSupportError } from '../public/mic-support.js';

const root = new URL('../', import.meta.url);
const pub = new URL('../public/', import.meta.url);
const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
const vercel = readJson(new URL('vercel.json', root));
const headersFor = (source) => {
  const entry = vercel.headers.find((h) => h.source === source);
  assert.ok(entry, `falta la entrada de headers para ${source}`);
  return Object.fromEntries(entry.headers.map((h) => [h.key.toLowerCase(), h.value]));
};

test('vercel.json sirve public/ sin build', () => {
  assert.equal(vercel.outputDirectory, 'public');
  assert.equal(vercel.framework, null);
  assert.ok(vercel.buildCommand === '' || vercel.buildCommand === null);
  assert.ok(existsSync(new URL('index.html', pub)));
});

test('sw.js no queda cacheado en el CDN', () => {
  const cc = headersFor('/sw.js')['cache-control'];
  assert.ok(cc && (cc.includes('max-age=0') || cc.includes('no-cache')), cc);
});

test('cabeceras globales: micrófono, captura y nosniff', () => {
  const h = headersFor('/(.*)');
  assert.ok(h['permissions-policy']?.includes('microphone=(self)'));
  assert.ok(h['permissions-policy']?.includes('display-capture=(self)'));
  assert.equal(h['x-content-type-options'], 'nosniff');
});

test('micSupportError: contexto inseguro pide HTTPS', () => {
  const msg = micSupportError({ isSecureContext: false, mediaDevices: { getUserMedia() {} } });
  assert.equal(typeof msg, 'string');
  assert.ok(msg.length > 0);
  assert.match(msg, /HTTPS/);
});

test('micSupportError: sin mediaDevices', () => {
  const msg = micSupportError({ isSecureContext: true, mediaDevices: undefined });
  assert.equal(typeof msg, 'string');
  assert.ok(msg.length > 0);
});

test('micSupportError: disponible', () => {
  assert.equal(micSupportError({ isSecureContext: true, mediaDevices: { getUserMedia() {} } }), null);
});

test('precache del service worker válido', () => {
  const src = readFileSync(new URL('sw.js', pub), 'utf8');
  const files = [...src.match(/const FILES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const f of files.filter((f) => f !== './')) {
    assert.ok(existsSync(new URL(f, pub)), `falta public/${f}`);
  }
  assert.ok(files.includes('mic-support.js'));
  assert.ok(files.includes('sources.js'));
  // todo módulo de la app (menos el propio sw.js) tiene que estar en el precache
  for (const js of readdirSync(pub).filter((f) => f.endsWith('.js') && f !== 'sw.js')) {
    assert.ok(files.includes(js), `${js} no está en FILES`);
  }
});

test('iconos del manifest existen', () => {
  const manifest = readJson(new URL('manifest.webmanifest', pub));
  assert.ok(manifest.icons.length > 0);
  for (const icon of manifest.icons) {
    assert.ok(existsSync(new URL(icon.src, pub)), `falta public/${icon.src}`);
  }
});
