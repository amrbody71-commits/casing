"""Measure an already-extracted frame sequence, for sources that arrive as stills.

analyse_clip.py takes a video and samples it. This takes a directory of frames and
measures the sequence that will actually ship, which is the thing that matters once
frames exist — a satellite series is stills from the start, and decimation choices
have already been made by the time you want to check them.

    python tools/measure_frames.py <dir> [glob]

Camera lock is measured between CONSECUTIVE frames rather than against frame 0.
Correlating against a fixed reference reads a growing subject as camera drift: a
city filling in changes most of the frame, so the correlation peak wanders even
when the camera is bolted down. This cost a previous pass a false positive.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

W, H = 960, 540


def phase_shift(a: np.ndarray, b: np.ndarray) -> tuple[int, int]:
    """Integer (dy, dx) offset of b relative to a, via FFT phase correlation."""
    A, B = np.fft.fft2(a), np.fft.fft2(b)
    R = A * np.conj(B)
    R /= np.abs(R) + 1e-9
    c = np.fft.ifft2(R).real
    iy, ix = np.unravel_index(int(np.argmax(c)), c.shape)
    if iy > c.shape[0] // 2:
        iy -= c.shape[0]
    if ix > c.shape[1] // 2:
        ix -= c.shape[1]
    return int(iy), int(ix)


def measure(d: Path, pattern: str = "*") -> dict:
    files = sorted(f for f in d.glob(pattern)
                   if f.suffix.lower() in {".png", ".webp", ".jpg", ".jpeg"})
    if len(files) < 4:
        raise SystemExit(f"only {len(files)} frames in {d}")

    native = Image.open(files[0]).size
    g = np.stack([
        np.asarray(Image.open(f).convert("L").resize((W, H)), dtype=np.float32)
        for f in files
    ])

    cum = np.zeros(2)
    worst_step = 0
    for i in range(1, len(g)):
        dy, dx = phase_shift(g[i - 1], g[i])
        cum += (dy, dx)
        worst_step = max(worst_step, abs(dy), abs(dx))

    prog = np.array([np.abs(f - g[0]).mean() for f in g])
    step = np.diff(prog)
    rise = float(prog.max() - prog.min()) or 1.0
    reversal = float(-step[step < 0].sum()) / rise * 100
    half = float(prog[len(prog) // 2] / (prog.max() or 1)) * 100

    neigh = np.array([np.abs(g[i] - g[i - 1]).mean() for i in range(1, len(g))])

    return {
        "dir": str(d),
        "frames": len(files),
        "native": f"{native[0]}x{native[1]}",
        "driftNetPx": f"({cum[1]:+.0f},{cum[0]:+.0f}) at {W}x{H}",
        "driftWorstStepPx": worst_step,
        "progressRise": round(rise, 2),
        "reversalPct": round(reversal, 1),
        "halfwayPct": round(half, 1),
        "endLuminance": [round(float(g[0].mean()), 1), round(float(g[-1].mean()), 1)],
        # Near-identical neighbours mean the scrub stalls in place over that span —
        # invisible in every other number here.
        "duplicateNeighbours": int((neigh < 0.05).sum()),
        "neighbourDiff": [round(float(neigh.min()), 2),
                          round(float(np.median(neigh)), 2),
                          round(float(neigh.max()), 2)],
        "progressCurve": [round(float(v), 1) for v in prog],
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    r = measure(Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else "*")
    for k, v in r.items():
        print(f"  {k:20} {v}")
