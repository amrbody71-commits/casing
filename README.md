# CASING

[![The Great Pyramid half cased in white limestone at 817 BCE, mid-gesture](docs/hero.jpg)](https://casing.vercel.app)

**Control time with your hand.**

A webcam tracks one hand. The distance between your thumb and index fingertip
scrubs an image sequence forward and backward, so opening your hand builds the
Great Pyramid block by block, and closing it takes the pyramid back down to bare
desert. A date counts 2580 → 2560 BCE as you go.

Everything runs in the browser: one WebGL2 context, one shader, MediaPipe hand
tracking in a worker. No backend, no runtime AI calls, no build step, no external
software. On a phone, where hand tracking is not survivable, the same piece is
scrubbed by dragging a finger.

The project is named for its first subject — restoring the pyramids' lost white
limestone casing — which the construction sequence superseded. That scene is still
here at `?scene=legacy-frames`.

## Scenes

Nine subjects, each a folder of frames plus a manifest and **no code at all** —
the readout's semantics, the caption, the focal region, the plate aspect and the
credit all live in the manifest, which is what keeps the overlay free of any
knowledge of the subject.

| Scene | What your hand does | Notes |
|---|---|---|
| `build` *(default)* | bare plateau → the Great Pyramid, 2580–2560 BCE | 76 frames |
| `dubai` | 1984 → 2022, islands appear in the sea | 39 annual frames, snapped |
| `flower` | closed buds → open yellow flowers | 80 frames |
| `star-trails` | four hours of sky accumulating | zero measured reversal |
| `hair-ice` | bare branch → hair ice crystals | 0 px camera drift |
| `bubble-freeze` | a soap bubble frosts into ice ferns | |
| `dye-paper` | one dye drop spreads over white paper | best measured ramp |
| `ice-melt` | an ice ridge vanishes | readout counts down |
| `ink` | blue ink fills a tank | portrait plate |

Load one with `?scene=<name>`. Only `build`, `dubai` and `flower` are deployed;
the rest are in the repo.

### What makes a subject work

The control maps hand position onto frame index, so the sequence has to be
**monotonic**: the middle frame must genuinely be halfway between the ends. Any
element that moves out and returns — drifting clouds, a sweeping shadow, a flower
that opens and closes — breaks the sense that the hand is causing the change.

This is measured, not eyeballed. `tools/analyse_clip.py` scores reversal, hard
cuts, the evenness of the ramp and dead endpoint frames; `tools/measure_frames.py`
does the same for sources that arrive as stills. Six of seven stock "flower
blooming timelapse" clips failed. So did the raw Dubai series, at 98.6% reversal,
until the frames were radiometrically normalised — see
`assets/scenes/dubai/manifest.json`, whose `note` records the whole diagnosis.

---

## Layout

| Path | Purpose |
|---|---|
| `index.html` | The whole shell: palette tokens, main-thread import map, ready-state overlay. |
| `js/boot.js` | URL flags → capability gate (WebGL2, array-texture layers, secure context) → dynamic import of `app.js`. Feature-detects; never UA-sniffs. |
| `js/app.js` | The spine. One GL context, one rAF loop, one resize path. Owns `TIMELINE` and the house damping rule. Exports `renderNow()` / `probeCentrePixel()`. |
| `js/filter.js` | One Euro filter, physical-plausibility gate, velocity latch, Schmitt-triggered frame index. Shared by the worker and the pointer path. |
| `js/source-synth.js` | The `?hand=0` source. Synthesizes full 21-landmark arrays so the pointer path exercises byte-identical downstream logic. |
| `js/selftest.js` | `?check=1` invariants. |
| `js/hand.worker.js` | Camera → HandLandmarker → pinch ratio → filtered `t`. **Classic** worker, GPU delegate; read its header before touching it — it records three measured dead ends. |
| `js/source-hand.js` | Main-thread half: `getUserMedia`, track clone, transferred frame stream. |
| `js/preroll.js` | The recording gate: `BOOT → ASSETS → GL_WARM → MP_WARM → CALIBRATE → ARMED → [Space] → COUNTDOWN → LIVE`. |
| `js/readout.js` | Turns `t` into the label the overlay draws, per the manifest. The reason the overlay holds zero knowledge of the subject. |
| `js/report.js` | `?report=1` self-measurement. |
| `js/frames.js` `js/gl.js` | Frame manifest → `TEXTURE_2D_ARRAY` → single-program render. |
| `js/overlay.js` `js/tracking-panel.js` | Pinch rule, readout, skeleton panel. |
| `vendor/tasks-vision/` | Pinned MediaPipe. See `PROVENANCE.md` — version, model variant, and why it is vendored rather than CDN-loaded. |
| `assets/frames/` | Decimated WebP sequence + `manifest.json`. Committed; the deploy needs it. |
| `tools/serve.py` | No-store dev server. **Always develop through this** — see below. |
| `tools/build-frames.sh` | Source clip → cropped, decimated WebP sequence + manifest. |
| `tools/analyse_clip.py` | Scores a candidate clip for monotonicity. Run this before building frames from any generated video. |
| `BRIEF.md` `STORYBOARD.md` | What the piece is, and the beat-by-beat take checklist. |

## URL flags

| Flag | Effect |
|---|---|
| `?hand=0` | Drive `t` from the pointer instead of the camera. Synthesizes a full landmark array, so the whole chain downstream is exercised identically. |
| `?t=<0..1>` | Pin `t` exactly and hold. Deterministic renders for screenshot diffing. |
| `?auto=1` | Sweep `t` as a triangle wave. Unattended render checks. |
| `?debug=1` | HUD: fps, source, exact/smooth `t`, `dxHat`, context-lost. Landmark overlay once U7 lands. |
| `?panel=0` | Hide the tracking panel. Reserved for panel-free b-roll. |
| `?panel=right` | Move the tracking panel to the bottom-right. Which side reads better depends on where the plate's subject sits. |
| `?report=1` | Guided calibration pass that writes `shots/hand-report.json`. The camera path can only be exercised by a person with a hand in front of a lens, and an automated session cannot read their browser tab — so the page measures itself. |
| `?check=1` | Run `selftest.js` and report to the console + `window.__casingSelftest`. |
| `?rec=1` | Recording flow: hold at ARMED until Space, then count down. Without it the public flow auto-advances — a visitor has no way to know a keypress is expected. |

## Running it

```bash
python casing/tools/serve.py        # http://127.0.0.1:8777
```

**Use the dev server, not `file://` and not a LAN IP.** `file://` breaks import
maps, the frame-manifest fetch, and `getUserMedia` simultaneously, in three
unrelated-looking ways. `http://192.168.x.x` is not a secure context, so
`getUserMedia` is refused there too. Only `localhost` and `https` work.

The server sends `no-store` on everything. That is not belt-and-braces: with no
cache headers, Chrome applies heuristic caching to ES modules, so you edit a
module, reload, and the page silently runs the old code. It is invisible and it
costs an hour every time.

## Two environment constraints worth knowing before you debug anything

**A hidden or occluded browser pane never composites, so `requestAnimationFrame`
never fires.** Nothing that can only happen inside a rAF callback will happen in
a backgrounded or automated session, and `await`-ing such a thing hangs forever
rather than failing. This is why `renderNow()` and `probeCentrePixel()` are
synchronous and callable from anywhere. (`world-cams/js/capture.js` documents
the same constraint for its capture path — worth reading before doing any frame
capture here.)

**Capturing a WebGL canvas through the browser pane comes back black**, whatever
rendered. Verify pixels with `probeCentrePixel()` / `?check=1`, or blit the GL
canvas into a 2D canvas first. Relatedly, the context runs with
`preserveDrawingBuffer:false`, so a `readPixels` from outside the draw's own
call stack reads an already-swapped buffer and reports black — draw and read
together or not at all.

## Verify

```bash
python casing/tools/serve.py
```

then open `http://127.0.0.1:8777/?hand=0&check=1&debug=1`.

`window.__casingSelftest.failed` should be `0`. The checks cover landmark
validation, depth-invariance of the pinch metric, filter stillness and
responsiveness (including the beta-scaling trap), the impossible-jump gate, the
frame-latch dead band, `t` clamping, a non-black GL readback, and array-texture
capacity.

Performance is deliberately **not** asserted here. Headless and hidden-pane
Chrome fall back to software GL and will happily allocate a gigabyte at 4 fps
without reproducing anything that matters. Frame timing, texture residency, and
detect latency are verified by a human on the target laptop with `chrome://gpu`
open.

---

## Credits and licensing

The **code** in this repository is mine. The **footage is not**, and each scene's
`manifest.json` records its exact source, licence and processing in a `note` field.
Every scene also carries a `credit` string that the page renders on screen, so the
attribution survives into a screen recording rather than living only in a README.

| Scene | Source | Licence |
|---|---|---|
| `build` | Generated with Seedance 2.5 from the prompt in `tools/generate-build.md` | mine |
| `dubai` | [Google Earth Timelapse](https://developers.google.com/earth-engine/timelapse/videos), 39 annual Landsat/Copernicus composites | **CC BY 4.0 — requires the credit "Google Earth Timelapse (Google, Landsat, Copernicus)"** |
| `flower`, `dye-paper`, `ice-melt`, `ink`, `star-trails` | Pexels | Pexels License — free commercial use, no attribution required |
| `bubble-freeze`, `hair-ice`, `dough` | Pixabay | Pixabay Content License |
| `vendor/tasks-vision/` | MediaPipe Tasks Vision | Apache 2.0 — see `LICENSE` and `PROVENANCE.md` there |

Two things worth being precise about, because both are easy to get wrong:

- **Pexels and Pixabay are not CC0.** Both moved to custom licences in 2018. Free
  and commercial, no attribution needed, but redistribution of *unaltered* content
  is restricted — and this repo ships frames. Every shipped sequence is trimmed,
  decimated, re-encoded and in some cases cropped and tone-matched, which is why
  each manifest `note` states the processing applied.
- **Google Earth Timelapse is open but not public domain.** The underlying Landsat
  is USGS/NASA public domain; the annual cloud-free compositing and rendering is
  Google's, so the visible credit is a licence condition. If you reuse the `dubai`
  scene, keep it.

If you fork this and swap in your own footage, the manifest is the only place you
need to touch — and please keep the `note` and `credit` discipline. It is the
reason the licensing here is auditable rather than remembered.
