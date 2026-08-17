# CASING — brief

**One line:** the pyramids were white, and you put the casing back with your hand.

## What the viewer sees

A vertical shot of the Great Pyramid's corner, weathered and stepped. A hand
enters frame. A thin Egyptian-blue line stretches between thumb and index tip
with a year floating at its midpoint. As the fingers open, polished white
limestone climbs the pyramid and the year runs backwards — 2,026 CE down to
2,560 BCE — until the whole face is smooth and the capstone gleams.

Bottom corner: a small monochrome camera feed with the tracked hand skeleton
drawn over it, so the causality is visible rather than claimed.

## Why this subject

Almost nobody knows the pyramids were once smooth. They were sheathed in
polished Tura limestone, bright enough to be reported as blinding in the sun,
and the casing was stripped over centuries for Cairo's building stone. What
everyone photographs is the rough core underneath.

That makes the reel a reveal rather than a transition. Bloom, liftoff and blast
— the shots the reference reel used — are spectacle you already understand. This
one teaches something true in three seconds, which is what gets a reel saved
rather than merely liked. It also sits beside `duat/` and `timeport/` in this
repo: continuing an existing line of work rather than covering someone else's.

## Constraints that shaped it

- **No people in the plate.** Generated humans read as uncanny; architecture and
  light do not.
- **No webfont.** One take; a font that FOUTs mid-record ruins it.
- **Monotonic footage only.** A generative model is not an interpolator. Any
  motion that goes out and comes back means pinching to the middle shows
  something the hand did not ask for, and the control stops feeling causal.
  `tools/analyse_clip.py` scores this; the shipped clip measures −0.0% reversal.
- **Palette from the subject's own materials.** Egyptian blue is the first
  synthetic pigment, invented in Egypt around 2500 BC — and it fluoresces under
  infrared, which is what earns the glow on the rule. Deliberately not the
  Signal Amber brand palette (that belongs to the explainer series) and not
  near-black-plus-one-warm-accent, which is the most common look AI design
  defaults to.

## Audiences

1. **Reel viewers** — the deliverable. They see a screen recording; the corner
   panel is the only evidence the hand is driving anything, so it carries the
   whole idea.
2. **Visitors to the URL** — secondary. They get the auto-advancing flow with
   their own camera. Desktop Chrome only, stated up front.
