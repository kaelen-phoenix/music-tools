// Lógica de selección de fuente, soporte, latencia y fallback al micrófono.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  displayAudioSupport, pickSource, sourceLatency, openSource, onSourceEnded,
} from '../public/sources.js';

const UA = {
  chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edgeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  firefoxWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
};

const withDisplay = { getDisplayMedia() {}, getUserMedia() {} };
const env = (userAgent, extra = {}) => ({
  isSecureContext: true, mediaDevices: withDisplay, userAgent, maxTouchPoints: 0, ...extra,
});
const nonEmpty = (msg) => assert.ok(typeof msg === 'string' && msg.length > 0, String(msg));

test('displayAudioSupport: Chrome de escritorio en Windows', () => {
  assert.equal(displayAudioSupport(env(UA.chromeWin)), null);
});

test('displayAudioSupport: Edge de escritorio', () => {
  assert.equal(displayAudioSupport(env(UA.edgeWin)), null);
});

test('displayAudioSupport: iPhone (Safari y Chrome)', () => {
  for (const ua of [UA.iphoneSafari, UA.iphoneChrome]) {
    const msg = displayAudioSupport(env(ua, { maxTouchPoints: 5 }));
    nonEmpty(msg);
    assert.match(msg, /celular/);
    assert.match(msg, /micrófono/);
  }
});

test('displayAudioSupport: Android Chrome aunque exista getDisplayMedia', () => {
  const msg = displayAudioSupport(env(UA.androidChrome, { maxTouchPoints: 5 }));
  nonEmpty(msg);
  assert.match(msg, /celular/);
});

test('displayAudioSupport: iPad que se presenta como Mac', () => {
  nonEmpty(displayAudioSupport(env(UA.macSafari, { maxTouchPoints: 5 })));
});

test('displayAudioSupport: Safari y Firefox de escritorio', () => {
  nonEmpty(displayAudioSupport(env(UA.macSafari)));
  nonEmpty(displayAudioSupport(env(UA.firefoxWin)));
});

test('displayAudioSupport: sin getDisplayMedia o sin HTTPS', () => {
  nonEmpty(displayAudioSupport(env(UA.chromeWin, { mediaDevices: { getUserMedia() {} } })));
  nonEmpty(displayAudioSupport(env(UA.chromeWin, { mediaDevices: undefined })));
  nonEmpty(displayAudioSupport(env(UA.chromeWin, { isSecureContext: false })));
});

test('pickSource: pedido válido, sin soporte, micrófono y desconocido', () => {
  assert.equal(pickSource('display', null), 'display');
  assert.equal(pickSource('display', 'En el celular solo funciona el micrófono'), 'mic');
  assert.equal(pickSource('mic', null), 'mic');
  assert.equal(pickSource('otra', null), 'mic');
});

test('sourceLatency según la fuente', () => {
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);
  close(sourceLatency('mic', { latency: 0.02 }, 48000), 0.02 + 128 / 48000);
  close(sourceLatency('display', { latency: 0.02 }, 48000), 128 / 48000);
  assert.equal(sourceLatency('file', undefined, 48000), 0);
});

// pista y stream falsos
function fakeTrack(kind) {
  const t = new EventTarget();
  t.kind = kind;
  t.stopped = 0;
  t.stop = () => { t.stopped++; };
  return t;
}
function fakeStream(tracks) {
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  };
}
function fakeDevices({ display, mic }) {
  const calls = { display: [], mic: [] };
  return {
    calls,
    getDisplayMedia: async (c) => { calls.display.push(c); return display(); },
    getUserMedia: async (c) => { calls.mic.push(c); return mic(); },
  };
}

test('openSource: compartir con audio usa solo el audio', async () => {
  const audio = fakeTrack('audio');
  const video = fakeTrack('video');
  const stream = fakeStream([audio, video]);
  const md = fakeDevices({ display: () => stream, mic: () => assert.fail('no debe abrir el micrófono') });
  const res = await openSource('display', md);
  assert.equal(res.kind, 'display');
  assert.equal(res.stream, stream);
  assert.equal(res.notice, null);
  assert.equal(video.stopped, 1);
  assert.equal(audio.stopped, 0);
  const c = md.calls.display[0];
  assert.equal(c.video, true);
  assert.equal(c.audio.echoCancellation, false);
  assert.equal(c.audio.noiseSuppression, false);
  assert.equal(c.audio.autoGainControl, false);
  assert.equal(c.systemAudio, 'include');
});

test('openSource: micrófono sin procesamiento de voz', async () => {
  const stream = fakeStream([fakeTrack('audio')]);
  const md = fakeDevices({ display: () => assert.fail('no debe compartir pantalla'), mic: () => stream });
  const res = await openSource('mic', md);
  assert.equal(res.kind, 'mic');
  assert.equal(res.stream, stream);
  assert.equal(res.notice, null);
  const c = md.calls.mic[0];
  assert.equal(c.audio.echoCancellation, false);
  assert.equal(c.audio.noiseSuppression, false);
  assert.equal(c.audio.autoGainControl, false);
});

test('openSource: cancelado vuelve al micrófono con aviso', async () => {
  const micStream = fakeStream([fakeTrack('audio')]);
  const md = fakeDevices({
    display: () => { const e = new Error('cancelado'); e.name = 'NotAllowedError'; throw e; },
    mic: () => micStream,
  });
  const res = await openSource('display', md);
  assert.equal(res.kind, 'mic');
  assert.equal(res.stream, micStream);
  nonEmpty(res.notice);
  assert.match(res.notice, /micrófono/);
});

test('openSource: compartido sin audio corta el video y vuelve al micrófono', async () => {
  const video = fakeTrack('video');
  const micStream = fakeStream([fakeTrack('audio')]);
  const md = fakeDevices({ display: () => fakeStream([video]), mic: () => micStream });
  const res = await openSource('display', md);
  assert.equal(video.stopped, 1);
  assert.equal(res.kind, 'mic');
  assert.equal(res.stream, micStream);
  assert.match(res.notice, /audio/);
});

test('openSource: si falla también el micrófono, rechaza con ese error', async () => {
  const micErr = new Error('sin micrófono');
  const md = fakeDevices({
    display: () => { const e = new Error('cancelado'); e.name = 'NotAllowedError'; throw e; },
    mic: () => { throw micErr; },
  });
  await assert.rejects(openSource('display', md), (e) => e === micErr);
});

test('onSourceEnded: llama una sola vez', () => {
  const audio = fakeTrack('audio');
  let n = 0;
  onSourceEnded(fakeStream([audio, fakeTrack('video')]), () => { n++; });
  audio.dispatchEvent(new Event('ended'));
  audio.dispatchEvent(new Event('ended'));
  assert.equal(n, 1);
});

test('onSourceEnded: la función devuelta desuscribe', () => {
  const audio = fakeTrack('audio');
  let n = 0;
  const off = onSourceEnded(fakeStream([audio]), () => { n++; });
  off();
  audio.dispatchEvent(new Event('ended'));
  assert.equal(n, 0);
});
