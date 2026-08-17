# Generating the `build` scene — the Great Pyramid, block by block

Provenance and prompt record for `assets/scenes/build/`.
Target: **Veo 3.1 via Google Flow**. `fal` is not the route — the `fal` skill records
that `bytedance/seedance-2.0` 404s against fal's own schema endpoint.

**Status: prompt v2, nothing generated yet.** v1 was written from general video-model
instinct and was wrong about the tool in three ways that each waste a generation.
A research pass plus a nine-judge panel found the problems; v2 is below and v1's
mistakes are recorded so they are not repeated.

---

## Why this scene beats the casing restoration

The casing concept changes a **surface**: rough grey core stone becomes smooth white
limestone. True, and nearly invisible at phone size — the silhouette never moves.

Construction changes the **silhouette**. Bare ground becomes 147 metres of stone,
which reads at 350px wide. That is the acceptance test in `STORYBOARD.md`: *a viewer
who sees only the phone-sized capture understands the hand is controlling time.*

It also makes the readout mean something. A year over a texture change is
decoration; a block counter climbing toward 2.3 million is the payload. And it
cannot fail monotonicity — you cannot un-build a pyramid halfway up.

## The three-gesture arc

The two scenes are chronologically sequential, so built together they are one story:

| Gesture | What happens | Readout |
|---|---|---|
| 1 | bare plateau → stepped core complete | blocks, 0 → 2,300,000 |
| 2 | stepped core → polished white casing | c. 2560 BCE |
| 3 | white casing → today's stripped ruin | 2560 BCE → 2026 CE |

Gesture 3 is the casing scene reversed, which it already supports.

## The geometry that makes the readout honest

Volume above height fraction `h` scales as `(1 − h/H)³`, so the stone below half
height is `1 − (1/2)³` = **87.5% of the total**. By the time the Great Pyramid
reached half its height, seven-eighths of its stone was placed.

A generated clip will grow linearly in **height**, which is not linear in blocks. So
`readout.js` gained a `curve`, and the manifest uses it:

```json
"readout": { "kind": "count", "from": 0, "to": 2300000, "round": 1000,
             "curve": { "kind": "volume", "dim": 3 } }
```

Verified: that reads **2,013,000 blocks at t=0.5**, against 1,150,000 for a linear
map, matching the cubic to within the rounding step.

Warping the readout rather than resampling the frames is deliberate. Resampling to
be linear in time would back-load every pixel of change into the last half of the
gesture — the uneven-ramp failure that makes a scrub feel wrong. Frames stay even;
the number carries the truth, racing early and crawling near the apex.

Caption this gives for free: **"Halfway up. Seven-eighths of the stone."**

## Figures — verify before they go on screen

The research agent that was to confirm these died on the session limit, so they are
still unverified. The author's standard is the awkward truth over the tidy number,
so the contested ones must stay contested.

| Quantity | Working value | Confidence |
|---|---|---|
| Blocks | ~2,300,000 | commonly cited, real uncertainty — **unverified** |
| Duration | ~20 years (Herodotus) | modern estimates vary — **unverified** |
| Completion | c. 2560 BCE | chronologies differ — **unverified** |
| Original height | 146.6 m (280 cubits) | solid |
| Base | 230.3 m (440 cubits) | solid |
| Courses | ~210 originally, 203 remain | solid |
| Volume below half height | 87.5% | **certain — pure geometry** |

---

## What v1 got wrong

Recorded because each one is a wasted generation, and because the same instincts
will recur next time.

**1. Flow has no negative prompt field.** `negativePrompt` is documented on the
Gemini API and `negative_prompt` on Vertex AI, but Flow's own help pages document
generation length, aspect ratio, outputs, frames, ingredients and voices — and never
a negative prompt. v1's entire 40-term exclusion list was unusable in the tool being
used. Exclusions have to be folded into the positive prompt.

**2. Negations are counterproductive, per Google's own documentation.** The
`negative_prompt` docs say, in Google's words: *"Don't use instructive language or
words like `no` or `don't`."* Supply bare nouns instead. v1's camera line —
*"The camera does not move at any point: no pan, no tilt, no zoom, no push in, no
drift"* — is five negations in the highest-priority position of the prompt. v2 states
what IS: one fixed position, an identical frame. Absence is expressed with positive
words: *deserted*, *empty*, *bare*, *unobstructed*.

**3. "Time-lapse" invokes a genre whose conventions are all non-monotonic.** Sun
arcing, shadows sweeping, clouds streaking through frame, day→night cycling, montage
cuts between stages. Every one breaks a constraint here. This corroborates the
measurement from the other direction: 6 of 7 stock flower time-lapses failed
monotonicity, which was never bad luck with stock — it is the genre. **Don't use the
word.** Describe the observable.

**4. The prompt rewriter cannot be disabled on Veo 3 or 3.1**, and its documented job
includes adding *camera motions*. There is a component in the pipeline whose purpose
includes doing the one thing that would ruin this, it is on, and it cannot be turned
off. The only mitigation available: **leave it nothing to add.** A long, fully
specified prompt that already occupies every slot — framing, motion, lighting, style,
ambience — is not verbosity here, it is the defence. A terse prompt is an invitation.

**5. Judge catches on the richer drafts.** Do not include a casing or facing change
in the same clip: a surface *replacement* contradicts "nothing is removed" and is the
exact morph pathology to avoid. Do not ask a shadow to both grow with the structure
and stay identical every frame — that contradiction invites shadow flicker, which is
invisible at 24fps and glaring when a hand holds frame 31 then moves to 32. And
timestamp every second of the actual generated duration: an 8s clip prompted only to
0:04 leaves 96 unconstrained frames, which land in the whole second half of the
scrub — exactly where a fully open hand rests.

---

## Prompt v2

Google's current recommended order for Veo 3.1 is
`[Cinematography] + [Subject] + [Action] + [Context] + [Style & Ambiance]` — camera
first, which conveniently puts the most important instruction in the strongest slot.
Timestamps cover a full 8 seconds.

```
Static locked-off shot from a tripod-mounted camera held in one single fixed
position. Wide shot, 35mm lens, deep focus, level horizon. The framing is identical
in every second of the shot: the horizon stays on the same line and the edges of the
frame hold the same ground from the first moment to the last.

Subject: a colossal pyramid of coarsely dressed limestone blocks standing on a flat
desert bedrock plateau.

Action: the pyramid accumulates upward out of bare ground as complete horizontal
courses of massive stone blocks. The full square footprint is set out on the ground
first. Then one finished course of blocks appears on top of the last, each new course
slightly shorter in each direction than the one beneath it, so the mass steps inward
as it climbs. Every block that appears stays exactly where it is for the rest of the
shot, keeping the same rough face it had when it arrived. The stack grows only upward
and only inward. The ground on all four sides stays bare, flat and unobstructed. The
plateau is deserted and empty apart from the growing mass of stone.

[00:00-00:01] bare flat bedrock, then the square footprint of the base course set out
on the ground
[00:01-00:02] the lowest courses stack into a broad shallow platform of stone
[00:02-00:03] the mass reaches about one quarter of its final height, clearly stepped
[00:03-00:04] about one third of its height, the four sloping faces now readable
[00:04-00:05] about one half of its height, framing unchanged
[00:05-00:06] about three quarters of its height, framing unchanged
[00:06-00:07] the mass narrows toward the top as the courses grow shorter
[00:07-00:08] the final courses close the structure to a point at the apex; the
pyramid stands complete, every face the same coarsely dressed stone it was placed as,
and the framing is identical to the first frame

Context: an empty flat limestone desert plateau, pale sand and rock, a flat distant
horizon, a clear cloudless pale blue sky.

Style and ambiance: photorealistic documentary photography, hard high midday sunlight
from one single fixed direction, hard-edged shadows falling in that one unchanging
direction in every second of the shot, the sun holding the same position throughout,
warm ochre and pale grey limestone, deep shadow in the joints between blocks, dry
dusty surfaces, natural colour, deep depth of field, one continuous unbroken take.
Static camera.
```

Note `Static camera.` repeated as the final two words: a practitioner convention of
asserting it at both ends of the prompt, cheap insurance against dilution.

### Settings

- **Mode: Frames to Video.** In Flow, click the model name → **Video Frames** →
  **+ Add start frame** / **+ Add end frame**. Two stills constrain both ends and the
  camera far harder than any wording can. Research called this *"the single most
  important feature for this project."*
- **Duration 8s**, aspect **16:9**.
- **Model caveat, and it is a real trade-off:** first+last frame anchoring appears to
  be **Veo 3.1 Lite** only (4/6/8s). Fast supports first-frame only; Quality is 8s
  only. So the best camera lock may come from the lowest-quality tier. Try Lite with
  both frames first — camera lock matters more here than raw fidelity, because
  softness survives the scrub and drift does not.
- **Expect 720p.** 1080p in Flow is a separate upscale step, free only for
  Plus/Pro/Ultra — *unavailable to free users*. 720p is fine: a 60-frame scene ships
  at 1280x720 anyway, same as the flower.

### The two stills, if using Frames to Video

They must match exactly or the anchoring fights itself: **identical camera position,
focal length, horizon line, sun direction, framing and colour.** Generate them as a
pair in one Imagen/Flow session so they share a look.

- **Start frame:** `Static wide shot, 35mm, level horizon. An empty flat limestone
  bedrock plateau in the desert under hard high midday sun, pale cloudless sky, flat
  distant horizon, bare pale sand and rock, deserted and empty. Photorealistic
  documentary photograph, deep focus, natural colour.`
- **End frame:** the same sentence with the plateau replaced by *"a colossal
  completed pyramid of coarsely dressed warm ochre limestone blocks in stepped
  horizontal courses, four sloping faces, sharp apex, filling the centre of the
  frame, hard shadow falling to one side"* — and every other clause word-for-word
  identical.

### Negative prompt — only if you use the Gemini API instead of Flow

Bare nouns, per Google's documented guidance:

```
camera movement, pan, tilt, zoom, dolly, orbit, parallax, handheld, camera shake,
cut, transition, dissolve, fade, people, workers, figures, crowds, animals, camels,
vehicles, machinery, cranes, scaffolding, ramp, moving clouds, moving shadows, sun
moving across the sky, sunset, sunrise, dust storm, blowing sand, birds, text,
captions, watermark, logo, collapse, crumbling, ruins, erosion, modern buildings,
roads, tourists
```

### Fallback — a materially different strategy, not a reword

If v2 returns a drifting camera or a morphing mass, stop fighting the generator and
**generate the two stills only**, then build the growth in the shader: interpolate
between "bare plateau" and "complete pyramid" with a vertical wipe driven by `t`, so
the pyramid is revealed course by course from the ground up. It is a weaker image
than a real generation and it is *guaranteed* monotonic, perfectly locked, and free.
The plan already carries this as the crossfade fallback; the vertical-wipe variant
suits construction better than a crossfade does.

## Ten-second triage on a returned clip

Cheapest disqualifying check first:

1. First frame and last frame — identical framing? If the horizon moved, reject
   immediately. No other check needed.
2. Starts or ends on black? Reject or trim; a fade leaves a dead frame at `t=0`,
   which is where the ARMED hold sits for the whole pre-roll.
3. Any hard cut? Reject.
4. Any human figure, however small? Reject.
5. Then measure rather than trusting your eye:
   ```
   python tools/analyse_clip.py <clip>
   ```
   Wanted: `reversalPct` under ~4, `cuts` 0, `halfwayProgressPct` near 50, `deadEnd`
   null. If it reverses only at one end, try `best_window()` before rejecting — but
   note that on real footage `best_window` has repeatedly proposed windows that
   measure well and are visually static, so always look at the frames it picks.

## Build

```
SCENE=build TRIM="-ss X -t Y" META='{...}' bash tools/build-frames.sh <clip> none
```

Then `?scene=build&hand=0&check=1` — the selftest is manifest-driven and needs no
camera. META should carry the `count` readout with the volume curve shown above, the
caption, and a focal rect enclosing the apex and upper mass.
