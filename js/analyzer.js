// Voice analysis: loudness, pitch (YIN), syllable onsets (spectral flux) and pace.
// Pure JavaScript, no browser APIs, so it runs identically live, offline for
// export, and in Node for tests. Results depend only on the samples fed in,
// never on how they're chunked, so live and export analysis match exactly.

import { ANALYSIS as A } from './config.js';

// ── Small DSP helpers ────────────────────────────────────────────────────────

class FFT {
  constructor(n) {
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
  }
  transform(re, im) {
    const { n, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b] * this.cos[k] - im[b] * this.sin[k];
          const ti = re[b] * this.sin[k] + im[b] * this.cos[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  }
}

function lowpass(fc, fs, q) {
  const w0 = (2 * Math.PI * fc) / fs;
  const alpha = Math.sin(w0) / (2 * q);
  const cw = Math.cos(w0);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cw) / 2 / a0, b1: (1 - cw) / a0, b2: (1 - cw) / 2 / a0,
    a1: (-2 * cw) / a0, a2: (1 - alpha) / a0,
    z1: 0, z2: 0,
  };
}

// Rolling percentile tracker: a histogram whose old entries fade away.
class Range {
  constructor(min, max, bins, [lo, hi], priorWeight, minSpan) {
    this.min = min; this.max = max; this.bins = bins;
    this.binW = (max - min) / bins;
    this.h = new Float64Array(bins);
    this.minSpan = minSpan;
    this.seed(lo, hi, priorWeight);
  }
  // Put in a flat block of weight whose 10th/90th percentiles land on lo/hi.
  seed(lo, hi, weight) {
    this.h.fill(0);
    const span = (hi - lo) / 0.8;
    const a = lo - 0.1 * span, b = hi + 0.1 * span;
    const ia = Math.max(0, Math.floor((a - this.min) / this.binW));
    const ib = Math.min(this.bins - 1, Math.floor((b - this.min) / this.binW));
    const per = weight / (ib - ia + 1);
    for (let i = ia; i <= ib; i++) this.h[i] = per;
    this.total = weight;
  }
  add(v, w = 1) {
    const i = Math.floor((v - this.min) / this.binW);
    if (i < 0 || i >= this.bins) return;
    this.h[i] += w;
    this.total += w;
  }
  decay(f) {
    const h = this.h;
    for (let i = 0; i < h.length; i++) h[i] *= f;
    this.total *= f;
  }
  pct(p) {
    const target = p * this.total;
    let acc = 0;
    for (let i = 0; i < this.bins; i++) {
      const next = acc + this.h[i];
      if (next >= target && this.h[i] > 0) {
        return this.min + (i + (target - acc) / this.h[i]) * this.binW;
      }
      acc = next;
    }
    return this.max;
  }
  range() {
    let lo = this.pct(A.rangeLowPct), hi = this.pct(A.rangeHighPct);
    if (hi - lo < this.minSpan) {
      const c = (lo + hi) / 2;
      lo = c - this.minSpan / 2; hi = c + this.minSpan / 2;
    }
    return [lo, hi];
  }
  snapshot() { return { h: Array.from(this.h), total: this.total }; }
  restore(s) { this.h.set(s.h); this.total = s.total; }
}

const hzToSemis = (f) => 12 * Math.log2(f / 55);
const semisToHz = (s) => 55 * Math.pow(2, s / 12);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ── The analyzer ─────────────────────────────────────────────────────────────

export class VoiceAnalyzer {
  // calibration: { pitch: [loHz, hiHz], pace: [lo, hi] } or null for defaults.
  constructor(sampleRate, { gateDb = -50, calibration = null, ranges = null } = {}) {
    this.sr = sampleRate;
    this.decim = Math.max(1, Math.floor(sampleRate / A.targetRate));
    this.rate = sampleRate / this.decim;
    this.hop = Math.max(1, Math.round(this.rate * A.hopSec));
    this.hopSec = this.hop / this.rate;
    this.N = A.fftSize;
    this.gateDb = gateDb;

    // Anti-alias filter before reducing the sample rate (4th-order Butterworth).
    this.filters = this.decim > 1
      ? [lowpass(0.42 * this.rate, sampleRate, 0.5412), lowpass(0.42 * this.rate, sampleRate, 1.3066)]
      : [];
    this.decimPhase = 0;

    this.tauMin = Math.floor(this.rate / A.pitchMax);
    this.tauMax = Math.ceil(this.rate / A.pitchMin);
    this.W = Math.round(this.rate * A.yinWindowSec);

    let size = 1;
    while (size < Math.max(this.N, this.W + this.tauMax) * 2) size <<= 1;
    this.ring = new Float32Array(size);
    this.mask = size - 1;
    this.written = 0;        // decimated samples written
    this.nextHopAt = this.N; // analyze when this many samples are in

    this.fft = new FFT(this.N);
    this.re = new Float64Array(this.N);
    this.im = new Float64Array(this.N);
    this.win = new Float64Array(this.N);
    for (let i = 0; i < this.N; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.N);
    this.kLo = Math.max(1, Math.ceil((A.fluxBandLow * this.N) / this.rate));
    this.kHi = Math.min(this.N / 2, Math.floor((A.fluxBandHigh * this.N) / this.rate));
    // Vowel-color bands: FFT bin ranges, plus a tilt that evens out the voice's
    // natural fall-off toward high frequencies so every band gets a fair say.
    const edges = A.bandEdges.map((f) => Math.min(this.N / 2, Math.round((f * this.N) / this.rate)));
    this.bandK = edges;
    this.bandTilt = edges.slice(0, -1).map((k, b) => Math.sqrt((A.bandEdges[b] + A.bandEdges[b + 1]) / 2 / 500));
    this.bands = new Float32Array(edges.length - 1);
    this.prevY = new Float64Array(this.N / 2 + 1).fill(NaN);
    this.yinBuf = new Float64Array(this.W + this.tauMax + 1);
    this.yinD = new Float64Array(this.tauMax + 1);

    // Histories (in hops).
    this.hopIndex = -1;
    const hist = Math.ceil(A.onsetHistorySec / this.hopSec);
    this.fluxHist = new Float64Array(hist);
    this.fluxSum = 0;
    this.fluxPrev2 = 0; this.fluxPrev1 = 0; this.dbPrev1 = -120; this.activePrev1 = false;
    this.refractoryHops = Math.round(A.refractorySec / this.hopSec);
    this.fireDelayHops = Math.max(1, Math.round(A.fireDelaySec / this.hopSec));
    this.lastOnsetHop = -1e9;
    this.pending = [];
    this.paceHops = Math.round(A.paceWindowSec / this.hopSec);
    this.activeRing = new Uint8Array(this.paceHops);
    this.activeCount = 0;
    this.onsetHopsList = [];
    this.recentPitch = [];
    this.lastVoicedHop = -1e9;
    this.pitchSt = hzToSemis(Math.sqrt(A.defaultPitch[0] * A.defaultPitch[1]));
    this.paceEst = (A.defaultPace[0] + A.defaultPace[1]) / 2; // last good pace reading
    this.flowEvery = Math.max(1, Math.round(1 / (A.flowHz * this.hopSec)));

    this.decayPerHop = Math.exp(-this.hopSec / A.rangeMemorySec);
    this.makeRanges(calibration);
    if (ranges) this.restoreRanges(ranges);

    this.time = 0;
    this.lastActiveT = -Infinity;
    this.state = { t: 0, db: -120, active: false, pitch: 0, pace: 0, x: 0.5, y: 0.5 };
    this.calib = null;
  }

  makeRanges(cal) {
    const priorHops = A.priorWeightSec / this.hopSec;
    const p = cal && cal.pitch ? cal.pitch : A.defaultPitch;
    const r = cal && cal.pace ? cal.pace : A.defaultPace;
    this.pitchRange = new Range(0, 40, 160, [hzToSemis(p[0]), hzToSemis(p[1])], priorHops, A.minPitchSpanSemis);
    this.paceRange = new Range(0, 14, 140, r, priorHops, A.minPaceSpan);
    this.loudRange = new Range(-100, 0, 200, A.defaultLoud, A.loudPriorOnsets, A.minLoudSpanDb);
    this.levelRange = new Range(-100, 0, 200, A.defaultLevel, A.levelPriorSec / this.hopSec, A.minLoudSpanDb);
  }
  snapshotRanges() {
    return { pitch: this.pitchRange.snapshot(), pace: this.paceRange.snapshot(), loud: this.loudRange.snapshot(), level: this.levelRange.snapshot() };
  }
  restoreRanges(s) {
    this.pitchRange.restore(s.pitch); this.paceRange.restore(s.pace); this.loudRange.restore(s.loud);
    if (s.level) this.levelRange.restore(s.level);
  }
  setCalibration(cal) { this.makeRanges(cal); }

  // Current mapping ranges in friendly units.
  ranges() {
    const [pl, ph] = this.pitchRange.range();
    return { pitch: [semisToHz(pl), semisToHz(ph)], pace: this.paceRange.range(), loud: this.loudRange.range() };
  }

  // Start collecting raw values for a calibration pass.
  beginCalibration() { this.calib = { pitch: [], pace: [] }; }
  endCalibration() {
    const c = this.calib; this.calib = null;
    if (!c || c.pitch.length < 150 || c.pace.length < 100) return null;
    const q = (arr, p) => { const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
    return {
      pitch: [q(c.pitch, A.rangeLowPct), q(c.pitch, A.rangeHighPct)],
      pace: [q(c.pace, A.rangeLowPct), q(c.pace, A.rangeHighPct)],
    };
  }

  // Feed mono samples at the input sample rate. Calls onEvent(event) for each
  // push — kind 'onset' (a syllable) or 'flow' (the continuous stream while
  // you talk) — and onHop(hopState) for each 10 ms analysis step.
  push(samples, onEvent, onHop) {
    const { filters, decim, ring, mask } = this;
    for (let i = 0; i < samples.length; i++) {
      let x = samples[i];
      for (let f = 0; f < filters.length; f++) {
        const b = filters[f];
        const y = b.b0 * x + b.z1;
        b.z1 = b.b1 * x - b.a1 * y + b.z2;
        b.z2 = b.b2 * x - b.a2 * y;
        x = y;
      }
      if (++this.decimPhase < decim) continue;
      this.decimPhase = 0;
      ring[this.written & mask] = x;
      this.written++;
      if (this.written >= this.nextHopAt) {
        this.nextHopAt += this.hop;
        this.analyzeHop(onEvent, onHop);
      }
    }
  }

  analyzeHop(onEvent, onHop) {
    const n = ++this.hopIndex;
    const { N, ring, mask, re, im, win } = this;
    const end = this.written;
    const t = (end - N / 2) / this.rate; // center of the analysis frame
    this.time = t;

    // Loudness over the frame + windowed copy for the spectrum.
    let sum = 0;
    for (let i = 0; i < N; i++) {
      const v = ring[(end - N + i) & mask];
      sum += v * v;
      re[i] = v * win[i];
      im[i] = 0;
    }
    const db = 10 * Math.log10(sum / N + 1e-12);
    const active = db > this.gateDb;
    if (active) this.lastActiveT = t;

    // Spectral flux: mean positive dB rise per bin in the speech band.
    this.fft.transform(re, im);
    const norm = 16 / (N * N);
    const floor = Math.pow(10, (this.gateDb - 20) / 10);
    let flux = 0;
    for (let k = this.kLo; k <= this.kHi; k++) {
      const Y = 10 * Math.log10((re[k] * re[k] + im[k] * im[k]) * norm + floor);
      const prev = this.prevY[k];
      if (Y > prev) flux += Y - prev;
      this.prevY[k] = Y;
    }
    flux /= this.kHi - this.kLo + 1;

    // Pitch (only when there's voice to analyze).
    let pitch = 0;
    if (active) pitch = this.yin(end);
    if (pitch > 0) {
      this.recentPitch.push(hzToSemis(pitch));
      if (this.recentPitch.length > 3) this.recentPitch.shift();
      const s = this.recentPitch.slice().sort((a, b) => a - b);
      this.pitchSt = s[s.length >> 1];
      this.lastVoicedHop = n;
      this.pitchRange.add(this.pitchSt);
      if (this.calib) this.calib.pitch.push(pitch);
    }

    // Pace: syllables per second of *speaking* time over the last 2 s.
    const slot = n % this.paceHops;
    this.activeCount += (active ? 1 : 0) - this.activeRing[slot];
    this.activeRing[slot] = active ? 1 : 0;
    while (this.onsetHopsList.length && this.onsetHopsList[0] <= n - this.paceHops) this.onsetHopsList.shift();
    const speakingSec = this.activeCount * this.hopSec;
    const pace = speakingSec > 0.4 ? this.onsetHopsList.length / Math.max(0.6, speakingSec) : 0;
    if (pace > 0) this.paceEst = pace;
    if (active) {
      this.pitchRange.decay(this.decayPerHop);
      this.paceRange.decay(this.decayPerHop);
      this.loudRange.decay(this.decayPerHop);
      this.levelRange.decay(this.decayPerHop);
      this.levelRange.add(db);
      if (pace > 0) {
        this.paceRange.add(pace);
        if (this.calib) this.calib.pace.push(pace);
      }
    }

    // Onsets, decided one hop late so we can confirm a local peak.
    const c = n - 1;
    if (n >= 2) {
      const H = this.fluxHist.length;
      const mean = this.fluxSum / Math.min(H, Math.max(1, c));
      const fc = this.fluxPrev1;
      const isPeak = fc > this.fluxPrev2 && fc >= flux;
      if (isPeak && fc > mean * A.onsetK + A.onsetDelta && (this.activePrev1 || active) && c - this.lastOnsetHop >= this.refractoryHops) {
        this.lastOnsetHop = c;
        this.onsetHopsList.push(c);
        this.pending.push({ hop: c, t: t - this.hopSec, fireHop: c + this.fireDelayHops, maxDb: this.dbPrev1, pitchSt: 0 });
      }
      // Add flux[c] to the threshold history.
      const hs = c % H;
      this.fluxSum += fc - this.fluxHist[hs];
      this.fluxHist[hs] = fc;
    }
    this.fluxPrev2 = this.fluxPrev1;
    this.fluxPrev1 = flux;
    this.dbPrev1 = db;
    this.activePrev1 = active;

    // Pending onsets gather loudness and pitch, then fire.
    const [pLo, pHi] = this.pitchRange.range();
    const [rLo, rHi] = this.paceRange.range();
    for (let i = 0; i < this.pending.length; i++) {
      const p = this.pending[i];
      if (db > p.maxDb) p.maxDb = db;
      if (!p.pitchSt && pitch > 0) p.pitchSt = this.pitchSt;
      if (n >= p.fireHop) {
        this.pending.splice(i--, 1);
        const [lLo, lHi] = this.loudRange.range();
        const vol = clamp01(0.15 + (0.7 * (p.maxDb - lLo)) / (lHi - lLo));
        this.loudRange.add(p.maxDb);
        const st = p.pitchSt || this.pitchSt;
        const ev = {
          kind: 'onset',
          t: p.t,
          x: clamp01((this.paceEst - rLo) / (rHi - rLo)),
          y: clamp01((st - pLo) / (pHi - pLo)),
          vol,
          db: p.maxDb,
          pitch: semisToHz(st),
          pace: this.paceEst,
        };
        if (onEvent) onEvent(ev);
      }
    }

    const s = this.state;
    s.t = t; s.db = db; s.active = active; s.pitch = pitch; s.pace = pace;
    s.x = clamp01((this.paceEst - rLo) / (rHi - rLo));
    s.y = clamp01((this.pitchSt - pLo) / (pHi - pLo));

    // Continuous flow: a small push every few milliseconds while you talk,
    // aimed at the current pace/pitch, sized by the current level.
    if (active && n % this.flowEvery === 0 && onEvent) {
      const [vLo, vHi] = this.levelRange.range();
      onEvent({ kind: 'flow', t, x: s.x, y: s.y, vol: clamp01(0.1 + (0.8 * (db - vLo)) / (vHi - vLo)), db, bands: this.vowelColor(re, im) });
    }
    if (onHop) onHop(s);
  }

  // Balance of energy across the six voice bands, summing to 1 (a fresh array each call).
  vowelColor(re, im) {
    const K = this.bandK, out = new Array(K.length - 1);
    let total = 0;
    for (let b = 0; b < out.length; b++) {
      let p = 0;
      for (let k = K[b]; k < K[b + 1]; k++) p += re[k] * re[k] + im[k] * im[k];
      const v = Math.sqrt(p / Math.max(1, K[b + 1] - K[b])) * this.bandTilt[b];
      out[b] = v * v; // squared again: sharpens the contrast between vowels
      total += out[b];
    }
    for (let b = 0; b < out.length; b++) out[b] = total > 0 ? out[b] / total : 1 / out.length;
    return out;
  }

  // YIN pitch estimate on the most recent window; returns Hz or 0 (unvoiced).
  yin(end) {
    const { W, tauMin, tauMax, ring, mask, yinBuf: x, yinD: d } = this;
    const len = W + tauMax;
    for (let i = 0; i < len; i++) x[i] = ring[(end - len + i) & mask];
    let running = 0;
    d[0] = 1;
    let best = -1;
    for (let tau = 1; tau <= tauMax; tau++) {
      let s = 0;
      for (let j = 0; j < W; j++) {
        const diff = x[j] - x[j + tau];
        s += diff * diff;
      }
      running += s;
      d[tau] = running > 0 ? (s * tau) / running : 1;
    }
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < A.yinThreshold) {
        while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      let m = Infinity;
      for (let tau = tauMin; tau <= tauMax; tau++) if (d[tau] < m) { m = d[tau]; best = tau; }
      if (m > A.voicedMaxAperiodicity) return 0;
    }
    let tauF = best;
    if (best > 1 && best < tauMax) {
      const a = d[best - 1], b = d[best], c = d[best + 1];
      const den = a - 2 * b + c;
      if (den > 0) tauF = best + (0.5 * (a - c)) / den;
    }
    const f = this.rate / tauF;
    return f >= A.pitchMin && f <= A.pitchMax ? f : 0;
  }
}

// Analyze a whole take at once (for export). Yields to the browser regularly.
// Returns { events: [...] (time-sorted), active: Uint8Array per hop, hopSec, t0 }.
export async function analyzeTake(samples, sampleRate, opts, onProgress) {
  const an = new VoiceAnalyzer(sampleRate, opts);
  const events = [];
  const active = [];
  let t0 = null;
  const chunk = sampleRate; // one second at a time
  for (let i = 0; i < samples.length; i += chunk) {
    an.push(samples.subarray(i, Math.min(samples.length, i + chunk)), (ev) => events.push(ev), (s) => {
      if (t0 === null) t0 = s.t;
      active.push(s.active ? 1 : 0);
    });
    if (onProgress) onProgress(Math.min(1, (i + chunk) / samples.length));
    if ((i / chunk) % 4 === 3) await new Promise((r) => setTimeout(r, 0));
  }
  // Flush: let any pending onsets near the end fire by feeding a little silence.
  an.push(new Float32Array(Math.ceil(sampleRate * 0.15)), (ev) => events.push(ev), null);
  // Onsets are reported a little after they happen; sort so replay is in time order.
  events.sort((a, b) => a.t - b.t || (a.kind === b.kind ? 0 : a.kind === 'flow' ? -1 : 1));
  return { events, active: Uint8Array.from(active), hopSec: an.hopSec, t0: t0 ?? 0 };
}
