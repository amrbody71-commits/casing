"""Build the reduced frame set a phone can actually load.

WHY THIS EXISTS. The desktop set is 267 MiB of resident texture and the camera
path runs MediaPipe hand tracking. Both are fine on a laptop and neither is
survivable on a phone — and the public link for this piece goes in an Instagram
bio, where essentially all the traffic is mobile. The capability gate did not
catch it: modern phones report WebGL2 and enough array-texture layers and a
getUserMedia, so a phone sailed past every check and then tried to upload a
quarter of a gigabyte of texture. The link would have been broken for almost
everyone who clicked it.

WHAT MOBILE GETS INSTEAD. The same piece, scrubbed with a finger instead of a
hand: `m/` holds the same frames at 854x480, which is ~75 MiB resident, and
boot.js forces the pointer source on a coarse-pointer device. Dragging to scrub
works on touch already because the synth source listens on pointer events.

Frame COUNT is preserved rather than thinned. Resolution is cheap to give up on a
phone screen; frames are not, because dropping them coarsens the scrub itself, and
for a discrete scene like dubai each frame is a whole year.

    python tools/make_mobile_variants.py [scene ...]
"""
import json
import sys
from pathlib import Path

from PIL import Image

SCENES_DIR = Path(__file__).resolve().parent.parent / "assets" / "scenes"
# 720 wide keeps the plate legible on a phone while holding the 76-frame pyramid
# to ~85 MiB. 854 was the first choice and the ceiling check below rejected it at
# 119 MiB — which is the guard doing its job rather than a number to raise.
TARGET_W = 720
CEILING_MIB = 110


def build(scene_dir: Path) -> dict:
    parent = json.loads((scene_dir / "manifest.json").read_text(encoding="utf-8"))
    frames = parent["frames"]
    pw, ph = parent["width"], parent["height"]

    # Preserve aspect, including portrait plates like ink.
    if pw >= ph:
        w = min(TARGET_W, pw)
        h = max(2, round(w * ph / pw))
    else:
        h = min(TARGET_W, ph)
        w = max(2, round(h * pw / ph))
    # Even dimensions keep the downscale clean.
    w -= w % 2
    h -= h % 2

    resident = len(frames) * w * h * 4 / 1024 ** 2
    if resident > CEILING_MIB:
        raise SystemExit(
            f"{scene_dir.name}: {resident:.0f} MiB exceeds the {CEILING_MIB} MiB "
            f"mobile ceiling. Lower TARGET_W rather than dropping frames."
        )

    out = scene_dir / "m"
    out.mkdir(exist_ok=True)
    for f in out.glob("f*.webp"):
        f.unlink()
    for name in frames:
        Image.open(scene_dir / name).convert("RGB").resize(
            (w, h), Image.LANCZOS).save(out / name, "WEBP", quality=88, method=6)

    # Same manifest, new geometry. Everything subject-specific — readout, caption,
    # focal, discrete — is carried across unchanged, so the mobile page says
    # exactly what the desktop one says.
    m = dict(parent)
    m.update({
        "width": w, "height": h,
        "aspect": round(w / h, 6),
        "note": f"Mobile variant of ../manifest.json at {w}x{h}. " + parent.get("note", ""),
    })
    (out / "manifest.json").write_text(json.dumps(m, indent=2) + "\n", encoding="utf-8")

    disk = sum(f.stat().st_size for f in out.glob("f*.webp")) / 1024 ** 2
    return {"scene": scene_dir.name, "size": f"{w}x{h}", "frames": len(frames),
            "residentMiB": round(resident), "diskMB": round(disk, 2)}


if __name__ == "__main__":
    wanted = sys.argv[1:]
    dirs = [d for d in sorted(SCENES_DIR.iterdir())
            if d.is_dir() and (d / "manifest.json").exists()
            and (not wanted or d.name in wanted)]
    if not dirs:
        raise SystemExit(f"no matching scenes in {SCENES_DIR}")
    for d in dirs:
        r = build(d)
        print(f"  {r['scene']:14} {r['size']:>9}  {r['frames']:3} frames  "
              f"{r['residentMiB']:3} MiB resident  {r['diskMB']:5.2f} MB disk")
