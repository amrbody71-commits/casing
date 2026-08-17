"""Score a candidate clip on the one property the hand control depends on:
monotonicity.

A generative video model is not an interpolator. Given a prompt it produces a
plausible video, and "plausible" routinely includes motion that goes out and
comes back — a camera drift, a shadow sweeping across and returning, clouds
crossing. That is fine for a video you watch and fatal for a video you SCRUB:
if frame 60 of 120 is not "halfway between the ends", then pinching to the
middle shows something the hand did not ask for, and the control stops feeling
causal. No amount of filter tuning repairs it.

So each clip gets three measurements:

  progress   Mean absolute difference of each frame from frame 0. On a clean
             unidirectional transformation this rises monotonically. Every step
             where it FALLS is content reverting to an earlier state.

  reversal   Total downward movement in that curve as a fraction of its full
             rise. 0 is perfect. Anything past a few percent will be felt.

  cuts       Large frame-to-frame jumps, which mean a hard cut the prompt asked
             the model not to make.

Camera motion is measured separately with ffmpeg's vidstabdetect, which reports
per-frame translation — the specific failure the prompts try hardest to avoid.

    python casing/tools/analyse_clip.py <video> [<video> ...]
"""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

SAMPLES = 48        # frames to extract per clip
WIDTH = 320         # downscale: we want structural change, not detail


def extract(video: Path, outdir: Path) -> list[Path]:
    """Evenly sample SAMPLES frames across the whole clip."""
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(video),
         "-vf", f"scale={WIDTH}:-1,fps=source_fps",
         "-frames:v", "100000", str(outdir / "f%05d.png")],
        check=True,
    )
    frames = sorted(outdir.glob("f*.png"))
    if not frames:
        return []
    # Pick SAMPLES evenly spaced frames rather than re-decoding at a fixed fps,
    # so the sampling is independent of the source frame rate.
    idx = np.linspace(0, len(frames) - 1, min(SAMPLES, len(frames))).round().astype(int)
    return [frames[i] for i in idx]


def load(paths: list[Path]) -> np.ndarray:
    return np.stack([
        np.asarray(Image.open(p).convert("L"), dtype=np.float32) for p in paths
    ])


def camera_motion(video: Path) -> dict:
    """Per-frame translation via vidstabdetect. Reports the largest excursion
    and whether the camera returns toward where it started (out-and-back)."""
    # The .trf path goes INSIDE an ffmpeg filter description, where ':' is the
    # option separator and '\' is an escape — so a Windows absolute path is
    # unparseable there ("No option name near ..."). Use a bare relative
    # filename in the cwd and clean it up afterwards.
    #
    # The name carries the pid because several of these run in parallel when a
    # batch of candidate clips is being scored, and a shared fixed filename means
    # one clip's stabilisation data gets read as another's — which shows up as
    # inexplicable drift numbers rather than as an error.
    trf = Path(f"_vidstab-{os.getpid()}.trf")
    try:
        proc = subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(video),
             "-vf", f"vidstabdetect=shakiness=10:accuracy=15:result={trf.name}",
             "-f", "null", "-"],
            capture_output=True, text=True,
        )
        if proc.returncode != 0 or not trf.exists():
            return {"available": False, "why": (proc.stderr or "")[:120]}
        xs, ys = [], []
        for line in trf.read_text(errors="ignore").splitlines():
            if line.startswith("#") or not line.strip():
                continue
            # Frame lines look like: Frame 1 (List 30 [x y a ...])
            parts = line.replace("[", " ").replace("]", " ").split()
            nums = [p for p in parts if p.replace("-", "").replace(".", "").isdigit()]
            if len(nums) >= 4:
                try:
                    xs.append(float(nums[2])); ys.append(float(nums[3]))
                except ValueError:
                    pass
    finally:
        trf.unlink(missing_ok=True)

    if not xs:
        return {"available": False}
    cx = np.cumsum(xs); cy = np.cumsum(ys)
    drift = np.hypot(cx, cy)
    return {
        "available": True,
        "maxDriftPx": round(float(drift.max()), 1),
        "endDriftPx": round(float(drift[-1]), 1),
        # If the camera wanders far but ends near its start, it went out and back
        # — the single worst case for a scrub.
        "outAndBack": bool(drift.max() > 4 and drift[-1] < drift.max() * 0.5),
    }


def analyse(video: Path) -> dict:
    with tempfile.TemporaryDirectory() as td:
        paths = extract(video, Path(td))
        if len(paths) < 8:
            return {"file": video.name, "error": "could not extract frames"}
        g = load(paths)

    first = g[0]
    progress = np.array([np.abs(f - first).mean() for f in g])
    step = np.diff(progress)
    rise = float(progress.max() - progress.min()) or 1.0
    reversal = float(-step[step < 0].sum()) / rise

    consecutive = np.array([np.abs(g[i] - g[i - 1]).mean() for i in range(1, len(g))])
    med = float(np.median(consecutive)) or 1.0
    cuts = int((consecutive > max(med * 6, 12)).sum())

    # Does the transformation actually finish, or stall early? Fraction of total
    # progress reached by the halfway point: ~0.5 is an even ramp, much higher
    # means it front-loads and then sits nearly static.
    half = float(progress[len(progress) // 2] / (progress.max() or 1))

    # Dead endpoint frames. This is checked because it has bitten twice and is
    # invisible in every other number here: a clip that fades from black scores as
    # a FLAWLESS monotonic rise, and a fade to black was the entire "transformation"
    # a frame-difference scan found in three NASA launch clips that actually showed
    # nothing but static smoke. What matters is not whether a fade exists but
    # whether the ENDPOINTS are dead, because t=0 is the frame the ARMED hold sits
    # on for the whole pre-roll — a black or blown first frame means the piece opens
    # on nothing.
    first_lum, last_lum = float(g[0].mean()), float(g[-1].mean())
    dead_end = (
        "first frame is near black" if first_lum < 12 else
        "last frame is near black" if last_lum < 12 else
        "first frame is blown out" if first_lum > 243 else
        "last frame is blown out" if last_lum > 243 else
        None
    )

    return {
        "file": video.name,
        "frames_sampled": len(g),
        "progressRise": round(rise, 2),
        "reversalPct": round(reversal * 100, 1),
        "cuts": cuts,
        "halfwayProgressPct": round(half * 100, 1),
        "endLuminance": [round(first_lum, 1), round(last_lum, 1)],
        "deadEnd": dead_end,
        "camera": camera_motion(video),
        "verdict": (
            "REJECT: content reverses"
            if reversal > 0.06 else
            "REJECT: hard cut" if cuts else
            f"TRIM NEEDED: {dead_end}" if dead_end else
            "usable"
        ),
    }


def best_window(video: Path, min_seconds: float = 3.0) -> dict:
    """Find the longest strictly-rising span inside a clip.

    Whole-clip scoring turned out to reject almost everything real: six stock
    "flower blooming timelapse" clips scored 49-133% reversal. Real timelapse is
    NOT monotonic by default — many are multi-shot compilations, flowers sway and
    track the light, and plenty show blooming AND closing. The earlier assumption
    that only generated video has this problem was simply wrong.

    But a clip that reverses overall often contains a clean rising span. Trimming
    to that span makes an otherwise-unusable clip usable, which matters because
    the whole piece needs is one monotonic run.
    """
    import tempfile
    dur = float(subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", str(video)],
        capture_output=True, text=True).stdout.strip())

    with tempfile.TemporaryDirectory() as td:
        # ~6 samples/second is plenty to locate a span without decoding it all.
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(video),
                        "-vf", f"fps=6,scale={WIDTH}:-1", f"{td}/w%05d.png"], check=True)
        paths = sorted(Path(td).glob("w*.png"))
        if len(paths) < 12:
            return {"available": False}
        g = load(paths)

    first = g[0]
    prog = np.array([np.abs(f - first).mean() for f in g])
    fps = len(prog) / dur

    # Longest run where progress never drops by more than a small tolerance.
    tol = 0.01 * (prog.max() - prog.min() + 1e-9)
    best = (0, 0)
    start = 0
    for i in range(1, len(prog)):
        if prog[i] < prog[i - 1] - tol:
            if i - start > best[1] - best[0]:
                best = (start, i)
            start = i
    if len(prog) - start > best[1] - best[0]:
        best = (start, len(prog))

    a, b = best
    secs = (b - a) / fps
    rise = float(prog[b - 1] - prog[a])
    full = float(prog.max() - prog.min()) or 1.0
    return {
        "available": True,
        "startSec": round(a / fps, 2),
        "durationSec": round(secs, 2),
        "risePctOfClip": round(100 * rise / full, 1),
        "usable": secs >= min_seconds and rise > 0.25 * full,
        "trim": f"-ss {a / fps:.2f} -t {secs:.2f}",
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    for arg in sys.argv[1:]:
        r = analyse(Path(arg))
        print(f"\n{r.get('file')}")
        for k, v in r.items():
            if k != "file":
                print(f"  {k:22} {v}")
