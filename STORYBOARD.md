# CASING — storyboard and take checklist

Target ~12s, 9:16. Text beats are burned in **post**, not drawn on canvas — the
live page stays clean so the same build serves the URL, and a caption baked into
the render cannot be revised without re-recording.

---

## Beats

| t | On screen | Text (post) | Note |
|---|---|---|---|
| 0.0–1.2s | ARMED hold frame: weathered pyramid corner, readout `2,026 CE` at lower third, panel live in the corner | **"The pyramids were white."** | Already usable footage — this is why ARMED is composed rather than blank. Let it sit still; the stillness is what makes the first movement land. |
| 1.2–2.5s | Hand enters, rule snaps to thumb+index, year picks up from the hold value | *(none)* | Do not scrub yet. Give the viewer one beat to register that the line is attached to the hand. |
| 2.5–7.0s | Open the pinch slowly. Casing climbs, year counts back, numeral warms from `--core` to `--tura` | **"Every year, in one gesture."** around 4s | The main event. Slow and continuous — the shader's aberration keys off speed, so a smooth open reads calm and a jerk reads violent. |
| 7.0–8.5s | Hold fully open at `2,560 BCE`. Rule loses its glow as the latch engages | *(none)* | The latch doing its job is the payoff: the image goes dead still, which reads as arrival. |
| 8.5–10.5s | Close the pinch briskly — the casing strips away and the year runs forward | **"Forward and backward."** | Proves it is a control, not a video. Reversal is the reference reel's own payoff beat and it earns its place. |
| 10.5–12s | Settle back open, hold on the restored pyramid | **"Giza, 2560 BCE."** | End on the restoration, not the ruin. |

## Music

Something slow with a single clear swell around 4–5s to sit under the casing
climb. Nothing percussive — the gesture is smooth and a beat grid fights it.

## Caption

> The pyramids were white. Polished Tura limestone, bright enough to blind you,
> stripped over centuries for Cairo's building stone.
>
> Open your hand to put it back.
>
> Built in a browser — webcam hand tracking, no post on the pyramid.

---

## Take checklist

Work down this list. Every item is here because it has broken something.

### Before recording

- [ ] **Grant camera permission on the exact origin first.** The permission
      bubble appearing mid-take ruins it. Load the page once, click Allow, close.
- [ ] **Launch a clean Chrome profile** so no extension, popup, or profile prompt
      can enter frame:
      ```
      chrome.exe --user-data-dir=C:\tmp\rec --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required --start-fullscreen
      ```
      `--disable-backgrounding-occluded-windows` is not optional on Windows:
      Chromium treats an occluded window's foreground tabs as background, which
      **stops rendering entirely**. If OBS or anything else covers Chrome mid-take,
      the render dies.
- [ ] **Serve from localhost, never the deployed URL.** A CDN hiccup mid-take is
      a free single point of failure on a deliverable that is a video, not a URL.
      ```
      python casing/tools/serve.py
      ```
- [ ] **Set the capture region before anything else.** At 125%/150% Windows
      display scaling `devicePixelRatio` is 1.25/1.5, so a 1080×1920 canvas will
      not fit on a 1080p screen. Decide the crop, then size the window to it.
- [ ] **OBS Window Capture, cropped** — not full-screen. Windows 11 shows a
      camera-in-use indicator in the tray, and full-screen capture includes it.
- [ ] **Light your hand well.** A 30fps webcam in dim light picks a long exposure,
      and motion-blurred fingertips are the single biggest cause of landmark
      dropout. This matters more than any setting in the code.
- [ ] **Plain background behind your hand.** Not essential, but it lifts tracking
      confidence and the panel looks better.

### The take

- [ ] Open with `?rec=1`:
      `http://127.0.0.1:8777/?rec=1`
      Add `&panel=right` if the corner panel composes better on the right.
- [ ] Let the pre-roll run: it loads frames, warms the GPU, then asks you to
      **open and close your pinch a few times** so it can read your range. This
      is not optional — an uncalibrated run maps your whole hand onto a fraction
      of the sequence and feels broken.
- [ ] It holds at **ARMED**. Start OBS recording *now*, while it is holding.
- [ ] Press **Space**. Count 3·2·1 in the readout, get your hand into frame.
- [ ] Perform the beats above.

### Keys during the take

| Key | Effect |
|---|---|
| `Space` | Start (from ARMED) |
| `L` | Latch — freeze the timeline exactly where it is. The rule drops its glow so you can tell latched from lost. |
| `←` `→` | Nudge one frame while latched |
| `R` | Re-run calibration |

### Verify before the real take

- [ ] **Do one full dry run with OBS actually recording.** Every performance
      number so far was measured without a recorder competing for CPU and GPU.
      This is the only check that reflects the real conditions.
- [ ] Play the dry run back **at phone size** (~350px wide). The corner panel is
      the only thing telling a viewer the hand is in control — if the skeleton is
      not readable at that scale, enlarge the panel before shooting for real.
- [ ] Confirm no hitch at the reveal, no camera indicator in frame, no cursor.

### If tracking misbehaves mid-take

Cut and check, in this order: light on the hand, hand fully inside frame, then
re-run calibration with `R`. Detect latency runs ~50ms (≈20Hz control), which is
comfortable for a deliberate gesture — if it feels laggy, the cause is almost
always dropout from blur or framing, not the code.
