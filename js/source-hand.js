/**
 * source-hand.js — main-thread half of the camera path.
 *
 * The split is forced by the platform: getUserMedia does NOT exist in worker
 * scope. So the camera is acquired here, a MediaStreamTrackProcessor is built
 * here on a CLONE of the track, and only its `readable` (a transferable
 * ReadableStream of VideoFrames) crosses into the worker. The un-cloned track
 * stays here to feed the hidden <video> element the tracking panel draws from —
 * two independent sinks on the same camera, which is why the clone matters.
 *
 * This module owns no filtering. The worker owns the metric, the One Euro
 * filter, the gates and the latch, and posts back an already-filtered t. That
 * keeps exactly one implementation of the tuning that matters.
 */

import { clamp01, damp } from './app.js';

/** How fast a held value eases back to the live pinch after re-acquisition.
 *  With an absolute pinch->t mapping, a hand re-entering the frame at a
 *  different aperture would otherwise SNAP t to the new value — a visible jump
 *  mid-take, which is the exact artifact the hold-on-loss rule exists to
 *  prevent. Easing over ~250ms reads as intentional. */
const REACQUIRE_LAMBDA = 14;

export async function createHandSource(TIMELINE, { flags, onEvent }) {
  const video = document.getElementById('cam');

  if (!window.MediaStreamTrackProcessor) {
    throw new Error(
      'MediaStreamTrackProcessor unavailable — needs Chrome/Edge. Use ?hand=0 for the pointer path.',
    );
  }

  // Ask for a modest resolution: inference cost scales with pixels and the
  // metric needs joint positions, not detail. 1280x720 at 30fps is the sweet
  // spot; the browser will pick the nearest supported mode.
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
      facingMode: 'user',
    },
    audio: false,
  });

  const track = stream.getVideoTracks()[0];

  // Panel sink: the original track drives the hidden <video>.
  video.srcObject = stream;
  await video.play().catch(() => { /* muted autoplay; a rejection here is benign */ });

  // Inference sink: a clone, so the worker's consumption cannot starve the
  // element (a MediaStreamTrackProcessor takes exclusive ownership of frames
  // from the track it is given).
  // CLASSIC worker, deliberately — see the header of hand.worker.js. A module
  // worker cannot load MediaPipe's WASM glue ("ModuleFactory not set").
  const worker = new Worker(new URL('./hand.worker.js', import.meta.url));

  const state = {
    present: false,
    wasPresent: false,
    heldT: 0,
    liveT: 0,
    easing: false,
    landmarks: null,
    raw: 0,
    latency: { last: 0, avg: 0, max: 0 },
    cadence: null,
    calib: null,
    error: null,
    ready: false,
    observed: null,
  };

  /** Resolver for an in-flight calibrateObserved(). */
  let pendingCalibration = null;

  worker.onmessage = (e) => {
    const m = e.data;
    switch (m.type) {
      case 'ready':
        state.ready = true;
        onEvent?.({ type: 'ready' });
        break;

      case 'sample': {
        state.present = m.present;
        state.latency = m.latency ?? state.latency;
        state.cadence = m.cadence ?? state.cadence;
        if (m.present) {
          state.liveT = clamp01(m.t);
          state.landmarks = m.landmarks;
          state.raw = m.raw ?? state.raw;
          TIMELINE.velocity = m.dxHat ?? 0;
          TIMELINE.latched = !!m.latched;
          // Re-acquisition: ease rather than jump.
          if (!state.wasPresent) state.easing = true;
        } else {
          // Hold. Not zero.
          state.landmarks = null;
          TIMELINE.velocity = 0;
        }
        state.wasPresent = m.present;
        break;
      }

      case 'calibrated':
        state.calib = m.calib;
        state.observed = m.observed ?? null;
        pendingCalibration?.({ type: 'calibrated', calib: m.calib, observed: m.observed });
        onEvent?.({ type: 'calibrated', calib: m.calib, observed: m.observed });
        break;

      case 'calibrate-failed':
        pendingCalibration?.({ type: 'calibrate-failed', key: m.key, reason: m.reason });
        onEvent?.({ type: 'calibrate-failed', key: m.key, reason: m.reason });
        break;

      case 'error':
        state.error = m.message;
        onEvent?.({ type: 'error', message: m.message });
        console.error('[casing worker]', m.message);
        break;
    }
  };

  worker.onerror = (err) => {
    state.error = err.message;
    onEvent?.({ type: 'error', message: err.message });
  };

  const clone = track.clone();
  // maxBufferSize 1 is the whole queue policy: Chrome drops stale frames
  // rather than queueing them, so a plain sequential read in the worker
  // always yields the newest frame. Hand-rolling this broke the reader once
  // already - see the cadence note in hand.worker.js.
  const processor = new MediaStreamTrackProcessor({ track: clone, maxBufferSize: 1 });
  worker.postMessage(
    {
      type: 'stream',
      readable: processor.readable,
      delegate: flags.delegate,
    },
    [processor.readable],
  );

  const onKey = (e) => {
    if (e.key === 'l' || e.key === 'L') worker.postMessage({ type: 'latch', on: !TIMELINE.latched });
  };
  window.addEventListener('keydown', onKey);

  return {
    kind: 'hand',
    worker,

    update(dt) {
      if (!state.present && !state.easing) {
        // Hold the last value; nothing to write.
        return;
      }
      if (state.easing) {
        const next = damp(TIMELINE.exact, state.liveT, REACQUIRE_LAMBDA, dt);
        TIMELINE.exact = next;
        if (Math.abs(next - state.liveT) < 0.002) {
          TIMELINE.exact = state.liveT;
          state.easing = false;
        }
      } else {
        TIMELINE.exact = state.liveT;
      }
    },

    /** Drive one posed calibration phase: capture for `ms`, then resolve.
     *  Retained for completeness; prefer calibrateObserved(). */
    calibrate(key, ms = 1000) {
      return new Promise((resolve) => {
        worker.postMessage({ type: 'calibrate-start', key });
        setTimeout(() => {
          worker.postMessage({ type: 'calibrate-end', key });
          resolve();
        }, ms);
      });
    },

    /**
     * Calibrate from the observed range instead of from posed capture windows.
     * This is the default path: posed calibration recorded a closed-pinch bound
     * of 1.583 against an actual 0.341 in a real session, because it required
     * the user to hit a pose inside a timer at ~15 samples/second.
     */
    calibrateObserved() {
      return new Promise((resolve) => {
        const done = (ev) => {
          if (ev.type === 'calibrated' || ev.type === 'calibrate-failed') {
            pendingCalibration = null;
            resolve(ev);
          }
        };
        pendingCalibration = done;
        worker.postMessage({ type: 'calibrate-observed' });
      });
    },

    get diagnostics() {
      return {
        present: state.present,
        raw: state.raw,
        latency: state.latency,
        cadence: state.cadence,
        calib: state.calib,
        observed: state.observed,
        error: state.error,
        landmarks: state.landmarks,
      };
    },

    dispose() {
      window.removeEventListener('keydown', onKey);
      worker.postMessage({ type: 'stop' });
      worker.terminate();
      clone.stop();
      for (const t of stream.getTracks()) t.stop();
      video.srcObject = null;
    },
  };
}
