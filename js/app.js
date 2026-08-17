/**
 * app.js — the spine. One GL context, one rAF loop, one resize path.
 *
 * Owns TIMELINE, the shared mutable progress object every other module reads.
 *
 * TIMELINE follows the contract in omr/js/scroll.js, with one deliberate
 * narrowing: omr arbitrates FOUR concurrent time movers (scroll, drag, focus,
 * cinema) and needs setExternal/syncTo to trade ownership at runtime. CASING
 * has exactly ONE writer, chosen at boot — the hand worker, or the pointer
 * synth under ?hand=0 — and the camera-denied fallback resolves before the
 * first frame, so no runtime handoff ever occurs. Copying omr's arbitration
 * machinery here would be abstraction with a single consumer.
 *
 * What DOES transfer from omr is the house damping rule, and it is not
 * optional: every decay is `1 - Math.exp(-lambda * dt)`. Per-frame `v *= k`
 * multipliers are banned because they silently change behaviour with frame
 * rate — the same code feels different at 60fps and 144fps, and worse, feels
 * different while a screen recorder is stealing frames.
 */

import { fault } from './boot.js';
import { createRenderer } from './gl.js';
import { loadFrames, layerFor } from './frames.js';

export const TIMELINE = {
  /** Raw progress from the active source, 0..1. */
  exact: 0,
  /** Damped progress — what the renderer actually reads. */
  smooth: 0,
  /** Smoothed d(smooth)/dt. Comes from the One Euro filter's own internal
   *  derivative rather than being recomputed here: recomputing (t - prev)/dt
   *  against a variable dt produces a violently noisy value, and the filter
   *  already low-passes exactly this signal. */
  velocity: 0,
  /** Which source owns the timeline. One of 'synth' | 'hand' | 'pinned'. */
  source: 'synth',
  /** True while t is latched (velocity freeze or the L key). */
  latched: false,
};

/** Frame-rate-correct exponential damping. The only decay in this codebase. */
export function damp(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

const state = {
  flags: null,
  gl: null,
  canvas: null,
  ui: null,
  source: null,
  running: false,
  lastTime: 0,
  // rolling fps for the HUD
  fps: 0,
  contextLost: false,
};

function sizeCanvases() {
  const frame = document.getElementById('frame');
  const rect = frame.getBoundingClientRect();
  // Cap DPR at 2: past that the backing store grows faster than the visible
  // gain, and on a 150%-scaled Windows display it is pure cost.
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));

  for (const c of [state.canvas, state.ui]) {
    if (c && (c.width !== w || c.height !== h)) {
      c.width = w;
      c.height = h;
    }
  }
  if (state.gl && !state.contextLost) state.gl.viewport(0, 0, w, h);
}

/** Fallback render when no frame sequence is loaded: the --core → --tura ramp
 *  as a flat clear. Keeps the spine observable if the manifest is missing,
 *  rather than showing black and looking like a GL failure. */
function drawFallback(gl, t) {
  const mix = (a, b, k) => a + (b - a) * k;
  const r = mix(0x6b / 255, 0xf4 / 255, t);
  const g = mix(0x5b / 255, 0xf0 / 255, t);
  const b = mix(0x4a / 255, 0xe6 / 255, t);
  gl.clearColor(r, g, b, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
}

function tick(now) {
  if (!state.running) return;

  const dt = state.lastTime ? Math.min((now - state.lastTime) / 1000, 0.1) : 0;
  state.lastTime = now;
  if (dt > 0) state.fps = damp(state.fps, 1 / dt, 6, dt);

  // The active source writes TIMELINE.exact; app damps it into .smooth.
  if (state.source?.update) state.source.update(dt, now);

  if (!TIMELINE.latched) {
    TIMELINE.smooth = damp(TIMELINE.smooth, TIMELINE.exact, 14, dt);
  }

  renderNow();
  drawUi();

  if (state.flags.debug) updateHud();

  requestAnimationFrame(tick);
}

/** The 2D overlay layer: tracking panel, then the pinch rule above it.
 *  `immediate` skips the presence fade — used for the synchronous first paint
 *  and for headless probes, where no rAF will arrive to advance the ease. */
function drawUi(immediate = false) {
  if (!state.ui || !state.overlay) return;
  const d = state.source?.diagnostics;
  const uictx = state.ui.getContext('2d');
  uictx.clearRect(0, 0, state.ui.width, state.ui.height);

  const present = !!d?.present;
  const landmarks = d?.landmarks ?? null;

  // Does the rule currently cross the panel? If so the panel dims so the two
  // do not compete for the same pixels.
  let overPanel = false;
  if (state.panel && landmarks) {
    const b = state.panel.bounds();
    for (const i of [4, 8]) {
      const nx = state.flags.mirror === false ? landmarks[i].x : 1 - landmarks[i].x;
      const ny = landmarks[i].y;
      if (nx >= b.x && nx <= b.x + b.w && ny >= b.y && ny <= b.y + b.h) overPanel = true;
    }
  }

  state.panel?.draw({ landmarks, present, dim: overPanel });
  state.overlay.draw({
    t: TIMELINE.smooth,
    landmarks,
    present,
    latched: TIMELINE.latched,
    // The panel's rect, so the numeral can step clear of it. Dimming the panel
    // (above) is not enough on its own — a number over a face stays unreadable
    // however dim the face is.
    avoid: state.panel?.bounds() ?? null,
    immediate,
  });
}

/**
 * Draw the current TIMELINE state. Synchronous and callable from anywhere —
 * deliberately NOT rAF-bound.
 *
 * Two constraints force that, and both have burned this repo before:
 *
 *  1. A hidden/occluded browser pane never composites, so requestAnimationFrame
 *     simply does not fire (world-cams/js/capture.js documents the same thing
 *     for its capture path). Anything that can only happen inside a rAF
 *     callback silently never happens in an automated or backgrounded session,
 *     and an `await` on it hangs forever rather than failing.
 *  2. The context uses preserveDrawingBuffer:false, so the drawing buffer is
 *     undefined once a frame is composited — a readPixels from outside the
 *     draw's own call stack reads a dead buffer and reports black no matter
 *     what rendered.
 *
 * Drawing synchronously and reading in the same call stack satisfies both.
 */
export function renderNow() {
  if (!state.gl || state.contextLost) return false;
  if (state.renderer && state.renderer.count > 0) {
    // dxHat comes from the filter's own low-passed derivative rather than a
    // recomputed (t - prev)/dt, which against a variable dt is violently noisy.
    state.renderer.draw(layerFor(TIMELINE.smooth, state.renderer.count), TIMELINE.velocity);
  } else {
    drawFallback(state.gl, TIMELINE.smooth);
  }
  return true;
}

/** Redraw the 2D overlay layer synchronously, skipping the presence fade.
 *  Exported for the same reason renderNow is: in a hidden pane no rAF arrives,
 *  so anything that only happens inside the loop never happens at all. */
export function renderUiNow() {
  drawUi(true);
}

/** Current continuous layer position — read by the HUD and the selftest. */
export function currentLayer() {
  if (!state.renderer || state.renderer.count === 0) return null;
  return layerFor(TIMELINE.smooth, state.renderer.count);
}

/**
 * Draw, then immediately read the centre pixel in the same call stack.
 * Returns an RGBA Uint8Array, or null if there is no live context.
 *
 * This is the substitute for looking at a screenshot: capturing a WebGL canvas
 * through the browser pane always comes back black regardless of what rendered.
 */
export function probeCentrePixel() {
  if (!renderNow()) return null;
  const gl = state.gl;
  const px = new Uint8Array(4);
  gl.readPixels(
    Math.floor(gl.drawingBufferWidth / 2),
    Math.floor(gl.drawingBufferHeight / 2),
    1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px,
  );
  return px;
}

/**
 * Read the frame-index tag the placeholder sequence bakes into the source
 * image's top-left corner. Same synchronous draw-then-read contract as
 * probeCentrePixel.
 *
 * Orientation, carefully: readPixels is bottom-up, and the shader flips V so
 * that the image's top row displays at the top. Those two flips compose to
 * "drawing-buffer bottom == image bottom", so the image's TOP-left is at
 * drawing-buffer y = height - 1, NOT y = 0. Reading y=1 lands on the image's
 * BOTTOM-left instead and returns whatever happens to be down there — which is
 * exactly the wrong-index reading that caught this the first time.
 *
 * Sampled a few pixels in from the corner because the tag is minified from
 * 1080-wide source to a few hundred CSS pixels: LINEAR filtering at the very
 * edge would average the tag with its neighbours.
 */
export function probeTopLeft() {
  if (!renderNow()) return null;
  const gl = state.gl;
  const px = new Uint8Array(4);
  gl.readPixels(3, gl.drawingBufferHeight - 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px;
}

/** A point away from frame centre. The displacement's fixed point is the
 *  centre, so grade effects are only measurable off-axis. */
export function probeOffCentrePixel() {
  if (!renderNow()) return null;
  const gl = state.gl;
  const px = new Uint8Array(4);
  gl.readPixels(
    Math.floor(gl.drawingBufferWidth * 0.22),
    Math.floor(gl.drawingBufferHeight * 0.30),
    1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px,
  );
  return px;
}

/**
 * Read a coarse grid of pixels in one draw. Returns a flat Uint8Array of RGBA
 * quads, or null with no live context.
 *
 * Used to detect the displacement uniform being wired, which a single sample
 * cannot do reliably. The offset is radial, so at mid-height it is purely
 * horizontal — and the placeholder's bar spans the full width, so a sideways
 * shift across it changes nothing. Rather than hand-tune a sample point against
 * the plate's geometry (brittle, and meaningless once real footage replaces it),
 * compare a whole grid and look for change anywhere.
 */
export function probeGrid(cols = 5, rows = 7) {
  if (!renderNow()) return null;
  const gl = state.gl;
  const out = new Uint8Array(cols * rows * 4);
  const px = new Uint8Array(4);
  let k = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = Math.floor(((i + 0.5) / cols) * gl.drawingBufferWidth);
      const y = Math.floor(((j + 0.5) / rows) * gl.drawingBufferHeight);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      out.set(px, k);
      k += 4;
    }
  }
  return out;
}

function updateHud() {
  const hud = document.getElementById('hud');
  if (!hud) return;
  hud.hidden = false;
  const layer = currentLayer();
  const d = state.source?.diagnostics;
  const lines = [
    `fps      ${state.fps.toFixed(0)}`,
    `source   ${TIMELINE.source}${TIMELINE.latched ? ' (latched)' : ''}`,
    `t exact  ${TIMELINE.exact.toFixed(4)}`,
    `t smooth ${TIMELINE.smooth.toFixed(4)}`,
    `dxHat    ${TIMELINE.velocity.toFixed(4)}`,
    `layer    ${layer === null ? '—' : layer.toFixed(2)} / ${state.renderer?.count ?? 0}`,
    `resident ${((state.renderer?.residentBytes ?? 0) / 1048576).toFixed(0)} MiB`,
  ];
  if (d) {
    // The exit-gate numbers. detect avg must sit comfortably under the camera
    // frame interval (~33ms at 30Hz) or every downstream tuning assumption is
    // built on sand.
    lines.push(
      `hand     ${d.present ? 'tracked' : 'lost'}`,
      `raw      ${d.raw?.toFixed(3) ?? '—'}`,
      `detect   ${d.latency.last.toFixed(1)}ms  avg ${d.latency.avg.toFixed(1)}  max ${d.latency.max.toFixed(1)}`,
      `calib    ${d.calib ? `${d.calib.min.toFixed(2)}–${d.calib.max.toFixed(2)}${d.calib.calibrated ? '' : ' (default)'}` : 'default'}`,
    );
    if (d.error) lines.push(`ERROR    ${d.error.slice(0, 60)}`);
  }
  if (state.cameraError) lines.push(`camera   ${state.cameraError.slice(0, 50)}`);
  lines.push(`ctxlost  ${state.contextLost}`);
  hud.textContent = lines.join('\n');
}

/** Drive the ready overlay's rule and label. U8 replaces this with the full
 *  designed pre-roll state machine; for now it makes asset loading visible
 *  instead of showing a dead screen for several seconds. */
function setReadyProgress(fraction, label) {
  const rule = document.getElementById('ready-rule');
  const line = document.getElementById('ready-line');
  if (rule) rule.style.setProperty('--p', `${Math.round(fraction * 100)}%`);
  if (line && label) line.textContent = label;
}

function revealStage() {
  const ready = document.getElementById('ready');
  if (!ready) return;
  ready.classList.add('is-fading');
  // Tracked so a later consumer of the overlay (the report flow, and U8's
  // pre-roll) can cancel it. Without this the pending timeout fires 260ms
  // later and re-hides an overlay something else just deliberately shown —
  // which is exactly why the report's progress line was invisible.
  state.revealTimer = setTimeout(() => { ready.hidden = true; }, 260);
}

/** Keep the ready overlay on screen, cancelling any pending reveal. */
function holdReadyOverlay(label) {
  const ready = document.getElementById('ready');
  if (state.revealTimer) {
    clearTimeout(state.revealTimer);
    state.revealTimer = null;
  }
  if (ready) {
    ready.hidden = false;
    ready.classList.remove('is-fading');
  }
  if (label) setReadyProgress(0, label);
}

export async function start(flags) {
  state.flags = flags;
  state.canvas = document.getElementById('gl');
  state.ui = document.getElementById('ui');

  const gl = state.canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    // Tearing is visible in a screen recording, so leave the compositor in
    // charge rather than taking the desynchronized fast path.
    desynchronized: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) { fault('WebGL2 context creation failed.'); return; }
  state.gl = gl;

  // Context loss must be loud. A silently black canvas mid-take is discovered
  // in post, which is too late.
  state.canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    state.contextLost = true;
    state.running = false;
    fault('WebGL context lost — cut the take.', 'Reload to recover.');
  });

  sizeCanvases();
  window.addEventListener('resize', sizeCanvases);
  new ResizeObserver(sizeCanvases).observe(document.getElementById('frame'));

  // Source selection happens once, here. There is no runtime handoff — the
  // camera-denied fallback resolves before the first frame, so nothing needs
  // omr's runtime source arbitration.
  if (flags.hand) {
    try {
      setReadyProgress(1, 'waiting for camera');
      const { createHandSource } = await import('./source-hand.js');
      state.source = await createHandSource(TIMELINE, {
        flags,
        onEvent: (ev) => {
          if (ev.type === 'error') console.warn('[casing] hand source:', ev.message);
        },
      });
      TIMELINE.source = 'hand';
    } catch (err) {
      // Camera denied, unavailable, or the platform lacks the frame pipeline.
      // Fall back rather than showing a dead page — and say so, because a
      // silent fallback to pointer control during a take would be baffling.
      console.warn('[casing] camera unavailable, using pointer:', err.message);
      state.cameraError = err.message;
    }
  }

  if (!state.source) {
    const { createSynthSource } = await import('./source-synth.js');
    state.source = createSynthSource(TIMELINE, { flags });
    TIMELINE.source = 'synth';
    document.body.dataset.pointer = '1';
  }

  // -- Pre-roll: load assets, warm the GPU, calibrate, hold at ARMED ------
  const { createPreroll } = await import('./preroll.js');
  state.preroll = createPreroll({
    flags,
    source: state.source,
    onState: ({ state: s, label, progress }) => {
      state.prerollState = s;
      setReadyProgress(progress ?? 1, label ?? null);
    },
  });
  holdReadyOverlay(null);

  await state.preroll.run({
    loadAssets: async (onProgress) => {
      // Renderer construction is OUTSIDE the try on purpose. It compiles the
      // shader, and a compile error is fatal — swallowing it into the
      // "sequence unavailable" path once hid a missing uniform declaration
      // behind a plausible-looking warning, and the failure only surfaced much
      // later as an undefined manifest. Let it throw to boot.js, which faults
      // loudly with the shader log.
      state.renderer = createRenderer(gl);
      try {
        // flags.scene always has a value now ('build' by default). The one
        // reserved name routes back to the pre-scenes placeholder folder.
        const sceneBase = flags.scene === 'legacy-frames'
          ? './assets/frames'
          : `./assets/scenes/${flags.scene}`;
        // A touch device gets the m/ variant: same frames, same manifest fields,
        // 720 wide instead of full size, which is the difference between ~85 MiB
        // of resident texture and 267 MiB. Fall back to the full set rather than
        // failing, so a scene that has no mobile build still renders.
        if (flags.touch) {
          try {
            state.manifest = await loadFrames({
              base: `${sceneBase}/m`, renderer: state.renderer, onProgress,
            });
          } catch {
            state.manifest = null;
          }
        }
        if (!state.manifest) {
          state.manifest = await loadFrames({
            base: sceneBase, renderer: state.renderer, onProgress,
          });
        }
      } catch (err) {
        // A missing or unreadable sequence, by contrast, IS recoverable: the
        // spine and the whole input chain are still worth exercising, and
        // drawFallback keeps something visible.
        console.warn('[casing] frame sequence unavailable -', err.message);
        state.frameLoadError = err.message;
      }
    },
    warmGl: () => {
      // The plate's own aspect comes from the manifest, so a swapped subject
      // with different footage fits correctly without a code change.
      const a = state.manifest?.aspect
        || (state.manifest ? state.manifest.width / state.manifest.height : 16 / 9);
      // Source credit, straight from the manifest. The Dubai plate is CC BY 4.0
      // and the attribution is a licence condition, not a courtesy — so this is
      // driven by data rather than left to whoever remembers, and it lives on the
      // stage so it survives into a screen recording.
      const creditEl = document.getElementById('credit');
      if (creditEl) {
        const credit = state.manifest?.credit;
        creditEl.textContent = credit || '';
        creditEl.hidden = !credit;
      }

      // Touch visitors get one line of instruction, because a link in a bio
      // arrives with no context and there is no camera path to explain itself.
      const hintEl = document.getElementById('hint');
      if (hintEl && flags.touch) {
        hintEl.hidden = false;
        const dismiss = () => {
          hintEl.classList.add('gone');
          window.removeEventListener('pointerdown', dismiss);
        };
        window.addEventListener('pointerdown', dismiss, { once: true });
      }

      state.renderer?.setFit(flags.fit, a);
      // A sparse sequence of discrete change (a satellite series a year apart)
      // must snap rather than blend, or the mix renders two different cities at
      // half opacity. Declared per subject in the manifest, so it stays a data
      // decision like every other subject-specific thing here.
      state.renderer?.setDiscrete(state.manifest?.discrete === true);
      state.renderer?.warmUp();
    },
  });

  // ── Overlay layer ───────────────────────────────────────────────────────
  // Built after the manifest is known: the readout's semantics come entirely
  // from the manifest, so the overlay carries no knowledge of the subject and a
  // frame swap really is a data change.
  {
    const { createOverlay } = await import('./overlay.js');
    const { createTrackingPanel } = await import('./tracking-panel.js');
    state.overlay = createOverlay({
      canvas: state.ui,
      manifest: state.manifest,
      flags,
    });
    state.panel = createTrackingPanel({
      canvas: state.ui,
      video: document.getElementById('cam'),
      flags,
    });
  }

  // Prime the pipeline synchronously before the reveal, so the ARMED hold frame
  // is real composed footage rather than a blank buffer - and so it renders even
  // where rAF will never fire (hidden pane, headless).
  if (state.source?.update) state.source.update(0, performance.now());
  TIMELINE.smooth = TIMELINE.exact;
  renderNow();
  state.overlay.drawStatic({ t: TIMELINE.smooth, countdown: null });
  state.panel?.draw({ landmarks: null, present: false, dim: false });

  revealStage();
  state.running = true;
  requestAnimationFrame(tick);

  // Under ?rec=1 hold on that composed frame until Space, then count down in the
  // same numeral position so no extra chrome enters the take. The default public
  // flow skips this entirely: a visitor has no way to know a key is expected.
  if (flags.rec && state.preroll) {
    await state.preroll.armAndCountdown({
      onCountdown: (n) => {
        state.countdown = n;
        state.overlay.drawStatic({ t: TIMELINE.smooth, countdown: n });
      },
    });
    state.countdown = null;
  }
  state.live = true;

  if (flags.check) {
    const { runSelftest } = await import('./selftest.js');
    await runSelftest({ gl, TIMELINE, flags, state });
  }

  // ?report=1 — guided calibration + self-reporting camera test. See report.js.
  if (flags.report) {
    const { runGuidedReport } = await import('./report.js');
    holdReadyOverlay('starting camera test');
    await runGuidedReport({
      state,
      TIMELINE,
      setStatus: (label, p) => setReadyProgress(p, label),
    });
  }
}

/** Exposed for selftest.js. */
export function getState() { return state; }
