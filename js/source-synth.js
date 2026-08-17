/**
 * source-synth.js — the ?hand=0 source.
 *
 * This does NOT inject a bare t. It synthesizes a full 21-landmark array with
 * the thumb tip (4) and index tip (8) separated according to pointer position,
 * and the palm reference landmarks (0/5/9/13/17) at fixed positions. The array
 * then goes through the SAME pinch metric, the SAME One Euro filter, the same
 * velocity gate and the same latch that the camera path uses.
 *
 * That matters more than it looks. The developer has no webcam in the loop, so
 * this is the only path by which the normalization math, the filter tuning,
 * the gates, and the latch get exercised at all. A fallback that shortcut
 * straight to `TIMELINE.exact = pointerX` would verify the renderer and
 * nothing else, and every genuinely tricky bug in this project lives upstream
 * of the renderer.
 *
 * Landmark indices (MediaPipe hand model):
 *   0 wrist · 4 thumb tip · 8 index tip · 5/9/13/17 finger MCPs
 */

import { OneEuro } from './filter.js';
import { clamp01 } from './app.js';

/** Metacarpal span (index MCP ↔ pinky MCP) in the synthetic hand's units.
 *  Real hands run ~7.5–8.5 cm; the exact number does not matter because the
 *  metric is a ratio, but keeping it life-sized keeps the ratio range honest. */
const SYNTH_PALM = 0.08;

/** Aperture at full closure. Landmarks sit at fingertip CENTRES, so a fully
 *  pinched hand reads ~1.5–2.5 cm, never 0 — the metric has a hard floor and
 *  code that assumes it reaches zero will mis-map the bottom of the range. */
const SYNTH_MIN_APERTURE = 0.020;
const SYNTH_MAX_APERTURE = 0.115;   // ~11.5 cm thumb-to-index spread

/**
 * The pinch metric, shared in spirit with the worker path: aperture divided by
 * a rigid palm span so it survives the hand moving toward or away from the
 * camera.
 *
 * The camera path uses worldLandmarks (metres, 3D) for this. Two reasons it
 * must NOT use raw normalized image coordinates: `.x` is relative to image
 * WIDTH and `.y` to image HEIGHT, so on a 1280×720 frame a horizontal and a
 * vertical centimetre differ by 1.78× — and that does not cancel in the ratio,
 * because the pinch axis is frequently perpendicular to the palm axis. Rotating
 * the hand 90° would swing t by up to 1.8× with no change in actual aperture.
 * The reference span is 5↔17 rather than 0↔9 because the wrist (0) is one of
 * the jitteriest landmarks in the model, and it has no business in a denominator.
 */
export function pinchRatio(lm) {
  const d = (a, b) => Math.hypot(
    lm[a].x - lm[b].x,
    lm[a].y - lm[b].y,
    (lm[a].z ?? 0) - (lm[b].z ?? 0),
  );
  const span = d(5, 17);
  if (!(span > 1e-6)) return null;
  return d(4, 8) / span;
}

/** Build a plausible 21-landmark array for a given aperture, in metres. */
function synthesizeHand(aperture) {
  const L = () => ({ x: 0, y: 0, z: 0 });
  const lm = Array.from({ length: 21 }, L);

  // Palm: a fixed rigid frame. 5 (index MCP) and 17 (pinky MCP) define the
  // reference span the metric divides by.
  lm[0]  = { x: 0,               y: 0.09,  z: 0 };   // wrist
  lm[5]  = { x: -SYNTH_PALM / 2, y: 0,     z: 0 };   // index MCP
  lm[9]  = { x: -SYNTH_PALM / 6, y: 0.004, z: 0 };   // middle MCP
  lm[13] = { x:  SYNTH_PALM / 6, y: 0.004, z: 0 };   // ring MCP
  lm[17] = { x:  SYNTH_PALM / 2, y: 0,     z: 0 };   // pinky MCP

  // Thumb tip and index tip separate symmetrically about the palm centre, so
  // aperture maps directly onto d(4,8).
  lm[4] = { x: -aperture / 2, y: -0.03, z: 0 };
  lm[8] = { x:  aperture / 2, y: -0.05, z: 0 };

  // Remaining joints are interpolated filler — nothing reads them, but the
  // array must be shape-valid so it passes the same validation as a real one.
  for (const i of [1, 2, 3, 6, 7, 10, 11, 12, 14, 15, 16, 18, 19, 20]) {
    lm[i] = { x: 0, y: 0.02, z: 0 };
  }
  return lm;
}

/** Shape validation applied identically to synthetic and real landmark sets. */
export function isValidLandmarkSet(lm) {
  if (!Array.isArray(lm) || lm.length !== 21) return false;
  return lm.every((p) => p
    && Number.isFinite(p.x) && Number.isFinite(p.y)
    && (p.z === undefined || Number.isFinite(p.z)));
}

export function createSynthSource(TIMELINE, { flags }) {
  const filter = new OneEuro();
  const frameEl = document.getElementById('frame');

  let dragging = false;
  let pointerT = 0;
  /** Last time a NEW sample was produced. The filter must be fed the measured
   *  interval between accepted samples, never a hardcoded 1/60 — and on the
   *  camera path it must only see genuinely new camera frames. A 60 Hz rAF over
   *  a 30 Hz camera means half the samples are duplicates, and feeding an
   *  unchanged value drives dx/dt to 0 every other tick, collapsing the
   *  adaptive term into exactly the fixed lowpass the beta tuning exists to
   *  avoid. Same failure, different cause, identical symptom. */
  let lastSampleTime = 0;
  let lastPointerT = null;

  const pointerToT = (clientX) => {
    const r = frameEl.getBoundingClientRect();
    return clamp01((clientX - r.left) / Math.max(1, r.width));
  };

  const onDown = (e) => { dragging = true; pointerT = pointerToT(e.clientX); };
  const onMove = (e) => { if (dragging) pointerT = pointerToT(e.clientX); };
  const onUp = () => { dragging = false; };

  if (flags.t === null && !flags.auto) {
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // Manual latch + nudge. Ten lines that de-risk a take more than any amount
  // of filter tuning.
  const onKey = (e) => {
    if (e.key === 'l' || e.key === 'L') filter.setManualLatch(!filter.latched);
  };
  window.addEventListener('keydown', onKey);

  return {
    kind: 'synth',

    update(dt, now) {
      // ?t=<v> pins t exactly and bypasses the filter — deterministic renders
      // for screenshot diffing.
      if (flags.t !== null) {
        TIMELINE.exact = flags.t;
        TIMELINE.smooth = flags.t;
        TIMELINE.velocity = 0;
        TIMELINE.source = 'pinned';
        return;
      }

      // ?auto=1 sweeps a triangle wave for unattended render checks.
      if (flags.auto) {
        const period = 6000;
        const phase = (now % period) / period;
        pointerT = phase < 0.5 ? phase * 2 : 2 - phase * 2;
      }

      // Only produce a sample when the input actually changed, mirroring the
      // camera path's new-frame gate.
      const changed = lastPointerT === null || Math.abs(pointerT - lastPointerT) > 1e-6;
      if (!changed && !filter.latched) {
        TIMELINE.velocity = filter.dxHat;
        TIMELINE.latched = filter.latched;
        return;
      }

      const sampleDt = lastSampleTime ? (now - lastSampleTime) / 1000 : dt;
      lastSampleTime = now;
      lastPointerT = pointerT;

      const aperture = SYNTH_MIN_APERTURE
        + (SYNTH_MAX_APERTURE - SYNTH_MIN_APERTURE) * pointerT;
      const lm = synthesizeHand(aperture);
      if (!isValidLandmarkSet(lm)) return;

      const ratio = pinchRatio(lm);
      if (ratio === null) return;

      // Map the ratio's usable range onto [0,1]. On the camera path these
      // bounds come from runtime calibration instead of constants, because
      // hand size and camera FOV vary far too much to hardcode.
      const RATIO_MIN = SYNTH_MIN_APERTURE / SYNTH_PALM;
      const RATIO_MAX = SYNTH_MAX_APERTURE / SYNTH_PALM;
      const norm = clamp01((ratio - RATIO_MIN) / (RATIO_MAX - RATIO_MIN));

      TIMELINE.exact = filter.filter(norm, sampleDt);
      TIMELINE.velocity = filter.dxHat;
      TIMELINE.latched = filter.latched;
    },

    /**
     * Screen-space landmarks for the overlay, so the pinch rule and the debug
     * skeleton are visible and testable on the pointer path too. The metric
     * runs on the metre-space array above; these are the display coordinates,
     * placed around the pointer so the rule tracks it the way it will track a
     * real hand.
     */
    get diagnostics() {
      const spread = 0.06 + 0.30 * pointerT;   // normalized rule length
      const cx = pointerT;                     // rule follows the pointer
      const cy = 0.5;
      const lm = Array.from({ length: 21 }, (_, i) => {
        if (i === 4) return { x: cx - spread / 2, y: cy + 0.03 };
        if (i === 8) return { x: cx + spread / 2, y: cy - 0.03 };
        // Palm reference points, fanned out so the debug skeleton looks like a
        // hand rather than a pile of dots at one coordinate.
        const k = (i % 5) / 5;
        return { x: cx - 0.06 + k * 0.12, y: cy + 0.10 + (i % 4) * 0.015 };
      });
      // MediaPipe reports normalized x mirrored relative to what the overlay
      // expects, and the overlay un-mirrors it. Pre-mirror here so both paths
      // hand the overlay the same convention.
      const mirrored = lm.map((p) => ({ x: 1 - p.x, y: p.y }));
      return {
        present: true,
        landmarks: mirrored,
        raw: null,
        latency: { last: 0, avg: 0, max: 0 },
        calib: null,
        error: null,
      };
    },

    /** Exposed for selftest.js. */
    _filter: filter,

    dispose() {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey);
    },
  };
}
