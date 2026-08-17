/**
 * tracking-panel.js — the corner readout that shows the hand being tracked.
 *
 * Adopted from the original reel, whose single best decision was showing the
 * skeleton: without it a viewer sees footage scrubbing for no visible reason,
 * and the causality that makes the whole thing impressive is invisible.
 *
 * Redesigned rather than copied. Theirs is a generic floating window with a
 * title bar and a close button — it reads like a dev tool someone forgot to
 * remove. Ours has no chrome, no button, and a webcam feed desaturated to near
 * monochrome so it never competes with the plate. It is a readout, not a window.
 *
 * The feed is drawn from the hidden <video> element (the un-cloned camera
 * track), while the worker consumes a cloned track for inference. Two sinks,
 * one camera — which is why source-hand.js clones rather than sharing.
 */

const EG_BLUE = '#1B4FD8';
const TURA = '#F4F0E6';

/** MediaPipe hand skeleton connectivity. */
const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4],             // thumb
  [0, 5], [5, 6], [6, 7], [7, 8],             // index
  [5, 9], [9, 10], [10, 11], [11, 12],        // middle
  [9, 13], [13, 14], [14, 15], [15, 16],      // ring
  [13, 17], [17, 18], [18, 19], [19, 20],     // pinky
  [0, 17],                                    // palm closing edge
];

export function createTrackingPanel({ canvas, video, flags }) {
  const ctx = canvas.getContext('2d');

  /**
   * Panel geometry as a fraction of the stage. Bottom-left by default,
   * bottom-right under ?panel=right — which side reads better depends on where
   * the plate's own subject sits, and that changes with the footage.
   */
  const geom = () => {
    // Sized off HEIGHT, not width. Width-relative sizing was fine on a 9:16
    // stage but made the panel dominate once the stage went full-bleed 16:9 —
    // 30% of a wide canvas is a very large box. Height-relative keeps it
    // proportionate whatever aspect the plate and monitor turn out to be.
    const h = canvas.height * 0.20;
    const w = h * (16 / 9);
    const pad = canvas.height * 0.045;
    const x = flags.panelSide === 'right' ? canvas.width - w - pad : pad;
    return { x, y: canvas.height - h - pad, w, h };
  };

  /** Normalized rect the overlay should avoid — consumed by app.js so the
   *  readout and the panel never fight for the same corner. */
  function bounds() {
    const g = geom();
    return { x: g.x / canvas.width, y: g.y / canvas.height, w: g.w / canvas.width, h: g.h / canvas.height };
  }

  function draw({ landmarks, present, dim }) {
    if (flags.panel === false) return;
    const g = geom();

    ctx.save();

    // Feed. Desaturated hard so it reads as instrumentation rather than as a
    // second image competing with the plate.
    if (video && video.readyState >= 2) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(g.x, g.y, g.w, g.h);
      ctx.clip();
      ctx.filter = 'grayscale(1) contrast(0.85) brightness(0.75)';
      // Mirror to match the overlay's mapping, so the hand in the panel moves
      // the same direction as the rule on the plate.
      if (flags.mirror !== false) {
        ctx.translate(g.x + g.w, g.y);
        ctx.scale(-1, 1);
        ctx.drawImage(video, 0, 0, g.w, g.h);
      } else {
        ctx.drawImage(video, g.x, g.y, g.w, g.h);
      }
      ctx.restore();
    } else {
      ctx.fillStyle = 'rgba(10,9,6,0.85)';
      ctx.fillRect(g.x, g.y, g.w, g.h);
    }

    // Hairline edge in the pigment: the only chrome, and it reads as a rule
    // rather than a window frame.
    ctx.strokeStyle = 'rgba(27,79,216,0.55)';
    ctx.lineWidth = Math.max(1, canvas.width / 1080);
    ctx.strokeRect(g.x, g.y, g.w, g.h);

    // Skeleton. Dimmed while the pinch rule crosses the panel so the two do
    // not compete for the same pixels.
    if (present && landmarks) {
      ctx.globalAlpha = dim ? 0.4 : 1;
      const px = (lm) => {
        const nx = flags.mirror === false ? lm.x : 1 - lm.x;
        return { x: g.x + nx * g.w, y: g.y + lm.y * g.h };
      };
      const scale = canvas.width / 1080;

      ctx.strokeStyle = EG_BLUE;
      ctx.lineWidth = Math.max(1, 1.8 * scale);
      ctx.beginPath();
      for (const [i, j] of BONES) {
        const a = px(landmarks[i]);
        const b = px(landmarks[j]);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      // Every joint in the pigment, but 4 and 8 — the two the metric actually
      // reads — picked out in limestone.
      for (let i = 0; i < landmarks.length; i++) {
        const p = px(landmarks[i]);
        const key = i === 4 || i === 8;
        ctx.fillStyle = key ? TURA : 'rgba(27,79,216,0.9)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, (key ? 3.2 : 2) * scale, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  return { draw, bounds };
}
