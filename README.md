# Tiempo — contador de salsa por micrófono

App web (Node + navegador) que escucha la música por el micrófono y **marca los pasos de salsa**
`1 2 3 · 5 6 7 ·` en pantalla. Todo el análisis corre en el navegador: el audio no sale de tu compu.

```bash
npm start                   # → http://localhost:3000
npm test                    # test con una señal de salsa sintética
```

Sin dependencias de npm (requiere Node ≥ 21.7). El micrófono funciona en `localhost`;
para usarlo desde el celular hace falta HTTPS (p. ej. `cloudflared tunnel` o `ngrok`).

En producción se despliega en Vercel: `vercel.json` sirve `public/` tal cual (sin build), con HTTPS,
sin caché para `sw.js` y con `Permissions-Policy: microphone=(self), display-capture=(self)`. Cada merge a `main` se publica solo.

## Cómo funciona

```
micrófono ─► AudioWorklet (FFT, spectral flux total + graves) ─► BeatTracker ─► reloj ─► UI 1..8
```

| Parte | Archivo | Qué hace |
|---|---|---|
| Servidor | `server.js` | Sólo sirve los archivos de `public/`. |
| Análisis | `public/onset-processor.js` | AudioWorklet: FFT 2048 / hop 512, flux espectral total y de graves (<180 Hz), y por banda: bajo 40–150 Hz, conga 200–400 Hz, campana/clave 2–5 kHz. |
| Pulso | `public/beat-tracker.js` | Tempo por autocorrelación (con armónicos), fase por filtro comb, reloj tipo PLL en el pulso de blanca; los conteos (corcheas, 2 por pulso) se derivan con `emitCounts`; un árbitro de octava elige 1, 2 o 4 conteos por pulso (margen 15 %, confirmado, sólo ≥2 si hay golpes a mitad de pulso). |
| El 1 | `public/downbeat.js` | Ubica el 1 con plantillas por banda en las 16 posiciones (medios conteos) del ciclo de 8 conteos; On1/On2 sólo cambia qué conteos se resaltan. |
| UI | `public/app.js` | Conteo visual 1..8 sobre los conteos, BPM de conteo (y del pulso chico), confianza del 1, clic opcional, “Marcar el 1”, On1/On2 (se recuerda), osciloscopio de onsets. |

### Que el número caiga justo con el golpe

- **Fase en vivo:** cuando el conteo está corrido se corrige entero en el próximo tiempo (un desfase grande,
  después de confirmarlo durante un tiempo), sin repetir ni saltear números; también entre conteos: ningún
  intervalo queda fuera de ½–1½ conteo.
- **Pausa de escucha:** en un break, sólo voces o ruido sigue contando parejo con el último tempo, sin corregir.
- **Demora del análisis:** el pico del flux de un golpe cae ~7 ms antes del golpe (la ventana de 2048 muestras
  lo ve antes de llegar a su centro); el tracker lo compensa y afina la fase por debajo de un frame.
- **Demora del micrófono:** con micrófono se resta la latencia de entrada que informa el navegador
  (`MediaTrackSettings.latency`, si es razonable) más un bloque del AudioWorklet (128 muestras).
  Lo que quede (parlantes, sala) se ajusta a mano con “Ajuste de latencia”.
- **Audio del dispositivo:** no pasa por el micrófono, así que sólo se resta el bloque del worklet; en cambio
  el conteo visual se atrasa la latencia de salida (lo que tardan los parlantes), igual que con un archivo.

### Fuente: micrófono o audio del dispositivo

El selector de la barra lateral elige de dónde se escucha (arranca en **Micrófono**). **Audio del dispositivo**
usa la captura de pantalla con audio de Chrome/Edge de computadora: se comparte una pestaña (o, en Windows,
todo el sonido del sistema) y se usa sólo el audio. En celulares, Safari y Firefox la opción aparece
deshabilitada con una explicación (`public/sources.js`). Si se cancela el diálogo, se comparte sin audio o
se deja de compartir, vuelve al micrófono y lo avisa. Cambiar de fuente con el conteo andando no lo reinicia:
sigue con el último tempo y se realinea con la fuente nueva (`BeatTracker.changeSource`).

### El “1”: la parte difícil

Encontrar el **pulso** es un problema resuelto; encontrar **dónde está el 1** (downbeat) en salsa no lo es:
los modelos genéricos fallan porque el acento de la salsa no cae en el 1 (bajo anticipado, conga en el 4, clave).
Por eso no se usa el acento de graves: se acumula la energía de ataques de tres bandas (bajo, conga abierta,
campana/clave) en las 16 posiciones del ciclo de 8 conteos y se compara con plantillas para las 8 rotaciones:
conga abierta en 4, 4½, 8, 8½; campana en 1, 3, 5, 7; bajo en 2½, 4, 6½, 8. Eso ubica el 1 módulo 4; la clave
3-2 (1, 2½, 4, 6, 7) decide entre el 1 y el 5 sólo si su detección tiene confianza (si no, se queda con el más
cercano al actual). Un cambio se confirma con 3 actualizaciones seguidas y se aplica cuando toca ese 1: el
próximo número que se ve es 1 y fuera de eso el conteo nunca vuelve atrás. La pantalla muestra la confianza
(“auto 72%”). Sigue existiendo **“Marcar el 1”**
(o barra espaciadora): tocás una vez sobre el 1, se fija en el conteo más cercano y queda fijo hasta “Volver a
1 automático”. En Ajustes, **On1/On2** sólo cambia
qué conteos se resaltan (1 y 5, o 2 y 6), no dónde está el 1.

## Cimática de arena (`chladni.html`)

Herramienta aparte, con acceso desde la barra lateral del contador. Simula una placa de aluminio de 1 mm
con arena, **cuadrada** (24 cm de lado) o **redonda** (24 cm de diámetro), con el selector “Placa”: cada
frecuencia excita el modo más cercano de esa placa y los granos se juntan en sus líneas nodales, con una
transición de 0.6 s al cambiar de figura (física en `public/chladni-core.js`). La placa cuadrada tiene todos
los modos (m,n,±) con 0 ≤ m ≤ n ≤ 12 sin figuras repetidas; la redonda, los modos de Bessel ○(d,c) con
d diámetros nodales (0–8) y c círculos nodales (0–5). Los dos catálogos están ordenados por frecuencia y
caen entre 20 Hz y ~13 kHz en las placas simuladas.
Se puede hacer sonar un tono (frecuencia, nota o barrido) o escuchar el micrófono o el audio del
dispositivo con el mismo selector de fuente del contador: la figura sigue el tono dominante y cada golpe
sacude la arena (`public/chladni-audio.js`).

Al revés, **foto → frecuencia**: subís o sacás una foto de una figura de Chladni y la herramienta la compara
con las figuras simuladas de las dos placas (tolera arena clara u oscura, giros, ruido y recortes;
`public/chladni-identify.js`). Primero hace un barrido grueso de todos los modos y después afina los
mejores, con plantillas que se calculan una sola vez. Muestra las **3 figuras más parecidas** con su
frecuencia en la placa simulada y el porcentaje de parecido: tocar una cambia la placa a su forma, la
muestra y la hace sonar. Si ninguna se parece de verdad (ruido, o un dibujo geométrico de escalones rectos
como una chakana, que una placa no produce) lo dice en vez de forzar una figura.
En una placa real la frecuencia depende del tamaño, el espesor y el material: en “Placa real” podés cargar
el lado o el diámetro, el espesor y el material, o una frecuencia que ya mediste de algún modo de la misma
forma, para estimarla. La foto se analiza en el navegador y no se sube a ningún servidor.

Aproximaciones físicas: la placa cuadrada usa la superposición clásica de cosenos de placa libre
(f ∝ m²+n², con un pequeño desempate para los modos degenerados y los «−»); la redonda usa
u = J_d(k·r)·cos(d·θ) con k en los ceros de J_d' y f ∝ k², sin los modos rígidos (0,0) y (1,0).
Son modelos de forma, no soluciones exactas de la placa libre: la frecuencia real es una estimación.

## Investigación: qué se puede reutilizar

### Detección de tempo / pulso en el navegador
- [realtime-bpm-analyzer](https://www.npmjs.com/package/realtime-bpm-analyzer) — sin dependencias, BPM en vivo desde micrófono. Sólo da BPM, **no la posición de los tiempos**.
- [essentia.js](https://mtg.github.io/essentia.js/docs/api/tutorial-2.%20Real-time%20analysis.html) — WASM de Essentia (MTG/UPF); tiene `RhythmExtractor2013`/`BeatTrackerMultiFeature`, más pensados para offline. Buena opción si se quieren features más ricas.
- [web-audio-beat-detector](https://www.npmjs.com/package/web-audio-beat-detector) — sólo sobre `AudioBuffer` (offline).
- [@audio/beat](https://github.com/audiojs/beat), [music-tempo](https://npmjs.com/package/music-tempo) (BeatRoot) — beat tracking en JS, no orientados a tiempo real.

Ninguna da pulso **+ fase en vivo** lista para usar, por eso el tracker está escrito a mano (~250 líneas).

### Pulso + downbeat con redes neuronales (siguiente paso para mejorar el “1”)
- [Beat This!](https://github.com/CPJKU/beat_this) (JKU, ISMIR 2024) — estado del arte en beat+downbeat, offline. Hay un
  [export ONNX para onnxruntime-web/WebGPU](https://huggingface.co/musetric/beat-this-onnx): correrlo cada ~5 s sobre los últimos ~15 s
  de micrófono es viable (hay que replicar el mel-espectrograma de entrada).
- [BeatNet](https://github.com/mjhydri/BeatNet) — beat/downbeat/métrica **online** (Python, red causal + filtro de partículas).
- [BEAST](https://github.com/WildHoneyPie/BEAST) — beat/downbeat online con transformer en streaming (ICASSP 2024).
- *Beat Tracking for Salsa Music* (Rapini & Jordanous, LAMIR/ISMIR 2024, [Kent](https://kar.kent.ac.uk/108524)) — dataset de 40 temas
  de salsa; los modelos re-entrenados con salsa mejoran mucho en beat **y downbeat**. Es la pista más directa para un “1” confiable.
- [Dataset “Salsa” (TISMIR 2024)](https://doaj.org/article/393c7ce2039d4e8dad5843c4c498a6d7) — 124 temas anotados por expertos (beats).
- [SalsaAsst (Rutgers)](https://www.winlab.rutgers.edu/~yychen/papers/SalsaAsst-%20Beat%20Counting%20System%20Empowered%20by%20Mobile%20Devices%20to%20Assist%20Salsa%20Dancers.pdf) — paper de un sistema móvil que hace exactamente esto.

### Identificación del tema (descartada por ahora)
- [AudD](https://docs.audd.io/) — POST simple, token `test` = 10 req/día, prueba con 300 requests; luego pago por uso.
- [ACRCloud](https://www.acrcloud.com) — alternativa comercial robusta (más configuración, firma HMAC).
- Shazam no tiene API pública oficial (sólo wrappers no oficiales).

### Apps existentes (para comparar)
- [Ritmo: Bachata & Salsa Counts](https://apps.apple.com/app/id6760730410) (iOS) — marca los 8 tiempos de temas que cargás.
- Apps de BPM por micrófono (Auto BPM, BPM Detect, etc.) — dan el tempo, no el 1.

## Ideas siguientes
1. Downbeat con Beat This! (ONNX/WebGPU) o un modelo fine-tuneado con los datasets de salsa.
2. Si alguna vez interesa saber qué tema suena: AudD o ACRCloud (ver arriba), con un proxy en `server.js` para no exponer el token.

## Tempo (BPM como Virtual DJ)
Cuenta 1 2 3 · 5 6 7 · sobre cualquier música. El BPM grande es el de **conteo** (lo que se baila: una salsa
va de ~150 a 250, típico 160–220) y entre paréntesis va el del pulso que sigue el reloj. El BPM del pulso sigue la convención del software de DJ: se busca entre
60 y 200 con preferencia alrededor de 100, y se favorece el pulso que tiene su subdivisión marcada. Así una salsa
que Virtual DJ lee 104,68 da un pulso de 104,68 (no 209, el doble, ni 140, el ritmo cruzado 4:3 de la percusión); house 128 da 128.

**Un tema = un tempo.** Los primeros ~10 s el tempo se afina; después queda fijo para todo el tema
(sólo ±4 %). Con el tempo fijo, el BPM exacto sale de una recta (mínimos cuadrados) sobre los beats observados:
a los ~20–25 s se muestra con dos decimales. Un tempo mal fijado sólo se corrige si otro es claramente más fuerte
durante 15 s. Se recalcula de cero con un silencio de 2 s (relativo al volumen del tema), el botón “Nuevo tema”
o ~10–20 s de otro tempo claro que no sea mitad/doble/3:2/4:3 del actual.
