// Audio mastering for export: resample to 48 kHz, measure loudness
// (ITU-R BS.1770 integrated LUFS), apply gain toward the target, then a
// gentle look-ahead peak limiter so nothing clips.

import { EXPORT } from './config.js';

// Resample mono samples to `rate` using the browser's high-quality resampler.
export async function resample(samples, fromRate, toRate) {
  if (fromRate === toRate) return samples;
  const length = Math.ceil((samples.length * toRate) / fromRate);
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OAC(1, length, toRate);
  const buf = ctx.createBuffer(1, samples.length, fromRate);
  buf.getChannelData(0).set(samples);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return new Float32Array(out.getChannelData(0));
}

function biquad(x, b0, b1, b2, a1, a2) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = o;
    y[i] = o;
  }
  return y;
}

// Integrated loudness of a mono signal played on both stereo channels.
// Coefficients are the BS.1770 K-weighting filters for 48 kHz.
export function measureLufs(x48) {
  const s1 = biquad(x48, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585);
  const k = biquad(s1, 1, -2, 1, -1.99004745483398, 0.99007225036621);
  const rate = 48000;
  const block = Math.round(0.4 * rate);
  const step = Math.round(0.1 * rate);
  const z = [];
  // running sum of squares for speed
  const cum = new Float64Array(k.length + 1);
  for (let i = 0; i < k.length; i++) cum[i + 1] = cum[i] + k[i] * k[i];
  for (let start = 0; start + block <= k.length; start += step) {
    z.push(((cum[start + block] - cum[start]) / block) * 2); // ×2: same signal on L and R
  }
  if (!z.length) return -70;
  const L = (ms) => -0.691 + 10 * Math.log10(ms + 1e-20);
  const abs = z.filter((m) => L(m) > -70);
  if (!abs.length) return -70;
  const relGate = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const rel = abs.filter((m) => L(m) > relGate);
  return L(rel.reduce((a, b) => a + b, 0) / rel.length);
}

// Gain + look-ahead limiter. Returns a new Float32Array.
export function masterVoice(x48, { targetLufs = EXPORT.targetLufs, ceilingDb = EXPORT.limiterCeilingDb, maxGainDb = EXPORT.maxGainDb } = {}) {
  const lufs = measureLufs(x48);
  const gainDb = Math.max(-20, Math.min(maxGainDb, targetLufs - lufs));
  const G = Math.pow(10, gainDb / 20);
  const ceil = Math.pow(10, ceilingDb / 20);
  const n = x48.length;
  const rate = 48000;
  const L = Math.round(0.005 * rate); // 5 ms look-ahead
  const releaseCoef = 1 - Math.exp(-1 / (0.12 * rate));

  // Gain each sample needs on its own.
  const need = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(x48[i] * G);
    need[i] = a > ceil ? ceil / a : 1;
  }
  // Minimum over the next L samples (monotonic queue), with smooth release.
  const env = new Float32Array(n);
  const q = new Int32Array(n);
  let qh = 0, qt = 0, r = 1;
  for (let j = 0; j < n + L; j++) {
    if (j < n) {
      while (qt > qh && need[q[qt - 1]] >= need[j]) qt--;
      q[qt++] = j;
    }
    const lo = j - L; // window [lo, j]
    if (lo < 0) continue;
    while (q[qh] < lo) qh++;
    env[lo] = need[q[qh]];
  }
  for (let i = 0; i < n; i++) {
    r = Math.min(env[i], r + (1 - r) * releaseCoef);
    env[i] = r;
  }
  // Smooth the gain changes (box average over L) so the limiter doesn't click.
  const out = new Float32Array(n);
  let acc = 0;
  const box = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    acc += env[i];
    if (i >= L) acc -= env[i - L];
    box[i] = acc / Math.min(i + 1, L);
  }
  for (let i = 0; i < n; i++) {
    let s = x48[i] * G * box[i];
    if (s > ceil) s = ceil; else if (s < -ceil) s = -ceil; // safety
    out[i] = s;
  }
  return { samples: out, inputLufs: lufs, gainDb };
}
