"""Radiometrically normalise an annual satellite frame series.

WHY THIS IS NEEDED. The Dubai series is one frame per year, and each frame is a
separate cloud-free annual composite: different sun angles, different atmospheric
haze, different sensors across the Landsat 5/7/8/9 handover, different water
turbidity. The urban growth underneath is perfectly monotonic, but the raw sequence
measured 98.6% reversal, because mean-absolute-difference from frame 0 is dominated
by whole-frame colour shifts rather than by the city. The sea visibly changes from
deep blue to green to teal and back across the run.

That matters for two separate reasons, and the second is the important one:

  1. It makes the monotonicity metric meaningless.
  2. It makes the SCRUB FLICKER. Every scene here maps hand position onto frame
     index, so a frame-to-frame colour shift becomes a colour shift that tracks the
     viewer's hand. Time passing does not change the colour of the sea, so the eye
     reads it as a rendering bug, not as history.

METHOD. Two-point linear correction per channel, fitted on regions that do not
change. An unchanging patch of open sea gives the dark anchor, an unchanging patch
of inland desert the bright anchor; each frame's pair is mapped onto the reference
frame's pair. This is relative radiometric normalisation and it is deliberately
chosen over whole-frame histogram matching: matching whole-frame statistics would
fight the real signal, because turning sea into island genuinely changes the
frame's brightness distribution and a histogram match would partly undo exactly the
change we are trying to show.

Candidate anchor patches are scored for stability before use, and the two flattest
win, so the choice is measured rather than asserted.

    python tools/normalise_satellite.py <in-dir> <out-dir>
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# Normalized (x, y, w, h) candidate anchors. Deliberately more than needed: which
# ones stay put is a property of the particular scene, so they get scored.
CANDIDATES = {
    "sea-topleft":     (0.02, 0.04, 0.14, 0.16),
    "sea-left":        (0.02, 0.34, 0.10, 0.16),
    "sea-bottomleft":  (0.03, 0.72, 0.10, 0.14),
    "desert-topright": (0.84, 0.06, 0.14, 0.16),
    "desert-right":    (0.88, 0.40, 0.10, 0.18),
    "desert-bottom":   (0.62, 0.88, 0.14, 0.10),
}


def patch_means(frames: list[np.ndarray], rect) -> np.ndarray:
    """Per-frame, per-channel mean of one normalized rect. -> (n, 3)"""
    h, w = frames[0].shape[:2]
    x, y, pw, ph = rect
    x0, y0 = int(x * w), int(y * h)
    x1, y1 = int((x + pw) * w), int((y + ph) * h)
    return np.stack([f[y0:y1, x0:x1].reshape(-1, 3).mean(axis=0) for f in frames])


def score_stability(series: np.ndarray) -> float:
    """How flat is this patch across the run? Lower is more stable.

    Scored as the residual spread AFTER removing a linear trend, plus the size of
    the trend itself. A patch that drifts steadily is being built on; a patch that
    jitters is picking up atmosphere, which is exactly the signal we want to
    measure and remove — but a good ANCHOR needs to be free of real change, so both
    terms count against it.
    """
    lum = series.mean(axis=1)
    n = len(lum)
    t = np.arange(n)
    slope, intercept = np.polyfit(t, lum, 1)
    trend = abs(slope) * n
    residual = float(np.std(lum - (slope * t + intercept)))
    return trend * 2.0 + residual


def main(in_dir: Path, out_dir: Path) -> None:
    files = sorted(f for f in in_dir.iterdir()
                   if f.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"})
    if len(files) < 4:
        raise SystemExit(f"only {len(files)} frames in {in_dir}")
    frames = [np.asarray(Image.open(f).convert("RGB"), dtype=np.float32) for f in files]

    scored = []
    for name, rect in CANDIDATES.items():
        s = patch_means(frames, rect)
        scored.append((score_stability(s), name, rect, s))
    scored.sort(key=lambda r: r[0])
    for s, name, _, series in scored:
        lum = series.mean(axis=1)
        print(f"  anchor {name:16} stability {s:7.2f}  luma {lum.min():6.1f}-{lum.max():6.1f}")

    # Darkest stable patch anchors the low end, brightest the high end. Picking by
    # brightness rather than by name keeps this reusable for another location.
    stable = scored[:4]
    stable.sort(key=lambda r: r[3].mean())
    dark, bright = stable[0], stable[-1]
    print(f"\n  using dark anchor  : {dark[1]}")
    print(f"  using bright anchor: {bright[1]}")

    lo_all, hi_all = dark[3], bright[3]
    # Reference is the LAST frame: the final state is what the piece arrives at, so
    # it is the one that should stay exactly as published.
    ref = len(frames) - 1
    lo_ref, hi_ref = lo_all[ref], hi_all[ref]

    out_dir.mkdir(parents=True, exist_ok=True)
    max_corr = 0.0
    for i, (f, path) in enumerate(zip(frames, files)):
        out = np.empty_like(f)
        for c in range(3):
            lo, hi = lo_all[i, c], hi_all[i, c]
            span = hi - lo
            if abs(span) < 1e-3:
                out[..., c] = f[..., c]
                continue
            gain = (hi_ref[c] - lo_ref[c]) / span
            offset = lo_ref[c] - gain * lo
            out[..., c] = f[..., c] * gain + offset
            max_corr = max(max_corr, abs(gain - 1.0))
        Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).save(out_dir / path.name)
    print(f"\n  wrote {len(files)} frames to {out_dir}")
    print(f"  largest per-channel gain correction: {max_corr*100:.1f}%")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]), Path(sys.argv[2]))
