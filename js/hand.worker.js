/**
 * hand.worker.js — camera frames in, a filtered scrub value out.
 *
 * Runs off the main thread for one non-negotiable reason: HandLandmarker's
 * detectForVideo is SYNCHRONOUS. It blocks its thread for the whole inference,
 * and with the GPU delegate it also enqueues GL work and reads results back,
 * which is an implicit sync. Called from the render rAF that would serialize
 * inference behind rendering and rendering behind inference — 60fps becomes
 * unreachable and frame times go bimodal, which is visible in a recording.
 *
 * ── This is a CLASSIC worker, not a module worker. That is load-bearing. ───
 * MediaPipe's WASM glue registers its module factory via importScripts, which
 * module workers do not have. A module worker gets as far as loading the ESM
 * bundle and then dies with "ModuleFactory not set" — measured, not guessed:
 * the identical setup initializes in 628ms on the main thread. So MediaPipe
 * comes in through importScripts of the IIFE bundle (global `Vision`), while
 * filter.js still arrives as ESM through dynamic import(), which classic
 * workers do support. One filter implementation, shared with the pointer path.
 *
 * Two further things this file must get right or it fails in ways that look
 * like other bugs:
 *
 *  1. It resolves the vendor directory from self.location, never a bare
 *     specifier. Workers ignore the document's import map (still unshipped in
 *     Chrome as of Aug 2026), so '@mediapipe/tasks-vision' would throw here.
 *
 *  2. It never touches the app's canvas. Handing MediaPipe our WebGL context
 *     would let it run its graph on our state and leave bound textures,
 *     program, viewport, blend and scissor modified — corrupting the next draw
 *     intermittently and timing-dependently, i.e. mid-take.
 *
 * ── Delegate: GPU, decided by measurement, not by argument ────────────────
 * The plan specified the CPU delegate to avoid contending with our own WebGL
 * render. The U4 exit gate measured that assumption on this machine and it was
 * wrong by roughly 6x. Worst case (no hand in frame, so full palm detection
 * every frame with no tracking shortcut), 1280x720:
 *
 *   CPU  1280x720   mean 91.6ms   p95 106.7   -- does not fit a 30Hz interval
 *   CPU   640x360   mean 82.5ms   p95 104.0
 *   CPU   480x270   mean 79.8ms   p95 104.1
 *   GPU  1280x720   mean 12.9ms   p95  15.0   -- comfortable
 *   GPU   640x360   mean 15.7ms   p95  17.5
 *
 * Two things that changes. First, downscaling the input is NOT a remedy: CPU
 * barely improves across a 7x pixel reduction, because the cost is dominated by
 * the model's fixed internal input size rather than the source resolution.
 * Second, the contention argument for CPU was mis-weighted — our render is one
 * fullscreen triangle with two texture fetches per pixel, which does not come
 * close to saturating an iGPU, so handing MediaPipe the GPU is nearly free.
 *
 * CPU remains reachable via ?delegate=cpu for the case where GPU contention
 * does show up as bimodal frame times under recording load.
 */

const VENDOR = new URL('../vendor/tasks-vision/', self.location.href).href;

importScripts(`${VENDOR}vision_bundle.js`);
const { HandLandmarker, FilesetResolver } = self.Vision;

/** Populated by the dynamic import in init(). */
let OneEuro = null;

/** Landmark indices. 4 = thumb tip, 8 = index tip, 5/17 = index/pinky MCP. */
const THUMB_TIP = 4;
const INDEX_TIP = 8;
const INDEX_MCP = 5;
const PINKY_MCP = 17;

let landmarker = null;
let filter = null;   // constructed in init(), once OneEuro has been imported
let running = false;
let delegate = 'GPU';   // overridden by the init message; see the header note

/** Monotonic timestamp guard. mediapipe#5743 is open and does NOT recover: one
 *  non-increasing timestamp and every subsequent frame errors until the task is
 *  destroyed and rebuilt. VideoFrame.timestamp is microseconds and monotonic,
 *  but a stream restart can still repeat or rewind it. */
let lastTs = -1;

/** Calibration bounds on the raw ratio. Hand size and camera FOV vary far too
 *  much to hardcode: the usable range runs roughly 0.25 closed to 1.5 wide, and
 *  the bottom has a hard floor because landmarks sit at fingertip CENTRES, so a
 *  fully closed pinch never reads zero. */
let calib = { min: 0.25, max: 1.5, calibrated: false };
let capture = null;   // { key: 'min'|'max', samples: [] } while posed-calibrating

/**
 * Rolling history of observed ratios, for OBSERVED calibration.
 *
 * Posed calibration ("hold your hand open… now hold it closed") turned out to
 * be fragile: a measured session recorded a closed-pinch bound of 1.583 when
 * the hand's actual closed value was 0.341, because at ~15 samples/second a
 * short capture window is dominated by whatever pose the hand was still
 * transitioning out of. The user did nothing wrong — the method required them
 * to hit a pose inside a timer.
 *
 * Observed calibration has no timing dependency at all: watch the hand move
 * freely and take robust percentiles of what it actually produced. Percentiles
 * rather than raw min/max so a single mis-tracked frame cannot define a bound.
 */
const HISTORY_MAX = 400;
const history = [];

/** Rolling detect-latency stats for the exit gate. */
const latency = { last: 0, avg: 0, max: 0, n: 0 };

/**
 * Pinch metric from worldLandmarks — real-world metres, origin at the hand's
 * geometric centre. Already depth-invariant and largely rotation-invariant.
 *
 * NOT from the normalized image landmarks: `.x` is relative to image WIDTH and
 * `.y` to image HEIGHT, so on a 1280x720 frame a horizontal and a vertical
 * centimetre differ by 1.78x. That does not cancel in the ratio, because the
 * pinch axis is frequently perpendicular to the palm axis — rotating the hand
 * 90 degrees would swing the output by up to 1.8x with no change in aperture.
 *
 * The denominator is 5<->17 (the rigid metacarpal span), not 0<->9: landmark 0
 * (wrist) is among the jitteriest in the model and has no business in a divisor.
 */
function pinchRatio(world) {
  const d = (a, b) => Math.hypot(
    world[a].x - world[b].x,
    world[a].y - world[b].y,
    world[a].z - world[b].z,
  );
  const span = d(INDEX_MCP, PINKY_MCP);
  if (!(span > 1e-6)) return null;
  return d(THUMB_TIP, INDEX_TIP) / span;
}

async function init() {
  // Dynamic import of an ESM module from a classic worker — supported in
  // Chrome, and the reason the filter does not have to be duplicated here.
  if (!OneEuro) {
    ({ OneEuro } = await import('./filter.js'));
    filter = new OneEuro();
  }

  const fileset = await FilesetResolver.forVisionTasks(`${VENDOR}wasm`);
  landmarker = await HandLandmarker.createFromOptions(fileset, {
    // GPU processing REQUIRES an explicit canvas to bind textures to. Without
    // it the delegate has no surface and degrades badly: a live camera pass
    // measured a 66.8ms median while the same delegate benchmarked at 12.9ms
    // with a surface — i.e. it was silently running closer to CPU speed while
    // still reporting itself as GPU.
    //
    // It must be OUR OWN OffscreenCanvas, never the app's canvas: MediaPipe
    // would otherwise run its graph on our WebGL context and leave bound
    // textures, program, viewport, blend and scissor state modified, corrupting
    // the next draw intermittently — i.e. mid-take.
    canvas: new OffscreenCanvas(1, 1),
    baseOptions: {
      modelAssetPath: `${VENDOR}hand_landmarker.task`,
      delegate,
    },
    runningMode: 'VIDEO',
    numHands: 1,
    // Slightly permissive on detection, stricter on tracking: losing the hand
    // mid-scrub is worse than briefly tracking a marginal one, because the
    // recovery path has to ease t back rather than snap.
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  // MediaPipe allocates its own GL surface inside the worker. We never hand it
  // our canvas, which is what keeps its graph off our WebGL state.
  self.postMessage({ type: 'ready', delegate });
}

function handleLandmarks(result, tsMicros, t0) {
  const dtMs = performance.now() - t0;
  latency.last = dtMs;
  latency.n++;
  latency.avg += (dtMs - latency.avg) / Math.min(latency.n, 60);
  if (dtMs > latency.max) latency.max = dtMs;

  const world = result.worldLandmarks?.[0];
  const screen = result.landmarks?.[0];

  if (!world || !screen) {
    // Hand lost. Hold the last value and let the main thread ease back on
    // re-acquisition — never snap to 0, which is a hard cut mid-take.
    self.postMessage({
      type: 'sample',
      present: false,
      t: filter.value,
      dxHat: 0,
      latched: filter.latched,
      latency: { last: latency.last, avg: latency.avg, max: latency.max },
      // Cadence MUST be reported here too, not only when a hand is found.
      // Omitting it meant the main thread could not tell "model running, no hand
      // in frame" from "nothing happening at all", so the pre-roll's warm-up gate
      // waited out its full timeout on a screen reading "starting camera" — which
      // looks exactly like a hang. The gate asks whether inference is running;
      // that is knowable without a hand.
      cadence: {
        detections,
        intervalMedian: detectIntervals.length
          ? +detectIntervals.slice().sort((a, b) => a - b)[Math.floor(detectIntervals.length / 2)].toFixed(1)
          : null,
        historyLen: history.length,
      },
    });
    return;
  }

  const ratio = pinchRatio(world);
  if (ratio === null) return;

  if (capture) capture.samples.push(ratio);

  history.push(ratio);
  if (history.length > HISTORY_MAX) history.shift();

  const span = Math.max(1e-6, calib.max - calib.min);
  let norm = (ratio - calib.min) / span;
  norm = norm < 0 ? 0 : norm > 1 ? 1 : norm;
  // smoothstep: users have the finest control in the last stretch of closure,
  // so a linear map wastes resolution where it is most wanted.
  const shaped = norm * norm * (3 - 2 * norm);

  const dt = lastSampleTs > 0 ? (tsMicros - lastSampleTs) / 1e6 : 1 / 30;
  lastSampleTs = tsMicros;

  const t = filter.filter(shaped, dt);

  self.postMessage({
    type: 'sample',
    present: true,
    t,
    raw: ratio,
    norm: shaped,
    dxHat: filter.dxHat,
    latched: filter.latched,
    rejected: filter.rejected,
    // Only 4, 8 and the palm refs are needed by the overlay and panel; sending
    // all 21 every frame is ~500 bytes of structured clone at 30Hz for nothing.
    landmarks: screen,
    latency: { last: latency.last, avg: latency.avg, max: latency.max },
    cadence: detectIntervals.length
      ? {
          detections,
          intervalMedian: +detectIntervals
            .slice().sort((a, b) => a - b)[Math.floor(detectIntervals.length / 2)]
            .toFixed(1),
          historyLen: history.length,
        }
      : { detections, intervalMedian: null, historyLen: history.length },
  });
}

let lastSampleTs = 0;

/**
 * MEASURED DEAD END — do not re-attempt without new evidence.
 *
 * The VideoFrame input path is roughly half the per-frame cost: in this worker,
 * same delegate and same explicit canvas, an ImageBitmap fed 35.9ms against a
 * live VideoFrame's 66.6ms. The obvious inference was that converting the frame
 * once — drawImage onto a reused, downscaled OffscreenCanvas, then feeding that
 * — would recover most of the difference, especially since the palm detector's
 * internal input is only a few hundred pixels square.
 *
 * It made everything worse. Measured on the same machine and camera:
 *
 *              raw VideoFrame     converted+downscaled to 640
 *   detect md        66.6ms                  83.5ms
 *   fps                  60                      48
 *   tracked             80%                     74%
 *
 * drawImage from a VideoFrame in a worker evidently forces a CPU-side decode
 * that costs more than the GPU upload it was meant to avoid, and the extra work
 * on the worker thread also started interfering with the render.
 *
 * So the raw frame goes straight to the model. If someone wants to attack the
 * ~66ms again, the remaining leads are the ~23ms worker penalty (35.9 in-worker
 * vs 12.9 on the main thread with identical input) and requesting a smaller mode
 * from getUserMedia so the frames arrive small rather than being shrunk here.
 */

/**
 * Effective detection cadence.
 *
 * What governs how the control FEELS is not inference time alone but how often
 * a fresh hand position actually lands. If inference runs at 66ms while the
 * camera delivers every 33ms, half the frames are skipped — that is fine and
 * expected — but we must be certain we are skipping the OLD ones rather than
 * queueing them.
 *
 * DO NOT hand-roll queue draining here. An earlier attempt raced reader.read()
 * against a zero-delay timer to "peek" for a newer frame; a ReadableStream
 * reader forbids concurrent reads, so when the timer won, the still-pending
 * read swallowed a frame nobody handled and the next iteration stacked another
 * read on top. Detections collapsed to 3 across a 10-second session while the
 * numbers still looked plausible, because the report was sampling one stale
 * value repeatedly.
 *
 * Chrome already does the right thing: MediaStreamTrackProcessor's maxBufferSize
 * (set explicitly to 1 in source-hand.js) drops stale frames rather than
 * queueing them, so a plain sequential read always yields the newest frame.
 * The platform owned this; the fix was to stop competing with it.
 *
 * Also note VideoFrame.timestamp is NOT on performance.now()'s clock domain for
 * a camera track, so frame age cannot be computed by subtracting one from the
 * other — an attempt to do so silently produced zero valid samples. Cadence is
 * measured against the wall clock instead, which needs no clock alignment.
 */
const detectIntervals = [];
let detections = 0;
let lastDetectAt = 0;

async function pump(readable) {
  running = true;
  const reader = readable.getReader();
  while (running) {
    const { value: frame, done } = await reader.read();
    if (done) break;
    try {
      // Monotonic, integer milliseconds. Skip rather than feed a repeat: a
      // single non-increasing timestamp poisons the graph permanently.
      const ts = Math.max(Math.round(frame.timestamp / 1000), lastTs + 1);
      if (ts <= lastTs) continue;
      lastTs = ts;

      const t0 = performance.now();
      if (lastDetectAt) {
        const gap = t0 - lastDetectAt;
        if (gap > 0 && gap < 2000) {
          detectIntervals.push(gap);
          if (detectIntervals.length > 200) detectIntervals.shift();
        }
      }
      lastDetectAt = t0;
      detections++;

      const result = landmarker.detectForVideo(frame, ts);
      handleLandmarks(result, frame.timestamp, t0);
    } catch (err) {
      // Last-resort recovery for the timestamp-mismatch class of failure: the
      // task cannot be reset, only rebuilt.
      self.postMessage({ type: 'error', message: String(err?.message || err) });
      try { landmarker?.close(); } catch { /* already gone */ }
      landmarker = null;
      lastTs = -1;
      await init();
    } finally {
      frame.close();
    }
  }
  reader.releaseLock();
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    switch (msg.type) {
      case 'init':
        if (msg.delegate) delegate = msg.delegate === 'cpu' ? 'CPU' : 'GPU';
        await init();
        break;

      case 'stream':
        if (msg.delegate) delegate = msg.delegate === 'cpu' ? 'CPU' : 'GPU';
        if (!landmarker) await init();
        pump(msg.readable);
        break;

      // Calibration: the main thread drives the UI and tells us which bound to
      // capture. We own the ratio, so we own the bounds.
      case 'calibrate-start':
        capture = { key: msg.key, samples: [] };
        break;

      case 'calibrate-end': {
        if (!capture) break;
        const s = capture.samples.slice().sort((a, b) => a - b);
        capture = null;
        if (s.length < 3) {
          self.postMessage({ type: 'calibrate-failed', key: msg.key });
          break;
        }
        // Median of the middle half — robust against a stray frame where the
        // hand was mid-transition or partly occluded.
        const lo = Math.floor(s.length * 0.25);
        const hi = Math.ceil(s.length * 0.75);
        const mid = s.slice(lo, hi);
        const value = mid[Math.floor(mid.length / 2)];
        if (msg.key === 'min') calib.min = value; else calib.max = value;
        calib.calibrated = calib.max - calib.min > 0.1;
        self.postMessage({ type: 'calibrated', calib: { ...calib }, value });
        break;
      }

      // Observed calibration: derive bounds from what the hand actually did.
      // No pose, no timing window — the user just moves and this reads the
      // range back out.
      case 'calibrate-observed': {
        if (history.length < 20) {
          self.postMessage({
            type: 'calibrate-failed',
            key: 'observed',
            reason: `only ${history.length} samples — need 20`,
          });
          break;
        }
        const s = history.slice().sort((a, b) => a - b);
        const at = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
        // 5th/95th rather than absolute extremes: one mis-tracked frame should
        // not get to define a bound. Slight inset also means the user reaches
        // both ends of the sequence without having to hit their exact limit.
        const lo = at(0.05);
        const hi = at(0.95);
        if (hi - lo < 0.15) {
          self.postMessage({
            type: 'calibrate-failed',
            key: 'observed',
            reason: `span ${(hi - lo).toFixed(3)} too narrow — hand barely moved`,
          });
          break;
        }
        calib.min = lo;
        calib.max = hi;
        calib.calibrated = true;
        self.postMessage({
          type: 'calibrated',
          calib: { ...calib },
          observed: { lo: +lo.toFixed(3), hi: +hi.toFixed(3), n: s.length },
        });
        break;
      }

      case 'latch':
        filter.setManualLatch(msg.on);
        break;

      case 'reset-filter':
        if (OneEuro) filter = new OneEuro();
        lastSampleTs = 0;
        break;

      case 'stop':
        running = false;
        break;
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.stack || err) });
  }
};
