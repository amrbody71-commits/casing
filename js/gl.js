/**
 * gl.js — one WebGL2 context, one program, one fullscreen triangle.
 *
 * ── Why a TEXTURE_2D_ARRAY and not one texture per frame ──────────────────
 * The obvious sketch is an array of samplers indexed by frame:
 *   mix(texture(F[int(floor(f))], uv), texture(F[int(ceil(f))], uv), fract(f))
 * That does not compile. GLSL ES 3.00 requires sampler arrays be indexed by a
 * *constant* integral expression, and `f` derives from a uniform. Even with
 * constant indices it would be dead on arrival: 32+ samplers blows past the
 * 16-texture-unit floor WebGL2 guarantees per fragment stage.
 *
 * A 2D array texture solves both. Dynamic *layer* coordinates are completely
 * legal — the layer is part of the texture coordinate, not a sampler selector —
 * and the whole sequence is one binding. Per-frame GPU cost is therefore zero
 * uploads and zero rebinds; the frames are uploaded once at load and the draw
 * only moves a float.
 *
 * ── Why blend neighbouring layers at all ──────────────────────────────────
 * It buys sub-frame resolution on t, so a slow hand produces continuous motion
 * rather than visible frame-stepping across a 32-frame sequence. The premise it
 * rests on is that adjacent frames are near-identical — true by construction
 * for a 24fps generated morph, and an explicit *selection criterion* for real
 * footage (see the ghost test and tools/build-frames.sh). Blend two frames that
 * are genuinely different and you get double exposure, not motion.
 */

const VERT = `#version 300 es
// Fullscreen triangle from gl_VertexID — no attribute buffers, no VAO state to
// get wrong. Covers clip space with 3 vertices instead of 6.
out vec2 v_uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2DArray;

in vec2 v_uv;
out vec4 o_color;

uniform sampler2DArray u_frames;
uniform sampler2D u_noise;
uniform float u_layer;     // continuous layer position, 0 .. count-1
uniform float u_count;
uniform float u_speed;     // |dxHat| from the filter, units/s
uniform vec2  u_res;       // drawing buffer size, px
uniform float u_grain;     // grain amplitude, 0 disables
uniform float u_vignette;
// 1 = snap to the nearest frame instead of blending neighbours.
//
// Blending is right for a continuous transformation, where adjacent frames are
// near-identical and the mix reads as sub-frame motion. It is WRONG for a sparse
// sequence of discrete change — a satellite series a year apart, where buildings
// and islands APPEAR rather than move. There the mix renders two different cities
// at half opacity, which reads as a double exposure, not as time passing.
// Snapping instead makes the sparseness deliberate: the scene steps cleanly from
// one year to the next, and the frame latch in filter.js already provides the
// hysteresis that stops it flickering at a boundary.
uniform float u_discrete;
// Scale applied about the frame centre so the plate fits a full-bleed canvas
// without distorting. Computed on the CPU from the plate and canvas aspects:
// a cover fit crops the long axis, a contain fit letterboxes it.
uniform vec2  u_fit;

// Sample the sequence with a per-channel UV offset. Splitting the channels is
// what makes fast movement FEEL fast: the image smears along the direction of
// travel instead of just changing faster. At rest the offsets collapse to zero
// and this is a plain fetch, which is why the still frame is byte-identical to
// the ungraded blend.
vec3 sampleGraded(vec2 uv, float lo, float hi, float k, vec2 d) {
  vec3 c;
  c.r = mix(texture(u_frames, vec3(uv + d * 1.000, lo)).r,
            texture(u_frames, vec3(uv + d * 1.000, hi)).r, k);
  c.g = mix(texture(u_frames, vec3(uv + d * 0.985, lo)).g,
            texture(u_frames, vec3(uv + d * 0.985, hi)).g, k);
  c.b = mix(texture(u_frames, vec3(uv + d * 0.970, lo)).b,
            texture(u_frames, vec3(uv + d * 0.970, hi)).b, k);
  return c;
}

void main() {
  // Flip V: the frames are uploaded top-row-first, GL samples bottom-up.
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);

  // Aspect fit about the centre. Stretching uv straight onto a full-bleed canvas
  // would distort the plate on any monitor whose aspect differs from the
  // footage, which is most of them.
  uv = (uv - 0.5) * u_fit + 0.5;

  float lo = floor(u_layer);
  float hi = min(lo + 1.0, u_count - 1.0);
  float k  = u_layer - lo;
  // Snap the blend to whichever neighbour is nearer. Done here rather than by
  // rounding u_layer on the main thread so the grain's per-layer offset below
  // still keys off floor(u_layer) exactly as it does in the blended path.
  if (u_discrete > 0.5) k = step(0.5, k);

  // Outside the fitted plate under a contain fit: paint the void rather than
  // clamping the edge pixel into a smear.
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    o_color = vec4(0.039, 0.035, 0.024, 1.0);   // --void
    return;
  }

  // Radial displacement scaled by scrub speed. Centre stays put; the edges
  // stretch, which reads as the whole plate being dragged through time rather
  // than a filter being applied on top of it.
  vec2 fromCentre = uv - 0.5;
  float amount = clamp(u_speed, 0.0, 2.0) * 0.010;
  vec2 d = fromCentre * amount;

  vec3 col = sampleGraded(uv, lo, hi, k, d);

  // Grain from a tiled noise texture, NOT fract(sin(dot(...))): that hash
  // degenerates into visible banding on Intel GPUs, where ANGLE's sin precision
  // differs between mediump and highp. The lookup is also cheaper.
  //
  // The noise is offset by LAYER, not by time. Animated grain would destroy
  // H.264/VP9 bitrate in post — the encoder spends its budget on noise and the
  // actual image goes soft — and a held frame would shimmer, which reads as a
  // bug on camera. Offsetting per layer keeps grain static while held and
  // still prevents it looking like a fixed overlay while scrubbing.
  vec2 noiseUv = uv * (u_res / 128.0) + vec2(floor(u_layer) * 0.137, floor(u_layer) * 0.311);
  float n = texture(u_noise, noiseUv).r - 0.5;
  col += n * u_grain;

  // Vignette toward --void, letterboxing the plate into the frame.
  float r = length(fromCentre * vec2(1.0, 0.82));
  col *= 1.0 - u_vignette * smoothstep(0.35, 0.95, r);

  o_color = vec4(col, 1.0);
}`;

function compile(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`${label} shader failed to compile:\n${log}`);
  }
  return sh;
}

export function createRenderer(gl) {
  const vs = compile(gl, gl.VERTEX_SHADER, VERT, 'vertex');
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG, 'fragment');
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`program link failed:\n${gl.getProgramInfoLog(prog)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  const uFrames = gl.getUniformLocation(prog, 'u_frames');
  const uNoise = gl.getUniformLocation(prog, 'u_noise');
  const uLayer = gl.getUniformLocation(prog, 'u_layer');
  const uCount = gl.getUniformLocation(prog, 'u_count');
  const uSpeed = gl.getUniformLocation(prog, 'u_speed');
  const uRes = gl.getUniformLocation(prog, 'u_res');
  const uGrain = gl.getUniformLocation(prog, 'u_grain');
  const uVignette = gl.getUniformLocation(prog, 'u_vignette');
  const uFit = gl.getUniformLocation(prog, 'u_fit');
  const uDiscrete = gl.getUniformLocation(prog, 'u_discrete');

  const vao = gl.createVertexArray();   // empty, but WebGL2 wants one bound

  /** 128x128 tiled grain source, built from a SEEDED generator so the texture
   *  is byte-identical every run. Determinism matters twice: a held frame must
   *  not shimmer, and the selftest asserts repeated probes at the same t are
   *  identical. A Math.random() fill would break both. */
  const noiseTex = (() => {
    const N = 128;
    const data = new Uint8Array(N * N * 4);
    let s = 0x2545f491;                       // fixed seed
    const rnd = () => {                       // xorshift32
      s ^= s << 13; s >>>= 0;
      s ^= s >> 17;
      s ^= s << 5;  s >>>= 0;
      return s / 0xffffffff;
    };
    for (let i = 0; i < N * N; i++) {
      // Single uniform sample, deliberately. Averaging three narrowed the
      // distribution enough that the grain amplitude below produced barely one
      // level of perturbation — measured as a dead-looking uniform before this
      // was changed. Full-range noise makes the amplitude mean what it says.
      const v = Math.round(rnd() * 255);
      data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
    }
    const tx = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tx);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return tx;
  })();

  // Grade parameters. Restrained on purpose: the render is the hero and the
  // grade exists to make speed legible, not to announce itself. grain 0.035
  // against full-range noise lands around +/-2-3 levels of 255 — present on a
  // large flat area, invisible as texture.
  const grade = { grain: 0.035, vignette: 0.28, speed: 0 };
  /** 'cover' crops the long axis to fill; 'contain' letterboxes. */
  let fitMode = 'cover';
  let plateAspect = 16 / 9;
  /** Set from the manifest's `discrete` flag — see u_discrete in the shader. */
  let discrete = false;

  let tex = null;
  let count = 0;
  let width = 0;
  let height = 0;

  /** Allocate the whole array up front. texStorage3D is immutable-format:
   *  one allocation, no per-upload revalidation, and it fails loudly here
   *  rather than silently degrading on the first texSubImage3D. */
  function allocate(w, h, layers) {
    if (tex) gl.deleteTexture(tex);
    tex = gl.createTexture();
    width = w; height = h; count = layers;

    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, w, h, layers);
    // LINEAR, and explicitly NO mipmaps: generateMipmap on a 2 MP x 32 layer
    // array costs +33% memory and a generation pass for zero benefit at 1:1.
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const err = gl.getError();
    if (err !== gl.NO_ERROR) {
      throw new Error(
        `texStorage3D failed (0x${err.toString(16)}) for ${w}x${h}x${layers} ` +
        `= ${(w * h * 4 * layers / 1024 / 1024).toFixed(0)} MiB. Out of GPU memory?`,
      );
    }
  }

  /** Upload one decoded bitmap into a layer, then release it. Closing matters:
   *  an unclosed ImageBitmap keeps its own full-size copy alive alongside the
   *  GPU texture, so the sequence costs twice what the budget assumes. */
  function uploadLayer(index, bitmap) {
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    // Conversions were baked at decode time (see frames.js), so leave the
    // pixel-store flags alone rather than asking the driver for a CPU pass.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY, 0,
      0, 0, index,
      bitmap.width, bitmap.height, 1,
      gl.RGBA, gl.UNSIGNED_BYTE, bitmap,
    );
    bitmap.close();
  }

  function draw(continuousLayer, speed = grade.speed) {
    if (!tex || count === 0) return false;
    const layer = Math.min(count - 1, Math.max(0, continuousLayer));

    gl.bindVertexArray(vao);
    gl.useProgram(prog);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.uniform1i(uFrames, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, noiseTex);
    gl.uniform1i(uNoise, 1);

    gl.uniform1f(uLayer, layer);
    gl.uniform1f(uCount, count);
    gl.uniform1f(uSpeed, Math.abs(speed));
    gl.uniform2f(uRes, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform1f(uGrain, grade.grain);
    gl.uniform1f(uVignette, grade.vignette);
    gl.uniform1f(uDiscrete, discrete ? 1 : 0);

    // canvasAspect / plateAspect > 1 means the canvas is wider than the plate.
    const canvasAspect = gl.drawingBufferWidth / Math.max(1, gl.drawingBufferHeight);
    const r = canvasAspect / plateAspect;
    // cover: scale uv DOWN on the axis with slack so the plate overfills.
    // contain: scale uv UP on that axis so the plate fits inside.
    let fx = 1, fy = 1;
    if (fitMode === 'cover') {
      if (r > 1) fy = 1 / r; else fx = r;
    } else {
      if (r > 1) fx = r; else fy = 1 / r;
    }
    gl.uniform2f(uFit, fx, fy);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  /** Force the driver to specialize state for every layer behind the loading
   *  screen. The first real draw otherwise pays an ANGLE -> HLSL -> D3D compile
   *  plus per-layer upload validation, which is a 100-500ms stall exactly when
   *  the recording reveals. Scissored to 1x1 so it costs nothing visually. */
  function warmUp() {
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, 1, 1);
    for (let i = 0; i < count; i++) draw(i);
    gl.disable(gl.SCISSOR_TEST);
    // One flush so the work is actually submitted, not queued behind the reveal.
    gl.finish();
  }

  return {
    allocate,
    uploadLayer,
    setFit(mode, aspect) {
      if (mode) fitMode = mode === 'contain' ? 'contain' : 'cover';
      if (aspect > 0) plateAspect = aspect;
    },
    /** Sparse sequences of discrete change snap; continuous ones blend. */
    setDiscrete(on) { discrete = !!on; },
    draw,
    warmUp,
    grade,
    get count() { return count; },
    get residentBytes() { return width * height * 4 * count; },
    dispose() {
      if (tex) gl.deleteTexture(tex);
      gl.deleteTexture(noiseTex);
      gl.deleteProgram(prog);
      gl.deleteVertexArray(vao);
      tex = null; count = 0;
    },
  };
}
