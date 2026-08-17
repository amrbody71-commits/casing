/**
 * report.js — ?report=1 runs a guided calibration pass and writes the result
 * to disk.
 *
 * Exists because of a hard split in who can observe what. The camera path can
 * only be exercised by a person with a hand in front of a lens; the numbers it
 * produces (detect latency, usable pinch range, dropout rate) can only be
 * judged by whoever is tuning the filter. Asking the person at the camera to
 * transcribe a HUD is slow and lossy, and an automated session cannot read
 * their browser tab.
 *
 * The first version of this just sampled for 9 seconds with no instructions,
 * which produced a report whose pinch span was 0.252 across a range of
 * 1.376-1.628 — a hand that never actually closed, measured against a default
 * calibration of 0.25-1.5. Effective control range was about 10% of the frame
 * sequence. Hence "guided": the phases tell the user what to do and capture the
 * bounds explicitly, so the numbers describe a real open-and-close.
 *
 * Dev only — the flag does nothing without serve.py behind it.
 */

/**
 * One instruction, no poses to hit on a timer. Calibration is derived from the
 * observed range afterwards, so the only requirement is that the hand actually
 * travels its full span at some point during the window.
 */
const PHASES = [
  { ms: 2000, label: 'show your hand to the camera' },
  { ms: 8000, label: 'open and close your pinch, slowly, a few times' },
];

const SAMPLE_MS = 80;

function pct(arr, p) {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runGuidedReport({ state, TIMELINE, setStatus }) {
  const source = state.source;
  const canCalibrate = typeof source?.calibrate === 'function';

  const latencies = [];
  const intervals = [];
  const raws = [];
  const tVals = [];
  let present = 0;
  let lost = 0;
  let jumps = 0;
  let prevT = null;

  // Sample continuously across every phase, independent of the phase timers,
  // so latency and dropout statistics cover the whole session rather than one
  // window.
  let sampling = true;
  const sampler = setInterval(() => {
    const d = source?.diagnostics;
    if (!d) return;
    if (d.present) {
      present++;
      if (Number.isFinite(d.raw)) raws.push(d.raw);
      if (d.latency?.last > 0) latencies.push(d.latency.last);
      if (d.cadence?.intervalMedian > 0) intervals.push(d.cadence.intervalMedian);
      tVals.push(TIMELINE.smooth);
      if (prevT !== null && Math.abs(TIMELINE.smooth - prevT) > 0.25) jumps++;
      prevT = TIMELINE.smooth;
    } else {
      lost++;
    }
  }, SAMPLE_MS);

  const total = PHASES.reduce((a, p) => a + p.ms, 0);
  let elapsed = 0;

  for (const phase of PHASES) {
    // Tick the progress rule through the phase so it visibly moves.
    const steps = Math.max(1, Math.round(phase.ms / 200));
    for (let i = 0; i < steps; i++) {
      setStatus(phase.label, elapsed / total);
      await sleep(phase.ms / steps);
      elapsed += phase.ms / steps;
    }
  }

  // Calibrate from what the hand actually produced.
  let calibResult = null;
  if (typeof source?.calibrateObserved === 'function') {
    setStatus('reading your range', 0.97);
    calibResult = await source.calibrateObserved();
  }

  sampling = false;
  clearInterval(sampler);

  const d = source?.diagnostics;
  const calib = d?.calib ?? null;

  const report = {
    when: new Date().toISOString(),
    source: TIMELINE.source,
    delegate: state.flags?.delegate,
    cameraError: state.cameraError ?? null,
    workerError: d?.error ?? null,

    tracking: {
      samples: present + lost,
      trackedPct: present + lost ? Math.round((present / (present + lost)) * 100) : 0,
      lostSamples: lost,
    },

    // The exit-gate number. Must sit under a camera frame interval (~33ms at
    // 30Hz) or the filter tuning is calibrated against a rate never achieved.
    detectMs: {
      median: pct(latencies, 0.5),
      p95: pct(latencies, 0.95),
      max: latencies.length ? +Math.max(...latencies).toFixed(1) : null,
      n: latencies.length,
    },

    // Real detection cadence. detections is the count that ACTUALLY reached
    // inference - the number that exposed the broken drain loop, where the
    // report's own sampler kept logging a stale value while only 3 frames were
    // really processed. intervalMedian is how often a fresh hand position lands.
    cadence: {
      detections: source?.diagnostics?.cadence?.detections ?? null,
      intervalMedianMs: source?.diagnostics?.cadence?.intervalMedian ?? null,
      calibrationHistoryLen: source?.diagnostics?.cadence?.historyLen ?? null,
      effectiveHz: source?.diagnostics?.cadence?.intervalMedian
        ? +(1000 / source.diagnostics.cadence.intervalMedian).toFixed(1)
        : null,
    },

    // What calibration actually captured, and how wide the observed ratio ran.
    // A narrow span means the control will feel twitchy however it is filtered.
    calibration: calib,
    calibrationOutcome: calibResult
      ? (calibResult.type === 'calibrated'
          ? { ok: true, observed: calibResult.observed }
          : { ok: false, reason: calibResult.reason })
      : { ok: false, reason: 'no calibrateObserved on this source' },
    pinchRatio: {
      min: raws.length ? +Math.min(...raws).toFixed(3) : null,
      max: raws.length ? +Math.max(...raws).toFixed(3) : null,
      span: raws.length ? +(Math.max(...raws) - Math.min(...raws)).toFixed(3) : null,
      n: raws.length,
    },

    t: {
      min: tVals.length ? +Math.min(...tVals).toFixed(3) : null,
      max: tVals.length ? +Math.max(...tVals).toFixed(3) : null,
      reachedBothEnds: tVals.length
        ? Math.min(...tVals) < 0.12 && Math.max(...tVals) > 0.88
        : false,
      visibleJumps: jumps,
    },

    fps: Math.round(state.fps ?? 0),
    residentMiB: Math.round((state.renderer?.residentBytes ?? 0) / 1048576),
    frameCount: state.renderer?.count ?? 0,
  };

  try {
    await fetch('/_shot/hand-report.json', {
      method: 'POST',
      body: JSON.stringify(report, null, 2),
    });
    setStatus('done — you can close this', 1);
  } catch (err) {
    setStatus('could not write report — is serve.py running?', 1);
  }
  console.info('[casing] hand report', report);
  return report;
}
