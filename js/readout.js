/**
 * readout.js — turn t into the label the overlay draws, per the manifest.
 *
 * This exists so the overlay contains ZERO knowledge of the subject. The plan
 * originally hard-coded pyramid semantics into the overlay (a BCE year range,
 * an apex-clearance test), which quietly falsified the claim that swapping the
 * frame sequence is a data change: a Tier-0 clip would have rendered a BCE year
 * over a timelapse of clouds. Three separate reviewers caught the same
 * contradiction, and this module is the fix.
 *
 * The manifest's `readout` block drives everything:
 *   { kind, from, to, suffix, curve?, round? }
 *
 *   index    plain frame number. What the placeholder uses.
 *   percent  0-100. Suits a subject with no natural units, e.g. a bloom.
 *   count    a large tally with thousands separators, optionally snapped to a
 *            `round` step. The pyramid build counts blocks, 0 to 2,300,000.
 *   year     counts from `from` to `to`; negative values are BCE, and the era
 *            suffix appears only once the value crosses zero. CASING uses
 *            from 2026 to -2560; a satellite scene uses 1984 to 2024.
 *   clock    minutes of day, rendered HH:MM. What a day-to-night clip uses.
 *
 * `curve` warps t before the range is applied, for subjects where the frames are
 * linear in one quantity and the honest readout is linear in another. See warp().
 */

const pad = (n) => String(n).padStart(2, '0');

/**
 * Warp t before it is mapped onto the value range.
 *
 * Exists because for some subjects the frame sequence is linear in one quantity
 * while the honest readout is linear in another. The pyramid build is the case
 * that forced it: a generated clip grows linearly in HEIGHT, but the volume above
 * a height fraction goes as (1 - h)^3, so the stone placed by half height is
 * 1 - (1/2)^3 = 87.5% of the total. Reading blocks off a linear ramp would put
 * 1.15 million blocks at the halfway point when the true figure is just over two
 * million.
 *
 * Warping the READOUT rather than resampling the FRAMES is the deliberate choice.
 * Resampling to be linear in time would make the counter even but back-load every
 * pixel of change into the last half of the gesture — which is exactly the
 * uneven-ramp failure analyse_clip.py's halfwayProgressPct exists to catch, and an
 * uneven pixel ramp is what makes a scrub feel wrong. So the frames stay even and
 * the number carries the truth: it races early and crawls near the apex, which is
 * what actually happened on the plateau.
 *
 *   { kind: 'volume', dim: 3 }   value tracks accumulated volume of a solid that
 *                                grows linearly in one dimension
 *   { kind: 'power', exponent: n }  generic t^n
 */
function warp(curve, t) {
  if (!curve) return t;
  switch (curve.kind) {
    case 'volume': {
      const d = Number(curve.dim ?? 3);
      return 1 - Math.pow(1 - t, d);
    }
    case 'power':
      return Math.pow(t, Number(curve.exponent ?? 1));
    default:
      return t;
  }
}

/** @returns {{value:string, suffix:string}} */
export function formatReadout(readout, t) {
  if (!readout) return { value: '', suffix: '' };

  const from = Number(readout.from ?? 0);
  const to = Number(readout.to ?? 1);
  const v = from + (to - from) * warp(readout.curve, t);

  switch (readout.kind) {
    case 'year': {
      // Astronomical year numbering has no year zero, but nobody reading a reel
      // cares; what matters is that the era flips exactly when the sign does.
      const bce = v < 0;
      const abs = Math.abs(Math.round(v));
      return {
        // No thousands separator. Years are conventionally written unseparated —
        // "2580 BCE", not "2,580 BCE" — and the comma actively hurt legibility
        // here: on camera a separated four-digit year read as a large quantity
        // rather than as a date, which is the entire thing the readout is for.
        // `separators: true` restores it for a range where it helps.
        value: readout.separators ? abs.toLocaleString('en-US') : String(abs),
        suffix: bce ? (readout.suffix || 'BCE') : (readout.suffixPositive || 'CE'),
      };
    }

    case 'clock': {
      const total = ((Math.round(v) % 1440) + 1440) % 1440;
      return { value: `${pad(Math.floor(total / 60))}:${pad(total % 60)}`, suffix: readout.suffix || '' };
    }

    case 'percent':
      return { value: String(Math.round(v)), suffix: readout.suffix || '%' };

    case 'count': {
      // Thousands separators, because the whole point of a count readout is a
      // number too large to grasp and "2300000" is harder to read at a glance
      // than "2,300,000". Optional `round` snaps to a step so the last digits stop
      // flickering meaninglessly — a block count known to two significant figures
      // should not animate its units place.
      const step = Number(readout.round ?? 0);
      const n = step > 0 ? Math.round(v / step) * step : Math.round(v);
      return { value: n.toLocaleString('en-US'), suffix: readout.suffix || '' };
    }

    case 'index':
    default:
      return { value: String(Math.round(v)), suffix: readout.suffix || '' };
  }
}

/** Colour ramp for the numeral: weathered core stone at t=0, Tura limestone at
 *  t=1. The type carries the restoration rather than merely reporting it. */
export function readoutColour(t) {
  const core = [0x6b, 0x5b, 0x4a];
  const tura = [0xf4, 0xf0, 0xe6];
  const c = core.map((a, i) => Math.round(a + (tura[i] - a) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
