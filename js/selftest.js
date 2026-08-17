/**
 * selftest.js — ?check=1 invariants.
 *
 * These are the checks that CAN run headlessly. Deliberately not here: any
 * performance claim. Headless Chrome falls back to SwiftShader (software GL)
 * and will cheerfully allocate a gigabyte and render at 4 fps without ever
 * reproducing the GPU behaviour that matters, so a green run here says nothing
 * about frame timing or texture residency on the real laptop. Those are
 * verified by a human with chrome://gpu open — see the U4 exit gate.
 */

import { OneEuro, FrameLatch } from './filter.js';
import { pinchRatio, isValidLandmarkSet } from './source-synth.js';

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  return pass;
};

/** Feed a constant value through the filter for a while and report the drift. */
function settle(filter, value, seconds, dt = 1 / 30) {
  let out = 0;
  for (let elapsed = 0; elapsed < seconds; elapsed += dt) {
    out = filter.filter(value, dt);
  }
  return out;
}

export async function runSelftest({ gl, TIMELINE, flags, state }) {
  // ── Landmark + metric ───────────────────────────────────────────────────
  {
    const { createSynthSource } = await import('./source-synth.js');
    // Build a synthetic set through the public path by borrowing the module's
    // own validator; a malformed set is the failure we care about.
    const good = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
    check('landmark validator accepts a well-formed 21-set', isValidLandmarkSet(good));
    check('landmark validator rejects a short set', !isValidLandmarkSet(good.slice(0, 20)));
    check('landmark validator rejects NaN', !isValidLandmarkSet(
      good.map((p, i) => (i === 4 ? { x: NaN, y: 0, z: 0 } : p)),
    ));
    void createSynthSource;
  }

  // ── Pinch metric is scale-invariant ─────────────────────────────────────
  // The whole point of dividing by the palm span: doubling every coordinate
  // (hand twice as close to the camera) must not move the ratio.
  {
    const near = [];
    for (let i = 0; i < 21; i++) near.push({ x: 0, y: 0, z: 0 });
    near[4] = { x: -0.03, y: 0, z: 0 };
    near[8] = { x: 0.03, y: 0, z: 0 };
    near[5] = { x: -0.04, y: 0, z: 0 };
    near[17] = { x: 0.04, y: 0, z: 0 };
    const far = near.map((p) => ({ x: p.x * 2, y: p.y * 2, z: p.z * 2 }));
    const rn = pinchRatio(near);
    const rf = pinchRatio(far);
    check(
      'pinch ratio is scale-invariant (depth)',
      Math.abs(rn - rf) < 1e-9,
      `near=${rn?.toFixed(6)} far=${rf?.toFixed(6)}`,
    );
  }

  // ── One Euro: holds still ───────────────────────────────────────────────
  {
    const f = new OneEuro();
    settle(f, 0.5, 2);
    const before = f.filter(0.5, 1 / 30);
    const after = settle(f, 0.5, 1);
    check(
      'filter is dead still on a constant signal',
      Math.abs(after - before) < 1e-6,
      `drift=${Math.abs(after - before).toExponential(2)}`,
    );
    check('velocity latch engaged while still', f.latched === true);
  }

  // ── One Euro: rejects an impossible jump ────────────────────────────────
  {
    const f = new OneEuro();
    settle(f, 0.2, 1);
    const held = f.filter(0.2, 1 / 30);
    const afterJump = f.filter(0.95, 1 / 30);   // 0.75 in one frame — impossible
    check(
      'filter rejects a physically impossible jump',
      f.rejected > 0 && Math.abs(afterJump - held) < 0.05,
      `rejected=${f.rejected}`,
    );
  }

  // ── One Euro: tracks a real movement without mud ────────────────────────
  // Guards the beta-scaling trap: with the published pixel-scale beta this
  // lands far short and the piece feels laggy for no visible reason.
  {
    const f = new OneEuro();
    settle(f, 0, 1);
    f.setManualLatch(false);
    let v = 0;
    const dt = 1 / 30;
    // Sweep 0 -> 1 over ~0.35 s, the speed of a deliberate pinch.
    for (let i = 0; i < Math.round(0.35 / dt); i++) {
      v = f.filter((i + 1) / Math.round(0.35 / dt), dt);
    }
    check(
      'filter follows a 0.35s full-range sweep',
      v > 0.8,
      `reached ${v.toFixed(3)} (mud would sit well under 0.8)`,
    );
    check('filter does not overshoot past 1', v <= 1.0001, `v=${v.toFixed(4)}`);
  }

  // ── Frame latch dead band ───────────────────────────────────────────────
  {
    const l = new FrameLatch();
    l.update(10.0);
    const jitter = l.update(10.3);   // inside the dead band
    check('frame latch absorbs sub-deadband jitter', jitter === 10.0, `got ${jitter}`);
    const moved = l.update(11.2);    // outside
    check('frame latch follows a real move', moved === 11.2, `got ${moved}`);
  }

  // ── TIMELINE clamping ───────────────────────────────────────────────────
  check(
    'TIMELINE.smooth stays within [0,1]',
    TIMELINE.smooth >= 0 && TIMELINE.smooth <= 1,
    `smooth=${TIMELINE.smooth}`,
  );

  // ── GL canvas is not black ──────────────────────────────────────────────
  // readPixels rather than a screenshot: the browser pane cannot composite a GL
  // canvas, so visual capture always comes back black regardless of what
  // rendered. The probe runs inside app.js's rAF, synchronously after the draw
  // — outside it, preserveDrawingBuffer:false means we would be reading an
  // already-swapped buffer and would get a false black.
  {
    const { probeCentrePixel } = await import('./app.js');
    const px = probeCentrePixel();
    const lit = px && px[0] + px[1] + px[2] > 12;
    check(
      'GL canvas centre pixel is not black',
      !!lit,
      px ? `rgba=${Array.from(px)}` : 'no live GL context',
    );
  }

  // ── Array-texture capacity ──────────────────────────────────────────────
  {
    const layers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
    check('array texture supports >= 36 layers', layers >= 36, `max=${layers}`);
  }

  // ── Frame store ─────────────────────────────────────────────────────────
  if (state.renderer && state.renderer.count > 0) {
    const app = await import('./app.js');
    const { layerFor } = await import('./frames.js');
    const N = state.renderer.count;
    const man = state.manifest;

    check('manifest count matches uploaded layers', man.count === N, `${man.count} vs ${N}`);

    const mib = state.renderer.residentBytes / (1024 ** 2);
    check('resident texture memory under 300 MiB', mib < 300, `${mib.toFixed(0)} MiB, ${N} layers`);

    // t -> layer mapping at the endpoints and midpoint.
    check('t=0 maps to layer 0', layerFor(0, N) === 0);
    check(`t=1 maps to layer ${N - 1}`, layerFor(1, N) === N - 1);
    check('t=0.5 maps to the midpoint', Math.abs(layerFor(0.5, N) - (N - 1) / 2) < 1e-9);

    // Read the frame-index tag the placeholder bakes into the top-left patch
    // (red = index * step). This proves which layer the sampler actually
    // fetched — the only way to verify the mapping without a screenshot, which
    // this pane cannot produce for a GL canvas.
    const tag = man.indexTag;
    if (tag) {
      // The index tag is a measurement instrument, not content, and it sits in
      // a frame corner — exactly where the vignette is strongest. Reading it
      // through the grade turned frame 31 into a reported 27 (217 * ~0.87 =
      // 190, and 190/7 = 27.1). Neutralize the grade for the duration of these
      // reads and restore it afterwards.
      const gr = state.renderer.grade;
      const saved = { grain: gr.grain, vignette: gr.vignette };
      gr.grain = 0;
      gr.vignette = 0;
      TIMELINE.velocity = 0;

      const readIndexAt = (t) => {
        TIMELINE.exact = t;
        TIMELINE.smooth = t;
        const px = app.probeTopLeft();
        return px ? Math.round(px[tag.channel] / tag.step) : null;
      };
      const first = readIndexAt(0);
      const last = readIndexAt(1);
      check('layer 0 renders frame 0', first === 0, `tag read ${first}`);
      check(`layer ${N - 1} renders frame ${N - 1}`, last === N - 1, `tag read ${last}`);

      // Ghost test. Hold t exactly between two frames; the placeholder's
      // descending bar makes a linear blend visible as TWO bars. On real
      // footage this is the double-exposure artifact that decimating a clip
      // with discrete moving objects produces, so the check is the gate on
      // clip selection, not a formality.
      const between = (0.5 / (N - 1)) + 0;   // halfway between layers 0 and 1
      TIMELINE.exact = between;
      TIMELINE.smooth = between;
      const mid = app.probeTopLeft();
      const midIdx = mid ? mid[tag.channel] / tag.step : null;
      // Expect ~0.43, not 0.50, and that is correct: the tag steps by 7 per
      // frame, so an even blend of layers 0 and 1 is mix(0, 7, 0.5) = 3.5,
      // which an RGBA8 framebuffer stores as 3 -> 3/7 = 0.429. The band is wide
      // enough to accept that quantization while still failing hard if the
      // sampler snaps to one layer (0.0 or 1.0).
      check(
        'half-frame hold blends adjacent layers (no snap)',
        midIdx !== null && midIdx > 0.2 && midIdx < 0.8,
        `blended tag index ${midIdx?.toFixed(3)} — ~0.43 expected (8-bit quantized), 0 or 1 = snapping`,
      );

      // Determinism with the grade still neutralized: same t, identical pixels.
      TIMELINE.exact = 0.42; TIMELINE.smooth = 0.42;
      const a = app.probeCentrePixel();
      const b = app.probeCentrePixel();
      check(
        'repeated probe at the same t is byte-identical',
        a && b && a.every((v, i) => v === b[i]),
        a ? `rgba=${Array.from(a)}` : 'no pixels',
      );

      // ── Grade behaviour ─────────────────────────────────────────────────
      // Grain must be measurable (an invisible grade is a dead uniform) and
      // deterministic per layer rather than per wall-clock frame (animated
      // grain shimmers on a held frame and wrecks encoder bitrate in post).
      const ungrained = app.probeOffCentrePixel();
      gr.grain = saved.grain;
      const grained1 = app.probeOffCentrePixel();
      const grained2 = app.probeOffCentrePixel();

      const delta = ungrained && grained1
        ? Math.abs(grained1[0] - ungrained[0]) + Math.abs(grained1[1] - ungrained[1])
        : 0;
      check(
        'grain measurably perturbs the plate',
        delta >= 1,
        `channel delta ${delta} (0 = grain uniform is dead)`,
      );
      check(
        'grain is layer-seeded, not time-seeded',
        grained1 && grained2 && grained1.every((v, i) => v === grained2[i]),
        grained1 ? `rgba=${Array.from(grained1)}` : 'no pixels',
      );

      // Displacement must be wired to speed. Measured over a grid rather than
      // one point: the offset is radial, so at mid-height it is purely
      // horizontal, and the placeholder's bar spans the full width — a sideways
      // shift across it is invisible. A grid finds the change wherever the
      // plate's geometry actually exposes it.
      gr.grain = 0;
      TIMELINE.exact = 0.5; TIMELINE.smooth = 0.5;
      TIMELINE.velocity = 0;
      const gridStill = app.probeGrid();
      TIMELINE.velocity = 2.0;
      const gridMoving = app.probeGrid();
      let gridDelta = 0;
      let changedCells = 0;
      if (gridStill && gridMoving) {
        for (let i = 0; i < gridStill.length; i += 4) {
          const d = Math.abs(gridStill[i] - gridMoving[i])
            + Math.abs(gridStill[i + 1] - gridMoving[i + 1])
            + Math.abs(gridStill[i + 2] - gridMoving[i + 2]);
          gridDelta += d;
          if (d > 0) changedCells++;
        }
      }
      check(
        'scrub speed displaces the image',
        gridDelta >= 3,
        `total grid delta ${gridDelta} across ${changedCells} cells (0 = speed uniform is dead)`,
      );

      // Restore.
      gr.grain = saved.grain;
      gr.vignette = saved.vignette;
      TIMELINE.velocity = 0;
    }
  } else {
    check(
      'frame sequence loaded',
      false,
      state.frameLoadError || 'no renderer — run tools/make_placeholder_frames.py',
    );
  }

  const failed = results.filter((r) => !r.pass);
  const line = `[casing selftest] ${results.length - failed.length}/${results.length} passed`;
  if (failed.length) {
    console.error(line);
    for (const f of failed) console.error(`  FAIL  ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
  } else {
    console.info(line);
  }
  for (const r of results) {
    if (r.pass) console.debug(`  ok    ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  }

  // Expose for programmatic reads from the dev harness.
  window.__casingSelftest = { results, failed: failed.length };
  return { results, failed: failed.length };
}
