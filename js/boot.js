/**
 * boot.js — URL flags, capability gate, then hand off to app.js.
 *
 * House pattern from omr/js/boot.js and world-cams: parse flags into one
 * frozen object, feature-detect (never UA-sniff), then dynamically import
 * the real entry point so a capability failure shows a designed message
 * instead of a stack trace against a blank canvas.
 *
 * Flags — every debug path is a query param, because the alternative is
 * commenting code in and out during a recording session:
 *   ?hand=0     drive t from the pointer instead of the camera. Synthesizes a
 *               full 21-landmark array so the downstream chain is byte-identical
 *               to the webcam path (see source-synth.js) — this is the only way
 *               the render path is verifiable without a person in front of a lens.
 *   ?t=<0..1>   force an exact t and hold it. For deterministic screenshot diffs.
 *   ?auto=1     sweep t as a triangle wave. For unattended render checks.
 *   ?debug=1    landmark overlay + HUD (fps, layer index, raw ratio, filtered t,
 *               dxHat, detect latency, resident texture MB, context-lost flag).
 *   ?panel=0    hide the tracking panel. Reserved for panel-free b-roll.
 *   ?check=1    run selftest.js invariants and report.
 *   ?rec=1      recording flow: hold at ARMED until Space, then count down.
 *               Without it the public flow auto-advances (a visitor has no way
 *               to know a keypress is expected).
 *   ?delegate=cpu
 *               force MediaPipe's CPU delegate. Default is GPU, chosen by
 *               measurement: CPU ran ~92ms/frame here against ~13ms on GPU,
 *               and downscaling did not help because the cost is dominated by
 *               the model's fixed internal input size. Kept as an escape hatch
 *               in case GPU contention shows up as bimodal frame times under
 *               recording load.
 */

const params = new URLSearchParams(location.search);

const num = (key, fallback) => {
  const raw = params.get(key);
  if (raw === null) return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? v : fallback;
};
// `?flag` and `?flag=1` are both true; `?flag=0` is the only way to turn a
// default-on flag off.
const bool = (key, fallback) => {
  if (!params.has(key)) return fallback;
  const raw = params.get(key);
  return raw !== '0' && raw !== 'false';
};

/**
 * A phone or tablet: coarse pointer AND no hover. Feature detection, never a UA
 * string, per house convention. ?touch=1 / ?touch=0 force it either way.
 *
 * Load-bearing for the public link, which lives in an Instagram bio where
 * essentially all the traffic is mobile. Nothing else caught this: a modern phone
 * reports WebGL2, plenty of array-texture layers and a getUserMedia, so it passed
 * every capability check and then tried to upload 267 MiB of texture and run hand
 * tracking. Computed out here rather than inside the object because FLAGS is frozen
 * and `hand` has to be derived from it.
 */
const TOUCH = params.get('touch') === '1' ? true
  : params.get('touch') === '0' ? false
  : window.matchMedia('(hover: none) and (pointer: coarse)').matches;

export const FLAGS = Object.freeze({
  touch:  TOUCH,
  // Mobile drives the timeline with a finger, so the camera path is off there
  // whatever ?hand says: MediaPipe on a phone is slow enough to read as broken,
  // and it would prompt for a camera the page then wastes.
  hand:   TOUCH ? false : bool('hand', true),
  // No camera on the touch path, so the tracking panel would be an empty box.
  panel:  TOUCH ? false : bool('panel', true),
  // A webcam is a mirror by convention; without mirroring, moving your hand
  // right moves the rule left and the control feels inverted.
  mirror: bool('mirror', true),
  debug:  bool('debug', false),
  check:  bool('check', false),
  rec:    bool('rec', false),
  auto:   bool('auto', false),
  // null means "not pinned"; 0 is a legitimate pinned value, so this cannot
  // use a falsy check.
  t:      params.has('t') ? Math.min(1, Math.max(0, num('t', 0))) : null,
  delegate: params.get('delegate') === 'cpu' ? 'cpu' : 'gpu',
  // Dev only: sample the live camera path for ~9s and POST a summary to
  // serve.py, so the tracking numbers land in a file instead of needing to be
  // read off a HUD and retyped.
  report: bool('report', false),
  // ?panel=right moves the tracking readout to the bottom-right. Which side
  // reads better depends on where the plate's subject sits.
  panelSide: params.get('panel') === 'right' ? 'right' : 'left',
  // The stage is full-bleed; this decides how the plate fits it. Default cover
  // fills the glass (right for filming a monitor); contain letterboxes when the
  // plate's own edges matter.
  fit: params.get('fit') === 'contain' ? 'contain' : 'cover',
  // ?scene=<name> loads assets/scenes/<name>/. Every subject-specific thing — the
  // readout's semantics, the caption, the focal region, the plate aspect — already
  // lives in that folder's manifest, so a new scene is frames plus a manifest and
  // no code at all.
  //
  // The default is 'build', the pyramid rising course by course. It supersedes the
  // casing restoration this project was named for: the casing changed a SURFACE,
  // which is nearly invisible at phone size because the silhouette never moves,
  // while the build changes the silhouette from bare ground to 147 metres of stone.
  // Pass ?scene=legacy-frames to load the old assets/frames/ placeholder.
  scene: (params.get('scene') || '').replace(/[^a-z0-9_-]/gi, '') || 'build',
});

/** Paint a terminal failure into #fault. Loud on purpose: during a take the
 *  author needs to know to cut, not discover it in post. */
export function fault(message, detail) {
  const el = document.getElementById('fault');
  if (el) {
    el.textContent = detail ? `${message}\n\n${detail}` : message;
    el.classList.add('is-shown');
  }
  console.error('[casing]', message, detail ?? '');
}

function capabilityGate() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl) {
    return 'This needs WebGL2. Chrome or Edge on a desktop will run it.';
  }
  // TEXTURE_2D_ARRAY is core in WebGL2, but the frame store depends on having
  // enough layers for the whole sequence — check rather than discover it at
  // upload time with a silent black canvas.
  const maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
  if (maxLayers < 36) {
    return `This GPU allows ${maxLayers} array-texture layers; the frame store needs 36.`;
  }
  // Only the camera path needs getUserMedia. ?hand=0 deliberately does not,
  // which is what makes the render path testable without a webcam.
  if (FLAGS.hand && !navigator.mediaDevices?.getUserMedia) {
    return 'No camera API here. Add ?hand=0 to drive it with the pointer instead.';
  }
  if (FLAGS.hand && !window.isSecureContext) {
    return 'The camera needs a secure context — use http://localhost, not file:// or a LAN IP.';
  }
  return null;
}

const blocker = capabilityGate();
if (blocker) {
  fault(blocker);
} else {
  if (!FLAGS.hand) document.body.dataset.pointer = '1';
  import('./app.js')
    .then((m) => m.start(FLAGS))
    .catch((err) => fault('Failed to start.', err?.stack || String(err)));
}
