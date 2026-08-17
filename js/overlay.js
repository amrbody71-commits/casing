/**
 * overlay.js — the pinch rule. The signature element.
 *
 * A hairline in Egyptian blue drawn between the thumb tip and the index tip in
 * real screen space, with the readout floating at its midpoint. The interface is
 * physically attached to the hand, which is what makes the gesture legible to a
 * viewer who otherwise just sees someone waving at a screen.
 *
 * Four behaviours here exist because a review pointed out that each one, left
 * unspecified, would land in the recording as something that reads like a bug:
 *
 *  · Hand loss fades the rule out over ~200ms instead of popping it off. t is
 *    held on loss (never snapped), so a hard disappearance would look like a
 *    crash while the image sat still.
 *  · The readout anchor is clamped to a safe-area inset, so a hand near the
 *    frame edge cannot push the numeral off-screen.
 *  · The rule drops its glow while latched. Otherwise a velocity-frozen
 *    timeline is indistinguishable on camera from lost tracking — the image
 *    stops responding either way, and the author cannot tell which.
 *  · The panel dims when the rule crosses it, so the two never fight.
 */

import { formatReadout, readoutColour } from './readout.js';

const EG_BLUE = '#1B4FD8';
const EG_GLOW = '#4FA8FF';
const TURA = '#F4F0E6';

/** Fade rate for presence, in the house exponential form. */
const FADE_LAMBDA = 12;

export function createOverlay({ canvas, manifest, flags }) {
  const ctx = canvas.getContext('2d');
  let alpha = 0;          // eased presence
  let lastPresent = false;

  /**
   * Map a normalized landmark to canvas pixels.
   *
   * MediaPipe gives x relative to the camera frame's WIDTH and y to its HEIGHT,
   * and the camera is 16:9 while the stage is 9:16 — so this is a deliberate
   * stretch, not an aspect-preserving fit. That is the right call here: the hand
   * is the only spatial reference on screen, so what matters is that moving left
   * moves the rule left across the full stage, not that the mapping is
   * geometrically faithful to a camera frame nobody sees at full size.
   *
   * x is mirrored by default because a webcam is a mirror by convention: without
   * it, moving your hand right moves the rule left and the control feels
   * inverted. ?mirror=0 disables it.
   */
  function toCanvas(lm) {
    const x = flags.mirror === false ? lm.x : 1 - lm.x;
    return { x: x * canvas.width, y: lm.y * canvas.height };
  }

  /**
   * The ARMED hold frame's readout, and the countdown.
   *
   * ARMED is the recording's opening footage, so it is composed rather than
   * left blank: the readout sits at a fixed lower-third position in weathered
   * --core (the present-day end of the ramp), the pinch rule stays hidden until
   * a hand is first seen, and no instruction text is drawn on canvas — the
   * author knows the key, and a visitor gets the wording from CALIBRATE.
   *
   * The countdown reuses that same numeral position and ticks 3·2·1 in
   * limestone, so no extra chrome enters frame and the digit hands off naturally
   * into the live readout at LIVE.
   */
  function drawStatic({ t, countdown }) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const scale = canvas.width / 1080;
    const size = Math.round(52 * scale);
    ctx.save();
    ctx.font = `700 ${size}px ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fontVariantNumeric = 'tabular-nums';
    ctx.letterSpacing = `${Math.round(4 * scale)}px`;
    ctx.shadowColor = 'rgba(10,9,6,0.85)';
    ctx.shadowBlur = 16 * scale;

    const cx = canvas.width * 0.5;
    const cy = canvas.height * 0.72;      // lower third

    if (countdown != null) {
      ctx.fillStyle = TURA;
      ctx.fillText(String(countdown), cx, cy);
    } else {
      const { value, suffix } = formatReadout(manifest?.readout, t);
      ctx.fillStyle = readoutColour(t);
      const valueW = ctx.measureText(value).width;
      ctx.fillText(value, cx, cy);
      if (suffix) {
        ctx.font = `700 ${Math.round(size * 0.4)}px ui-sans-serif, system-ui, sans-serif`;
        ctx.fillStyle = EG_BLUE;
        ctx.shadowBlur = 0;
        const sw = ctx.measureText(suffix).width;
        ctx.fillText(suffix, cx + valueW / 2 + sw / 2 + size * 0.14, cy + size * 0.13);
      }
    }
    ctx.restore();
  }

  /**
   * Push a readout box clear of a rect it would otherwise sit on top of.
   *
   * The rule may cross the tracking panel — it is attached to the hand and the
   * hand goes where it goes — but the NUMERAL must not, and originally nothing
   * stopped it. The panel dimmed when the rule crossed it, which was mistaken for
   * collision handling; dimming the thing underneath does not make a number
   * legible on top of a face. The first real capture put a nine-digit figure
   * straight across the webcam feed.
   *
   * Resolved vertically, not horizontally: the readout tracks the hand's x, so
   * sliding it sideways breaks the sense that it is attached to the pinch, while
   * moving it up or down keeps that intact. Above is preferred because the panel
   * sits low in frame; below is the fallback when there is no room above.
   */
  function avoidRect(cy, halfH, rect, box) {
    if (!rect) return cy;
    const overlapsX = box.right > rect.x * canvas.width
      && box.left < (rect.x + rect.w) * canvas.width;
    if (!overlapsX) return cy;
    const top = rect.y * canvas.height;
    const bottom = (rect.y + rect.h) * canvas.height;
    if (cy + halfH < top || cy - halfH > bottom) return cy;   // already clear
    const above = top - halfH - 8;
    const below = bottom + halfH + 8;
    if (above > halfH + 8) return above;
    if (below < canvas.height - halfH - 8) return below;
    return cy;   // nowhere to go; leave it rather than push it off-screen
  }

  function draw({ t, landmarks, present, latched, avoid = null, immediate = false }) {
    const dt = 1 / 60;
    if (immediate) {
      // Skip the fade when priming synchronously (first paint, or a headless
      // probe): rAF may never fire in a hidden pane, so an eased alpha starting
      // at 0 would leave the overlay permanently invisible with nothing to
      // advance it.
      alpha = present ? 1 : 0;
    } else {
      alpha += ((present ? 1 : 0) - alpha) * (1 - Math.exp(-FADE_LAMBDA * dt));
    }
    lastPresent = present;
    if (alpha < 0.01 || !landmarks) return;

    const a = toCanvas(landmarks[4]);   // thumb tip
    const b = toCanvas(landmarks[8]);   // index tip

    const scale = canvas.width / 1080;  // keep weights constant across sizes
    ctx.save();
    ctx.globalAlpha = alpha;

    // ── The rule ──────────────────────────────────────────────────────────
    // Glow only when live. Dropping it while latched is the tell that the
    // timeline is frozen deliberately rather than lost.
    if (!latched) {
      ctx.shadowColor = EG_GLOW;
      ctx.shadowBlur = 14 * scale;
    }
    ctx.strokeStyle = EG_BLUE;
    ctx.lineWidth = Math.max(1, 2.5 * scale);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // Endpoint pips in limestone, so the two landmarks the metric actually
    // reads are the two the viewer's eye lands on.
    ctx.shadowBlur = 0;
    ctx.fillStyle = TURA;
    for (const p of [a, b]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(1.5, 3.5 * scale), 0, Math.PI * 2);
      ctx.fill();
    }

    // ── The readout ───────────────────────────────────────────────────────
    const { value, suffix } = formatReadout(manifest?.readout, t);
    if (value) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const size = Math.round(52 * scale);
      ctx.font = `700 ${size}px ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // Tabular figures so the numeral does not jitter horizontally as digits
      // change — very visible when it is attached to a moving hand.
      ctx.fontVariantNumeric = 'tabular-nums';
      ctx.letterSpacing = `${Math.round(4 * scale)}px`;

      const suffixSize = Math.round(size * 0.4);
      // Measure the numeral at the DISPLAY font, before any switch to the
      // smaller suffix font. Measuring afterwards returns a width for the small
      // face, which placed the suffix short and printed "BCE" on top of the
      // digits — visible in the first real-footage capture.
      const valueW = ctx.measureText(value).width;
      const totalW = valueW + (suffix ? suffixSize * 2.4 : 0);

      // Safe-area clamp: a hand at the frame edge must not push the numeral off.
      const inset = Math.max(totalW / 2 + 12 * scale, 40 * scale);
      const cx = Math.min(canvas.width - inset, Math.max(inset, mid.x));
      let cy = Math.min(canvas.height - 60 * scale, Math.max(60 * scale, mid.y - 46 * scale));

      // Then keep it off the tracking panel.
      cy = avoidRect(cy, size * 0.62, avoid, {
        left: cx - totalW / 2,
        right: cx + totalW / 2,
      });

      ctx.fillStyle = readoutColour(t);
      ctx.shadowColor = 'rgba(10,9,6,0.85)';
      ctx.shadowBlur = 16 * scale;
      ctx.fillText(value, cx, cy);

      if (suffix) {
        ctx.font = `700 ${suffixSize}px ui-sans-serif, system-ui, sans-serif`;
        ctx.letterSpacing = `${Math.round(2 * scale)}px`;
        ctx.fillStyle = EG_BLUE;
        ctx.shadowBlur = 0;
        // Both strings are centre-aligned, so the gap has to clear half the
        // numeral AND half the suffix.
        const suffixW = ctx.measureText(suffix).width;
        ctx.fillText(
          suffix,
          cx + valueW / 2 + suffixW / 2 + suffixSize * 0.35,
          cy + suffixSize * 0.32,
        );
      }
    }

    // ── Debug: all 21 landmarks ───────────────────────────────────────────
    if (flags.debug) {
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(79,168,255,0.75)';
      for (let i = 0; i < landmarks.length; i++) {
        const p = toCanvas(landmarks[i]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.2 * scale, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  return { draw, drawStatic, get alpha() { return alpha; } };
}
