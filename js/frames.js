/**
 * frames.js — fetch the manifest, decode the sequence, hand layers to the GPU.
 *
 * ── Why batched, and why close() ──────────────────────────────────────────
 * `Promise.all` over every frame peaks memory at (all compressed blobs) PLUS
 * (all decoded bitmaps) simultaneously, which on a 32-frame 1080x1920 set is a
 * spike well over the steady-state budget for no gain. Decoding 8 at a time and
 * releasing each bitmap as soon as it is uploaded keeps the peak near the
 * steady state.
 *
 * ── The decode-time conversion flags ──────────────────────────────────────
 * imageOrientation / premultiplyAlpha / colorSpaceConversion are set at decode,
 * not at upload. If the upload's expectations disagree with the bitmap's actual
 * layout, Chrome inserts a CPU conversion pass over every pixel — 2 MP per
 * frame — which is the difference between an instant upload and a visible hitch.
 *
 * Note on orientation: whether UNPACK_FLIP_Y_WEBGL applies to ImageBitmap
 * sources is documented inconsistently across MDN and the WebGL spec. Rather
 * than reason about it, this pipeline uploads rows as-decoded and flips V in
 * the fragment shader, which is unambiguous and free. The placeholder frames
 * carry a dark-top gradient specifically so a regression here is obvious on
 * sight instead of subtle.
 */

const BATCH = 8;

/**
 * @param {object} opts
 * @param {string} opts.base      directory holding manifest.json, e.g. './assets/frames'
 * @param {object} opts.renderer  from gl.js createRenderer()
 * @param {(loaded:number,total:number)=>void} [opts.onProgress]
 */
export async function loadFrames({ base, renderer, onProgress }) {
  const manifestUrl = `${base}/manifest.json`;
  // cache:'reload' on the manifest: it is the one file whose staleness silently
  // desynchronizes the frame count from the frames on disk, and Chrome's
  // heuristic caching of same-URL JSON is exactly the trap serve.py exists for.
  const res = await fetch(manifestUrl, { cache: 'reload' });
  if (!res.ok) {
    throw new Error(`frame manifest ${manifestUrl} -> HTTP ${res.status}. Run tools/make_placeholder_frames.py`);
  }
  const manifest = await res.json();

  const files = manifest.frames;
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('manifest.frames is empty');
  }
  if (files.length !== manifest.count) {
    throw new Error(`manifest count ${manifest.count} != frames listed ${files.length}`);
  }

  const bytes = manifest.width * manifest.height * 4 * files.length;
  const mib = bytes / (1024 ** 2);
  if (mib > 300) {
    throw new Error(
      `${files.length} frames at ${manifest.width}x${manifest.height} is ` +
      `${mib.toFixed(0)} MiB resident, over the 300 MiB ceiling. Decimate further.`,
    );
  }

  renderer.allocate(manifest.width, manifest.height, files.length);

  let loaded = 0;
  for (let start = 0; start < files.length; start += BATCH) {
    const slice = files.slice(start, start + BATCH);
    const bitmaps = await Promise.all(slice.map(async (name, k) => {
      const url = `${base}/${name}`;
      const r = await fetch(url);
      if (!r.ok) {
        // Loud, not a silent black layer: a missing frame mid-sequence is
        // otherwise invisible until it appears as a flash during a take.
        throw new Error(`frame ${url} -> HTTP ${r.status}`);
      }
      const blob = await r.blob();
      const bmp = await createImageBitmap(blob, {
        imageOrientation: 'none',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
      if (bmp.width !== manifest.width || bmp.height !== manifest.height) {
        bmp.close();
        throw new Error(
          `frame ${name} is ${bmp.width}x${bmp.height}, manifest says ` +
          `${manifest.width}x${manifest.height}`,
        );
      }
      return { index: start + k, bmp };
    }));

    for (const { index, bmp } of bitmaps) {
      renderer.uploadLayer(index, bmp);   // closes the bitmap
      loaded++;
      onProgress?.(loaded, files.length);
    }
  }

  return manifest;
}

/** Continuous layer position for a normalized t. Kept here so the mapping has
 *  exactly one definition shared by the renderer, the overlay readout, and the
 *  selftest. */
export const layerFor = (t, count) => Math.min(count - 1, Math.max(0, t * (count - 1)));
