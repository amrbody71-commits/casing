/**
 * preroll.js — the recording gate.
 *
 * BOOT → ASSETS → GL_WARM → MP_WARM → CALIBRATE → ARMED → [Space] → COUNTDOWN → LIVE
 *
 * The deliverable is a single-take screen recording, so every state here exists
 * to make sure nothing can hitch, flash, or prompt once the camera is rolling.
 * Each one is designed rather than merely named, because they are all ON SCREEN
 * by construction — an undeliberate loading state or an unstyled 3-2-1 lands in
 * the first seconds of the take and forces a trim.
 *
 * Two hard rules learned the hard way:
 *
 *  · Never auto-advance into LIVE under ?rec=1. The author owns the cut point,
 *    and a countdown gives them time to get a hand into frame. But the DEFAULT
 *    (public) flow must auto-advance, because a visitor arriving from the reel
 *    has no way to know a keypress is expected and would sit at a dead screen.
 *
 *  · Nothing in here may depend on requestAnimationFrame firing. A hidden or
 *    occluded pane never composites, so rAF never runs, and a state machine
 *    waiting on a frame would hang forever rather than fail. Timers only.
 */

export const STATES = [
  'BOOT', 'ASSETS', 'GL_WARM', 'MP_WARM', 'CALIBRATE', 'ARMED', 'COUNTDOWN', 'LIVE',
];

/** Minimum successful detections before we trust tracking. The first few frames
 *  run full palm detection before the tracking shortcut engages and are markedly
 *  slower, so advancing on "model loaded" alone reveals into a stall. */
const WARM_DETECTIONS = 10;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createPreroll({ flags, ui, source, onState }) {
  let state = 'BOOT';
  let cancelled = false;

  const set = (next, label, progress) => {
    state = next;
    onState?.({ state: next, label, progress });
  };

  /** Wait for a predicate, polling on a timer rather than on frames. */
  async function until(fn, { timeoutMs = 20000, everyMs = 100 } = {}) {
    const started = Date.now();
    while (!cancelled) {
      if (fn()) return true;
      if (Date.now() - started > timeoutMs) return false;
      await sleep(everyMs);
    }
    return false;
  }

  async function run({ loadAssets, warmGl }) {
    set('ASSETS', 'loading frames', 0.05);
    await loadAssets((n, total) => {
      set('ASSETS', `loading frames ${n}/${total}`, 0.05 + 0.5 * (n / total));
    });
    if (cancelled) return state;

    // Specialize driver state for every layer here, behind the overlay, rather
    // than paying an ANGLE→HLSL→D3D compile plus per-layer upload validation on
    // the first real draw — a 100-500ms stall exactly at the reveal.
    set('GL_WARM', 'warming gpu', 0.6);
    await sleep(16);
    warmGl();
    if (cancelled) return state;

    // No camera path (pointer fallback): skip straight to armed.
    if (!source || source.kind !== 'hand') {
      set('ARMED', null, 1);
      return state;
    }

    set('MP_WARM', 'starting camera', 0.7);
    // 8s, not 25s. This gate only asks whether inference has started, which
    // takes well under a second once the model is loaded — a long timeout here
    // just turns a transient failure into something that looks like a hang.
    const warm = await until(
      () => (source.diagnostics?.cadence?.detections ?? 0) >= WARM_DETECTIONS,
      { timeoutMs: 8000 },
    );
    if (cancelled) return state;
    if (!warm) {
      // Not fatal: the hand may simply not be in frame yet. Proceed rather than
      // stranding the user on a screen with no way forward.
      set('CALIBRATE', 'camera slow to start - carry on', 0.75);
    }

    // Calibration reads the observed range, so the only instruction is to move.
    // Posed capture was tried and failed — it required hitting a pose inside a
    // timer and recorded a closed-pinch bound of 1.583 against an actual 0.341.
    set('CALIBRATE', 'open and close your pinch a few times', 0.8);
    const CAL_MS = 6000;
    const steps = 24;
    for (let i = 0; i < steps && !cancelled; i++) {
      await sleep(CAL_MS / steps);
      set('CALIBRATE', 'open and close your pinch a few times', 0.8 + 0.15 * (i / steps));
    }
    if (cancelled) return state;

    if (typeof source.calibrateObserved === 'function') {
      set('CALIBRATE', 'reading your range', 0.96);
      const res = await source.calibrateObserved();
      if (res?.type === 'calibrate-failed') {
        // Give it one more window rather than shipping a default mapping that
        // would put the whole gesture into a fraction of the sequence.
        set('CALIBRATE', 'once more — open wide, then pinch closed', 0.9);
        for (let i = 0; i < steps && !cancelled; i++) await sleep(CAL_MS / steps);
        await source.calibrateObserved();
      }
    }
    if (cancelled) return state;

    set('ARMED', null, 1);
    return state;
  }

  /** Under ?rec=1, hold at ARMED until Space, then count the readout down. */
  async function armAndCountdown({ onCountdown }) {
    if (!flags.rec) return;                 // public flow: already live

    await new Promise((resolve) => {
      const onKey = (e) => {
        if (e.code === 'Space' || e.key === ' ') {
          e.preventDefault();
          window.removeEventListener('keydown', onKey);
          resolve();
        }
      };
      window.addEventListener('keydown', onKey);
    });
    if (cancelled) return;

    set('COUNTDOWN', null, 1);
    for (let n = 3; n >= 1 && !cancelled; n--) {
      onCountdown?.(n);
      await sleep(1000);
    }
    onCountdown?.(null);
  }

  return {
    run,
    armAndCountdown,
    get state() { return state; },
    cancel() { cancelled = true; },
  };
}
