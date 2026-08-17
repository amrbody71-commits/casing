# Scenes

`?scene=<name>` loads `assets/scenes/<name>/` instead of `assets/frames/`.
Each scene folder needs exactly what `assets/frames/` has: the WebP
sequence plus a `manifest.json`.

Everything subject-specific already lives in the manifest - the readout's
semantics, the caption, the focal region, the plate aspect - so a new
scene is a folder of frames and no code at all.

Build one with:

```bash
FRAMES=80 OUTW=1280 OUTH=720 bash tools/build-frames.sh <clip.mp4> none
# then move assets/frames/ into assets/scenes/<name>/ and edit its
# manifest readout/caption for that subject
```

`casing` (the pyramid) is the default and lives in `assets/frames/`.

## Built scenes

| Scene | URL | Readout | Source |
|---|---|---|---|
| `casing` (default) | `/?rec=1` | year, 2,026 CE → 2,560 BCE | Veo/Flow generation, −0.0% reversal |
| `flower` | `/?rec=1&scene=flower` | percent, 0 → 100 | Pexels 855763, trimmed to 1.10–4.99s |

## Choosing a clip: what the numbers actually mean

Run `tools/analyse_clip.py` on every candidate before building. Two lessons from
doing this on real footage:

**Real timelapse is NOT monotonic by default.** Six stock "flower blooming
timelapse" clips scored 49–133% reversal — they are multi-shot compilations,
flowers sway and track the light, and many show blooming *and* closing. A single
generated clip with a locked-off prompt beat all of them. Do not assume real
footage is safe just because no model touched it.

**A rejected clip often contains a usable window.** `best_window()` finds the
longest rising span. The flower clip scored 100% reversal whole but yielded a
3.89s window at 2.7%.

**Watch for fades.** A fade from black scores as a perfect monotonic rise, and a
fade to black looks identical to a launch under frame-difference. Both fooled
this tooling once. Exclude fades before measuring: the flower needed two trims,
and a luminance scan showed the NASA Causeway clips are post-launch smoke rather
than the liftoff their titles suggest.
