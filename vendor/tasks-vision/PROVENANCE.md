# Vendored: @mediapipe/tasks-vision

**Version pinned:** `1.0.1` — verified against the npm registry on 2026-08-17
(`npm view @mediapipe/tasks-vision dist-tags` → `latest: 1.0.1`). The `1.0.1-rc.*`
entries in the version list are nightlies; do not pin to one.

**License:** Apache-2.0 (Google LLC). See `LICENSE`.

**Source:** `npm pack @mediapipe/tasks-vision@1.0.1`, extracted.

| File | Origin |
|---|---|
| `vision_bundle.mjs` | package root |
| `vision.d.ts` | package root (types, dev reference only — not shipped code) |
| `wasm/vision_wasm_internal.{js,wasm}` | package `wasm/` (SIMD build) |
| `wasm/vision_wasm_nosimd_internal.{js,wasm}` | package `wasm/` (fallback) |
| `hand_landmarker.task` | `storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task` |

**Model variant:** `float16/1` — the **full** hand landmarker, 7.82 MB. Not the lite
variant. Recorded here because detect latency is the load-bearing assumption behind
the worker + CPU-delegate decision, and "which model was measured?" is unanswerable
later without this line.

## Why vendored rather than loaded from a CDN

Two reasons, both learned the hard way elsewhere:

1. **The deliverable is a one-take screen recording.** A CDN hiccup mid-take is a
   free single point of failure on an artifact that is a video, not a URL. Nothing
   in the runtime path touches the network.
2. **Version drift.** An unpinned jsDelivr specifier silently rolls forward. Bundle
   and WASM must be the *same* version — a mismatch produces cryptic runtime
   failures — so both are frozen here together.

## The import-map trap

`js/hand.worker.js` imports this bundle by **relative path**, not by bare specifier:

```js
import { HandLandmarker, FilesetResolver } from '../vendor/tasks-vision/vision_bundle.mjs';
```

Workers ignore the document's import map (still unshipped in Chrome as of Aug 2026),
so a bare `@mediapipe/tasks-vision` specifier throws at worker load. The `index.html`
import map governs main-thread imports only. The worker is the only consumer of this
package, so in practice the relative path is the one that matters.
