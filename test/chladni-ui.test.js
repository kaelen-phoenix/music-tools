// Revisa la pantalla de cimática leyendo chladni.html, chladni.js y style.css como texto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pub = new URL('../public/', import.meta.url);
const read = (f) => readFileSync(new URL(f, pub), 'utf8');
const index = read('index.html');
const html = read('chladni.html');
const js = read('chladni.js');
const css = read('style.css');

const mediaBlocks = [...css.matchAll(/@media([^{]*)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)]
  .map((m) => ({ query: m[1].trim(), body: m[2] }));
const topLevel = mediaBlocks.reduce((s, m) => s.replace(m.body, ''), css);
const rules = (src) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => ({ sel: m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(), body: m[2] }));
const rulesFor = (src, re) => rules(src).filter((r) => r.sel.split(',').some((s) => re.test(s.trim())));
const columns = (body) => body.match(/grid-template-columns:\s*([^;]+)/)?.[1]?.trim().split(/\s+(?![^(]*\))/).length;

function sideBlock() {
  const open = html.indexOf('class="side"');
  const tag = html.lastIndexOf('<', open);
  const name = html.slice(tag + 1).match(/^\w+/)[0];
  return html.slice(open, html.indexOf(`</${name}>`, open));
}

test('enlaces entre el contador y la cimática', () => {
  assert.match(index, /href="chladni\.html"/);
  assert.match(html, /href="index\.html"/);
  assert.match(html, /<script type="module" src="chladni\.js"><\/script>/);
  assert.equal(index.match(/class="side"/g)?.length, 1);
  assert.equal(html.match(/class="side"/g)?.length, 1);
});

test('chladni.html tiene todos los ids que usa chladni.js', () => {
  const ids = [...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 0);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `falta id="${id}"`);
});

test('controles de sonido en .side y la placa afuera', () => {
  const side = sideBlock();
  for (const id of ['freq', 'note', 'btnTone', 'sweepFrom', 'sweepTo', 'btnSweep', 'source', 'sourceHint', 'btnListen']) {
    assert.ok(side.includes(`id="${id}"`), `${id} no está en .side`);
  }
  assert.ok(!side.includes('id="plate"'));
  assert.match(html, /<canvas id="plate"/);
  const select = side.slice(side.indexOf('<select id="source"'), side.indexOf('</select>', side.indexOf('<select id="source"')));
  assert.match(select, /<option value="mic"[^>]*>/);
  assert.match(select, /<option value="display"[^>]*>/);
});

test('reusa el selector de fuente de sources.js', () => {
  assert.match(js, /from '\.\/sources\.js'/);
  for (const fn of ['openSource', 'pickSource', 'displayAudioSupport']) assert.match(js, new RegExp(`\\b${fn}\\b`));
  assert.match(js, /openSource\(pickSource\(/);
});

test('usa la física, la transición y los golpes', () => {
  assert.match(js, /from '\.\/chladni-core\.js'/);
  assert.match(js, /from '\.\/chladni-audio\.js'/);
  assert.match(js, /blendField\(/);
  assert.match(js, /stepGrains\(/);
  assert.match(js, /dominantFrequency\(/);
  assert.match(js, /createOnsetDetector\(/);
  assert.match(js, /kick/);
});

test('foto → frecuencia: subir, sacar con la cámara y datos de placa real', () => {
  assert.match(html, /<input[^>]*accept="image\/\*"/);
  assert.match(html, /<input[^>]*capture="environment"/);
  const side = sideBlock();
  for (const id of ['photoInput', 'photoCamera', 'btnPhotoPlay']) assert.ok(side.includes(`id="${id}"`), `${id} no está en .side`);
  for (const id of ['plateSide', 'plateThickness', 'plateMaterial', 'calFreq']) assert.ok(html.includes(`id="${id}"`), `falta ${id}`);
  for (const id of ['photoMatches', 'realFreq', 'btnPhotoPlay']) assert.ok(html.includes(`id="${id}"`), `falta ${id}`);
  assert.ok(!side.includes('id="photoMatches"'), 'photoMatches no va en .side');
  const text = html.replace(/<[^>]+>/g, ' ');
  for (const w of ['diámetro', 'tamaño', 'espesor', 'material']) assert.match(text, new RegExp(w));
  assert.match(text, /no se sube/);
});

test('selector de forma de placa en .side', () => {
  const side = sideBlock();
  assert.match(side, /id="plateShape"/);
  const select = side.slice(side.indexOf('id="plateShape"'), side.indexOf('</select>', side.indexOf('id="plateShape"')));
  assert.match(select, /<option value="square"[^>]*>\s*Cuadrada/);
  assert.match(select, /<option value="round"[^>]*>\s*Redonda/);
  assert.match(js, /import \{[^}]*\bROUND_MODES\b[^}]*\} from '\.\/chladni-core\.js'/);
  assert.match(js, /\$\('plateShape'\)/);
  assert.match(js, /modeForFrequency\([^)]*,\s*shape\)/);
  assert.match(js, /createGrains\([^)]*round/);
  assert.match(js, /stepGrains\([^)]*round/);
});

test('las 3 figuras más parecidas, tocables, y el aviso cuando no hay figura', () => {
  assert.match(js, /\.matches\.forEach\(/);
  assert.match(js, /similarity \* 100/);
  assert.match(js, /○\(/);
  const warn = js.indexOf('Ninguna figura de placa se parece a esta imagen');
  assert.ok(warn > 0, 'falta el aviso');
  const guard = js.lastIndexOf('recognized', warn);
  assert.ok(guard > 0 && warn - guard < 400, 'el aviso no depende de recognized');
});

test('los inputs de frecuencia cubren las dos placas simuladas', async () => {
  const core = await import('../public/chladni-core.js');
  const maxes = ['freq', 'sweepFrom', 'sweepTo']
    .map((id) => Number(html.match(new RegExp(`id="${id}"[^>]*max="(\\d+)"`))[1]));
  const top = Math.max(...maxes);
  assert.equal(Number(js.match(/const MAX_HZ = (\d+)/)[1]), top);
  const freqs = [
    ...core.MODES.map((d) => core.modeFrequency(d, core.plateBase(core.SIM_PLATE))),
    ...core.ROUND_MODES.map((d) => core.modeFrequency(d, core.plateBase(core.SIM_ROUND_PLATE, 'round'))),
  ];
  for (const f of freqs) assert.ok(f >= 20 && f <= top, `${f} Hz fuera de rango`);
});

test('la foto se analiza en el navegador', () => {
  assert.match(js, /from '\.\/chladni-identify\.js'/);
  assert.match(js, /getImageData\(/);
  assert.match(js, /identifyMode\(/);
  assert.match(js, /realFrequency\(/);
});

test('sin red', () => {
  for (const f of ['chladni.js', 'chladni-core.js', 'chladni-identify.js', 'chladni-audio.js']) {
    assert.doesNotMatch(read(f), /fetch\(|XMLHttpRequest|sendBeacon|WebSocket/, f);
  }
});

test('placa y barra lado a lado, también en celular y acostado', () => {
  const top = rulesFor(topLevel, /^\.chladni \.lab$/);
  assert.ok(top.some((r) => /display:\s*grid/.test(r.body)));
  assert.equal(top.map((r) => columns(r.body)).find(Boolean), 2);
  for (const q of [/max-width:\s*520px/, /max-height:\s*500px/]) {
    const blocks = mediaBlocks.filter((m) => q.test(m.query));
    assert.ok(blocks.length > 0, `falta la media query ${q}`);
    const cols = blocks.flatMap((b) => rulesFor(b.body, /^\.chladni \.lab$/)).map((r) => columns(r.body)).find(Boolean);
    assert.equal(cols, 2, `${q} no deja 2 columnas`);
  }
  for (const m of mediaBlocks) {
    for (const r of rulesFor(m.body, /^\.chladni \.lab$/)) assert.doesNotMatch(r.body, /display:\s*block|flex-direction:\s*column/);
  }
});

test('botones y selectores chicos', () => {
  const sizes = rulesFor(css, /^\.chladni \.side (button|select|input)/)
    .flatMap((r) => [...r.body.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1])));
  assert.ok(sizes.length >= 3);
  for (const s of sizes) assert.ok(s < 16, `font-size ${s}px`);
});

test('sin scroll: usa las reglas compartidas de main', () => {
  assert.match(html, /<main class="chladni">/);
  for (const r of rulesFor(css, /\.chladni/)) assert.doesNotMatch(r.body, /overflow(-y)?:\s*(auto|scroll)|height:\s*\d{3,}px/, r.sel);
});

test('funciona sin conexión', () => {
  const sw = read('sw.js');
  for (const f of ['chladni.html', 'chladni.js', 'chladni-core.js', 'chladni-identify.js', 'chladni-audio.js']) {
    assert.ok(sw.includes(`'${f}'`), `falta ${f} en sw.js`);
  }
  assert.notEqual(sw.match(/const VERSION = '([^']+)'/)[1], 'tiempo-v12');
});
