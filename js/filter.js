/**
 * filter.js — One Euro filter, velocity gate, and latch.
 *
 * ONE module, two hosts: it runs inside hand.worker.js on the camera path and
 * on the main thread under ?hand=0. That is deliberate — if the pointer
 * fallback bypassed this chain it would verify maybe 40% of the real code and
 * the verification would be close to worthless.
 *
 * ── Why One Euro and not a spring ──────────────────────────────────────────
 * A critically-damped spring has exactly one time constant. Tune it slow
 * enough to kill jitter while the hand is still and it lags badly on a fast
 * pinch; tune it fast and it jitters at rest. One Euro's entire premise is
 * resolving that trade-off adaptively: the cutoff frequency rises with
 * estimated speed, so it is smooth when still and responsive when moving.
 *
 * ── The beta trap ─────────────────────────────────────────────────────────
 * Casiez et al.'s published defaults (mincutoff 1.0, beta 0.007) are tuned for
 * a PIXEL-valued signal where dx/dt runs in the hundreds. Our signal is
 * normalized to [0,1], where a deliberate full-range pinch gives |dx/dt| ~ 2.9.
 * Drop beta 0.007 on that and the adaptive term contributes ~0.02 Hz — i.e.
 * nothing — degrading to a fixed ~0.6 Hz lowpass with ~250 ms of lag on every
 * movement. It feels like mud, and the natural instinct is to blame the
 * tracker rather than the filter. beta 1.5 is derived for the [0,1] scale:
 *   moving:  cutoff = 0.6 + 1.5 * 2.9  ~= 4.9 Hz  -> ~30 ms lag
 *   at rest: cutoff = 0.6 + 1.5 * 0.02 ~= 0.63 Hz -> ~250 ms constant, dead still
 *
 * ── Why One Euro alone cannot stop cleanly ────────────────────────────────
 * It converges to the MEAN of the noise, not to a stop. At rest t still
 * wanders at the landmark noise floor, which is enough to flicker between two
 * adjacent frames while the hand is held perfectly still — on a recording that
 * reads as a bug. Hence the Schmitt trigger and the velocity-gated latch
 * below, plus the manual key in source-synth/hand. For a one-take recording a
 * hardware-reliable "hold exactly here" is worth more than any amount of
 * filter tuning.
 */

/** Tuned for a [0,1] signal sampled at ~30 Hz. See the beta note above. */
export const DEFAULTS = Object.freeze({
  mincutoff: 0.6,   // Hz. Lower = holds still better, more lag. Range 0.4–1.2.
  beta: 1.5,        // Speed coefficient. Range 0.8–3.0 for a [0,1] signal.
  dcutoff: 1.0,     // Hz. Smooths the speed estimate itself. Paper default.

  // Reject a sample whose jump exceeds what a hand can physically do in one
  // frame at 30 Hz. This is what kills the thumb-occlusion snap: MediaPipe
  // always returns 21 landmarks with no per-landmark confidence, so an
  // occluded thumb yields a confidently wrong position rather than a gap.
  maxJumpPerFrame: 0.35,

  // Velocity-gated freeze. Below `latchEnter` for `latchHoldMs`, t stops
  // moving entirely; it resumes above `latchExit`. Hysteresis, so it cannot
  // chatter on the boundary.
  latchEnter: 0.03,   // |dxHat| units/s
  latchExit: 0.10,
  latchHoldMs: 150,

  // Dead band on the frame index, in frames. Must exceed 0.5 so the index can
  // never oscillate across a boundary while the hand is still.
  schmittFrames: 0.65,
});

/** Low-pass with an adaptive alpha, per the 1€ paper. */
class LowPass {
  constructor() { this.y = null; this.s = null; }
  filter(value, alpha) {
    this.s = this.y === null ? value : alpha * value + (1 - alpha) * this.s;
    this.y = value;
    return this.s;
  }
  get initialized() { return this.y !== null; }
  reset() { this.y = null; this.s = null; }
}

const alphaFor = (cutoff, dt) => {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
};

export class OneEuro {
  constructor(opts = {}) {
    this.cfg = { ...DEFAULTS, ...opts };
    this.x = new LowPass();
    this.dx = new LowPass();
    this.lastValue = null;
    /** Smoothed derivative. Exposed rather than recomputed downstream: a
     *  (t - prev)/dt in the render loop against a variable dt is violently
     *  noisy, and this is already low-passed at dcutoff. */
    this.dxHat = 0;
    this.rejected = 0;
    this._latched = false;
    this._stillMs = 0;
    this._heldValue = 0;
    this._manualLatch = false;
  }

  get latched() { return this._latched || this._manualLatch; }

  /** Manual latch — the L key. The take's actual safety net. */
  setManualLatch(on) {
    this._manualLatch = !!on;
    if (this._manualLatch) this._heldValue = this.value;
  }

  get value() {
    return this.x.initialized ? this.x.s : 0;
  }

  reset() {
    this.x.reset();
    this.dx.reset();
    this.lastValue = null;
    this.dxHat = 0;
    this._latched = false;
    this._stillMs = 0;
  }

  /**
   * @param {number} value raw signal in [0,1]
   * @param {number} dt    MEASURED seconds since the previous accepted sample.
   *                       Never a hardcoded 1/60 — see the duplicate-frame note
   *                       in source-synth.js.
   * @returns {number} filtered, possibly latched, value in [0,1]
   */
  filter(value, dt) {
    if (!(dt > 0)) return this.latched ? this._heldValue : this.value;

    // Physical-plausibility gate. Hold rather than follow an impossible jump.
    if (this.lastValue !== null && Math.abs(value - this.lastValue) > this.cfg.maxJumpPerFrame) {
      this.rejected++;
      return this.latched ? this._heldValue : this.value;
    }

    const prev = this.x.initialized ? this.x.s : value;
    const rawDeriv = this.x.initialized ? (value - prev) / dt : 0;
    this.dxHat = this.dx.filter(rawDeriv, alphaFor(this.cfg.dcutoff, dt));

    const cutoff = this.cfg.mincutoff + this.cfg.beta * Math.abs(this.dxHat);
    const filtered = this.x.filter(value, alphaFor(cutoff, dt));
    this.lastValue = value;

    // Velocity-gated freeze with hysteresis.
    const speed = Math.abs(this.dxHat);
    if (this._latched) {
      if (speed > this.cfg.latchExit) { this._latched = false; this._stillMs = 0; }
    } else if (speed < this.cfg.latchEnter) {
      this._stillMs += dt * 1000;
      if (this._stillMs >= this.cfg.latchHoldMs) {
        this._latched = true;
        this._heldValue = filtered;
      }
    } else {
      this._stillMs = 0;
    }

    return this.latched ? this._heldValue : filtered;
  }
}

/**
 * Schmitt-triggered frame index. Dead band > 0.5 frames means a still hand can
 * never oscillate across a frame boundary. Call with the CONTINUOUS position
 * (t * (N-1)); it returns the latched continuous position, so the caller can
 * still take fract() for the neighbour blend and the blend weight freezes too.
 */
export class FrameLatch {
  constructor(deadband = DEFAULTS.schmittFrames) {
    this.deadband = deadband;
    this.held = null;
  }
  update(continuousIndex) {
    if (this.held === null || Math.abs(continuousIndex - this.held) > this.deadband) {
      this.held = continuousIndex;
    }
    return this.held;
  }
  /** Manual ±1 frame nudge — the arrow keys. */
  nudge(delta, maxIndex) {
    if (this.held === null) this.held = 0;
    this.held = Math.min(maxIndex, Math.max(0, Math.round(this.held) + delta));
    return this.held;
  }
  reset() { this.held = null; }
}
