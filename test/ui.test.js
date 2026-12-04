// Revisa el diseño de la pantalla leyendo index.html y style.css como texto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pub = new URL('../public/', import.meta.url);
const read = (f) => readFileSync(new URL(f, pub), 'utf8');
const html = read('index.html');
const css = read('style.css');
const app = read('app.js');

// reglas CSS sueltas (sin las media queries) y bloques de cada media query
const mediaBlocks = [...css.matchAll(/@media([^{]*)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)]
  .map((m) => ({ query: m[1].trim(), body: m[2] }));
const topLevel = mediaBlocks.reduce((s, m) => s.replace(m.body, ''), css);
const rules = (src) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => ({ sel: m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(), body: m[2] }));
const rulesFor = (src, re) => rules(src).filter((r) => r.sel.split(',').some((s) => re.test(s.trim())));
const phone = mediaBlocks.find((m) => /max-width:\s*520px/.test(m.query));

test('sin scroll: alto 100dvh y overflow hidden', () => {
  const page = rulesFor(topLevel, /^(html|body|main)$/);
  assert.ok(page.some((r) => /(?:^|[\s;])(min-|max-)?height:\s*100dvh/.test(r.body)), 'falta height 100dvh');
  assert.ok(page.some((r) => /height:\s*100vh/.test(r.body)), 'falta respaldo 100vh');
  assert.ok(page.some((r) => /overflow(-y)?:\s*hidden/.test(r.body)), 'falta overflow hidden');
});

test('las ondas van arriba del contador y los controles', () => {
  const scope = html.indexOf('<canvas id="scope"');
  assert.ok(scope >= 0);
  assert.ok(scope < html.indexOf('class="counter"'));
  assert.ok(scope < html.indexOf('id="btnMic"'));
});

test('los botones y los ajustes están en la barra lateral', () => {
  assert.equal(html.match(/class="side"/g)?.length, 1);
  const open = html.indexOf('class="side"');
  const tag = html.lastIndexOf('<', open);
  const name = html.slice(tag + 1).match(/^\w+/)[0];
  const close = html.indexOf(`</${name}>`, open);
  assert.ok(close > open);
  const side = html.slice(open, close);
  for (const id of ['btnMic', 'fileInput', 'btnStop', 'btnNewSong', 'btnTap', 'btnAuto']) {
    assert.ok(side.includes(`id="${id}"`), `${id} no está en .side`);
  }
  assert.ok(side.includes('<details class="settings">'));
});

test('contador y barra lateral lado a lado, también en celular', () => {
  const stage = rulesFor(topLevel, /^\.stage$/);
  assert.ok(stage.some((r) => /display:\s*grid/.test(r.body)));
  const cols = stage.map((r) => r.body.match(/grid-template-columns:\s*([^;]+)/)?.[1]).find(Boolean);
  assert.ok(cols, 'falta grid-template-columns en .stage');
  assert.equal(cols.trim().split(/\s+(?![^(]*\))/).length, 2);
  for (const m of mediaBlocks) {
    for (const r of rulesFor(m.body, /^\.stage$/)) {
      const c = r.body.match(/grid-template-columns:\s*([^;]+)/)?.[1];
      if (c) assert.equal(c.trim().split(/\s+(?![^(]*\))/).length, 2, `${m.query} apila .stage`);
      assert.doesNotMatch(r.body, /display:\s*block|flex-direction:\s*column/);
    }
  }
});

test('botones más chicos', () => {
  for (const r of rulesFor(css, /\.tap\b/)) {
    assert.doesNotMatch(r.body, /font-size:\s*(18|20)px/, r.sel);
    assert.doesNotMatch(r.body, /width:\s*100%/, r.sel);
  }
  const sizes = rulesFor(css, /^\.side (button|\.tap)/)
    .flatMap((r) => [...r.body.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1])));
  assert.ok(sizes.length > 0, 'falta font-size para los botones de .side');
  for (const s of sizes) assert.ok(s < 16, `font-size ${s}px`);
});

test('el conteo y el BPM mantienen su tamaño', () => {
  const fs = (src, re) => rulesFor(src, re).map((r) => r.body.match(/font-size:\s*([^;]+)/)?.[1]?.trim()).filter(Boolean);
  assert.ok(phone, 'falta la media query de max-width: 520px');
  assert.deepEqual(fs(topLevel, /^\.big$/), ['140px']);
  assert.deepEqual(fs(phone.body, /^\.big$/), ['120px']);
  assert.deepEqual(fs(topLevel, /^\.cells span$/), ['22px']);
  assert.deepEqual(fs(phone.body, /^\.cells span$/), ['18px']);
  assert.deepEqual(fs(topLevel, /^\.bpm-big b$/), ['clamp(56px, 14vw, 88px)']);
});

test('index.html tiene todos los ids que usa app.js', () => {
  const ids = [...app.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 0);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `falta id="${id}"`);
});

test('VERSION del service worker subida', () => {
  const version = read('sw.js').match(/const VERSION = '([^']+)'/)[1];
  assert.notEqual(version, 'tiempo-v5');
});
