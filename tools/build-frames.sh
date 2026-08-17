#!/usr/bin/env bash
# Turn a source clip into a shipped frame sequence + manifest.
#
#   SCENE=<name> [TRIM="-ss 1.1 -t 3.9"] [META='<json>'] \
#     tools/build-frames.sh <video> [crop-centre-x-fraction | none]
#
# With SCENE set the output lands in assets/scenes/$SCENE/ and the page loads it
# with ?scene=$SCENE. With SCENE unset it writes the legacy assets/frames/ that
# the page falls back to. Everything subject-specific — the readout semantics, the
# caption, the focal rect — comes in through META and is merged over the defaults,
# because the overlay reads those from the manifest and nowhere else. That is what
# makes a new scene a folder of frames rather than a code change.
#
# Two hard constraints, both established by measurement rather than preference:
#
#   1. RESIDENT TEXTURE MEMORY. frames.js asserts a 300 MiB ceiling and the GL
#      context genuinely dies past it (120 frames at 1080x1920 is 949 MiB and lost
#      the context outright). The defaults below are 60 frames at 1440x810 =
#      280 MiB, which leaves real margin. The earlier 80-at-1280x720 default was
#      295 MiB — it passed, but sat 5 MiB under a hard assert, and it shipped a
#      softer image than the 4K sources deserve. Trading 20 frames for a 1.27x
#      linear resolution gain is the better side of that trade: neighbour blending
#      already covers temporal smoothness, and nothing recovers lost detail.
#
#   2. TIGHT FRAME SPACING. The renderer blends neighbouring frames, so wide gaps
#      read as double exposure rather than motion. Decimating a 45s clip to 60
#      frames leaves 0.75s between them, which ghosts. Pass TRIM to cut the clip
#      down to the span where the transformation actually happens FIRST — that is
#      what keeps spacing usable, and analyse_clip.py's best_window() exists to
#      find that span for you.
#
# Sources arrive in every aspect. Pass "none" to keep the frame whole whenever the
# source aspect already suits delivery: a crop-then-upscale discards most of the
# frame AND softens what is left. The original 9:16 build cropped a 1280x720 clip
# to 405x720 and blew it back up 1.78x.
set -euo pipefail

VIDEO="${1:?usage: [SCENE=name] [TRIM=...] [META=json] build-frames.sh <video> [crop-x | none]}"
CX="${2:-none}"
FRAMES=${FRAMES:-60}
OUTW=${OUTW:-1440}
OUTH=${OUTH:-810}
SCENE=${SCENE:-}
TRIM=${TRIM:-}
META=${META:-}

HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -n "$SCENE" ]; then
  OUT="$HERE/../assets/scenes/$SCENE"
else
  OUT="$HERE/../assets/frames"
fi
# Per-scene work dir: several of these run in parallel and a shared scratch
# directory means one build's PNGs get decimated into another's frames.
WORK="$HERE/../work/build-${SCENE:-frames}-$$"
mkdir -p "$OUT" "$WORK"
trap 'rm -rf "$WORK"' EXIT

DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$VIDEO")
SRCW=$(ffprobe -v error -select_streams v:0 -show_entries stream=width -of csv=p=0 "$VIDEO")
SRCH=$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$VIDEO")

if [ "$CX" = "none" ]; then
  CROPW="$SRCW"
  CROPX=0
else
  CROPW=$(python -c "print(int(min($SRCW, $SRCH*$OUTW/$OUTH)))")
  CROPX=$(python -c "print(int(max(0, min($SRCW-$CROPW, $SRCW*$CX - $CROPW/2))))")
fi

echo "scene    ${SCENE:-<legacy assets/frames>}"
echo "source   ${SRCW}x${SRCH}  ${DUR}s"
echo "trim     ${TRIM:-<whole clip>}"
echo "crop     ${CROPW}x${SRCH} at x=${CROPX}  (centre ${CX})"
# Only sharpen when actually scaling up; on a downscale it just adds halos.
if [ "$CROPW" -lt "$OUTW" ]; then SHARPEN=",unsharp=5:5:0.7:5:5:0.0"; else SHARPEN=""; fi
echo "output   ${FRAMES} frames at ${OUTW}x${OUTH}"

rm -f "$OUT"/f*.webp

# TRIM goes BEFORE -i so -ss seeks by keyframe rather than decoding and
# discarding, which on a 60s 4K source is the difference between seconds and
# minutes. The cost is that -ss lands on the nearest keyframe, so a trim can be
# off by a fraction of a second — irrelevant here, since the window came from a
# 6fps analysis pass in the first place.
# shellcheck disable=SC2086
ffmpeg -y -v error $TRIM -i "$VIDEO" \
  -vf "crop=${CROPW}:${SRCH}:${CROPX}:0,scale=${OUTW}:${OUTH}:flags=lanczos${SHARPEN}" \
  -fps_mode passthrough "$WORK/frame-%05d.png"

TOTAL=$(find "$WORK" -name 'frame-*.png' | wc -l | tr -d ' ')
echo "decoded  ${TOTAL} source frames"

python - "$WORK" "$OUT" "$FRAMES" "$OUTW" "$OUTH" "${SCENE:-frames}" "$META" <<'PY'
import json, sys
from pathlib import Path
from PIL import Image

work, out = Path(sys.argv[1]), Path(sys.argv[2])
n, w, h = int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
scene, meta_raw = sys.argv[6], sys.argv[7]

src = sorted(work.glob("frame-*.png"))
if not src:
    raise SystemExit("no decoded frames")
if len(src) < n:
    raise SystemExit(
        f"ERROR: only {len(src)} source frames for {n} shipped frames. "
        "Widen the TRIM window or lower FRAMES — duplicating frames would make "
        "the scrub stall in place."
    )

# Evenly spaced picks, endpoints inclusive, so frame 0 and frame n-1 are the
# trimmed clip's true first and last states.
idx = [round(i * (len(src) - 1) / (n - 1)) for i in range(n)]
for i, s in enumerate(idx):
    Image.open(src[s]).convert("RGB").save(
        out / f"f{i:04d}.webp", "WEBP", quality=93, method=6)

manifest = {
    "subject": scene,
    "note": "Built by tools/build-frames.sh.",
    "width": w, "height": h, "count": n,
    "aspect": round(w / h, 6),
    "frames": [f"f{i:04d}.webp" for i in range(n)],
    "readout": {"kind": "percent", "from": 0, "to": 100, "suffix": "%"},
    "caption": "",
    "focal": {"x": 0.2, "y": 0.12, "w": 0.6, "h": 0.6},
}
if meta_raw.strip():
    try:
        manifest.update(json.loads(meta_raw))
    except json.JSONDecodeError as e:
        raise SystemExit(f"ERROR: META is not valid JSON ({e})")
(out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

disk = sum(f.stat().st_size for f in out.glob("f*.webp"))
resident = n * w * h * 4 / 1024**2
print(f"wrote    {n} frames, {disk/1024/1024:.2f} MB on disk, {resident:.0f} MiB resident")
if resident >= 300:
    raise SystemExit(f"ERROR: {resident:.0f} MiB breaches the 300 MiB ceiling")
PY

echo "done -> ${OUT}"
[ -n "$SCENE" ] && echo "open     http://127.0.0.1:8777/?scene=${SCENE}&hand=0&check=1"
exit 0
