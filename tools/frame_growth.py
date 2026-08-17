"""Pick the crop for a satellite series from where the change actually is, then
tone-match the frames.

Two problems, both specific to annual composites, both solved here.

FRAMING. Guessing a crop from a contact sheet is how you end up with the Palm
Jumeirah half out of frame. Instead the change is measured per pixel across the run
and the crop is chosen to enclose it: compute |last - first| on a blurred, tone-
matched pair, then find the delivery-aspect window maximising enclosed change. Open
sea and deep desert contribute nothing and get cropped away, which is doubly useful
because open sea is also the least stable part of the frame.

TONE. The Dubai run measured 98.6% reversal raw and still 51.6% after a two-point
linear normalisation. The anchor stability scores said why: there is no stable dark
anchor anywhere in the frame. The desert patches hold to within 10 luma levels
across 38 years, but every sea patch swings 50-89, because Landsat annual composites
over water vary with sun glint, turbidity and the 5/7/8/9 sensor handover. A linear
fit through an unstable anchor injects the very error it is meant to remove.

So tone is handled by full per-channel CDF (histogram) matching to a reference
frame instead. It is more aggressive than a linear fit and that is the point: it
forces every frame to one tonal distribution, which is what stops the sea flickering
as the hand moves. The real signal here is spatial - islands and street grids
appearing - and spatial structure survives a histogram match untouched. The cost is
that as land replaces water the frame's true distribution does shift, so matching
gives back a little of that change; for a subject whose payload is "a shape appeared
in the water" that is a trade worth making.

    python tools/frame_growth.py <in-dir> <out-dir> [aspect]
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter


def match_channel(src: np.ndarray, ref: np.ndarray) -> np.ndarray:
    """Map src's per-channel CDF onto ref's. Both uint8 HxWx3."""
    out = np.empty_like(src)
    for c in range(3):
        s_hist = np.bincount(src[..., c].ravel(), minlength=256).astype(np.float64)
        r_hist = np.bincount(ref[..., c].ravel(), minlength=256).astype(np.float64)
        s_cdf = np.cumsum(s_hist) / max(s_hist.sum(), 1)
        r_cdf = np.cumsum(r_hist) / max(r_hist.sum(), 1)
        lut = np.interp(s_cdf, r_cdf, np.arange(256)).astype(np.uint8)
        out[..., c] = lut[src[..., c]]
    return out


def best_crop(change: np.ndarray, aspect: float) -> tuple[int, int, int, int]:
    """Window of the given aspect enclosing the most change.

    Scored on the MEAN change inside the window rather than the sum, or the answer
    is always the whole frame. A floor on window size stops it collapsing onto a
    single bright pixel.
    """
    H, W = change.shape
    integral = change.cumsum(0).cumsum(1)
    integral = np.pad(integral, ((1, 0), (1, 0)))

    def window_sum(y0, x0, h, w):
        return (integral[y0 + h, x0 + w] - integral[y0, x0 + w]
                - integral[y0 + h, x0] + integral[y0, x0])

    best = (-1.0, 0, 0, W, H)
    # Sweep window heights from half the frame up to the whole frame. Below half
    # the ground area gets too small to read as a city.
    for h in range(H // 2, H + 1, max(1, H // 40)):
        w = int(round(h * aspect))
        if w > W:
            w = W
            h = int(round(w / aspect))
            if h > H:
                continue
        for y0 in range(0, H - h + 1, max(1, (H - h) // 12 + 1)):
            for x0 in range(0, W - w + 1, max(1, (W - w) // 12 + 1)):
                s = window_sum(y0, x0, h, w)
                # Reward density, but bias gently toward larger windows so a tight
                # crop on one island does not beat a crop holding the whole coast.
                score = (s / (h * w)) * (h * w) ** 0.12
                if score > best[0]:
                    best = (score, x0, y0, w, h)
    return best[1], best[2], best[3], best[4]


def main(in_dir: Path, out_dir: Path, aspect: float) -> None:
    files = sorted(f for f in in_dir.iterdir()
                   if f.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"})
    print(f"  {len(files)} frames, native {Image.open(files[0]).size}")

    first = np.asarray(Image.open(files[0]).convert("RGB"))
    last = np.asarray(Image.open(files[-1]).convert("RGB"))
    # Tone-match before differencing, or the change map is a map of the year's haze.
    a = match_channel(first, last)
    # Blur hard: we want regions of change, not per-pixel noise between composites.
    small = lambda x: np.asarray(  # noqa: E731
        Image.fromarray(x).resize((480, 270)).filter(ImageFilter.GaussianBlur(3)),
        dtype=np.float32)
    change = np.abs(small(a) - small(last)).mean(axis=2)

    x0s, y0s, ws, hs = best_crop(change, aspect)
    H, W = change.shape
    fx, fy = x0s / W, y0s / H
    fw, fh = ws / W, hs / H
    print(f"  change-weighted crop: x={fx:.3f} y={fy:.3f} w={fw:.3f} h={fh:.3f}")
    inside = change[y0s:y0s + hs, x0s:x0s + ws].mean()
    print(f"  mean change inside crop {inside:.2f} vs {change.mean():.2f} whole frame")

    ref = np.asarray(Image.open(files[-1]).convert("RGB"))
    W0, H0 = Image.open(files[0]).size
    cx0, cy0 = int(fx * W0), int(fy * H0)
    cx1, cy1 = cx0 + int(fw * W0), cy0 + int(fh * H0)
    ref_crop = ref[cy0:cy1, cx0:cx1]

    out_dir.mkdir(parents=True, exist_ok=True)
    for f in files:
        im = np.asarray(Image.open(f).convert("RGB"))[cy0:cy1, cx0:cx1]
        Image.fromarray(match_channel(im, ref_crop)).save(out_dir / f.name)
    print(f"  wrote {len(files)} cropped, tone-matched frames to {out_dir}")
    print(f"  crop in source px: {cx1-cx0}x{cy1-cy0} at ({cx0},{cy0})")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]), Path(sys.argv[2]),
         float(sys.argv[3]) if len(sys.argv) > 3 else 16 / 9)
