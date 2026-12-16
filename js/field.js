// The particle field: 100 × 100 dots on damped springs.
// Coordinates are relative to the square: it spans −1…1 on both axes, +y is up.
// Everything here is deterministic: same pulses in the same order → same motion.

import { GRID, PHYSICS } from './config.js';

// Small, fast integer hash (lowbias32). Used as a seeded random source that
// depends only on (seed, pulse number, particle number), never on timing.
function hash32(x) {
  x |= 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}
function rand01(seed, a, b) {
  return hash32(hash32(seed ^ Math.imul(a + 1, 0x9e3779b1)) ^ Math.imul(b + 1, 0x85ebca77)) / 4294967296;
}

const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const lerp = (a, b, t) => a + (b - a) * t;

export class Field {
  constructor(grid = GRID) {
    this.grid = grid;
    this.count = grid * grid;
    this.home = new Float32Array(this.count * 2);
    this.pos = new Float32Array(this.count * 2);
    this.vel = new Float32Array(this.count * 2);
    for (let j = 0; j < grid; j++) {
      for (let i = 0; i < grid; i++) {
        const k = (j * grid + i) * 2;
        this.home[k] = -1 + (2 * i) / (grid - 1);
        this.home[k + 1] = 1 - (2 * j) / (grid - 1);
      }
    }
    this.seed = PHYSICS.seed;
    this.reset();
  }

  // Snap every particle home and forget all motion.
  reset() {
    this.pos.set(this.home);
    this.vel.fill(0);
    this.pulseCount = 0;
    this.quiet = Infinity; // seconds since the voice went quiet
    this.settled = true;
  }

  // Fire a pulse at (cx, cy) in square space, with volume 0…1.
  pulse(cx, cy, vol, settings) {
    const P = PHYSICS;
    const v = Math.max(0, Math.min(1, vol));
    const id = this.pulseCount++;
    const R = lerp(P.radiusMin, P.radiusMax, v) * settings.pulseRadius;
    const travel = lerp(P.travelMin, P.travelMax, Math.pow(v, P.travelCurve)) * settings.scatter;
    // Under drag d, a particle launched at speed s coasts about s / d before stopping.
    const speed = travel * P.drag;
    const Rmax = R * (1 + P.edgeJitter);
    const Rmax2 = Rmax * Rmax;
    const { pos, vel, count, seed } = this;
    for (let i = 0; i < count; i++) {
      const k = i * 2;
      const dx = pos[k] - cx;
      const dy = pos[k + 1] - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= Rmax2) continue;
      // Each particle sees a slightly different radius → ragged, organic edges.
      const Ri = R * (1 + (rand01(seed, id, i + 555555) * 2 - 1) * P.edgeJitter);
      const R2 = Ri * Ri;
      if (d2 >= R2) continue;
      const q = 1 - d2 / R2;
      const falloff = q * q; // smooth: strongest at the center, zero at the rim
      let angle = d2 > 1e-10 ? Math.atan2(dy, dx) : rand01(seed, id, i + 777777) * Math.PI * 2;
      angle += (rand01(seed, id, i) * 2 - 1) * P.angleJitter;
      const s = speed * falloff * (1 + (rand01(seed, id, i + 333333) * 2 - 1) * P.strengthJitter);
      vel[k] += Math.cos(angle) * s;
      vel[k + 1] += Math.sin(angle) * s;
    }
    this.settled = false;
  }

  // Advance the simulation by dt seconds. `speaking` = voice heard within the last moment.
  step(dt, speaking, settings) {
    const P = PHYSICS;
    if (speaking) this.quiet = 0;
    else this.quiet += dt;
    if (this.settled) return;

    const kTalk = settings.springSpeaking * P.springMax;
    const omega = P.settleSharpness / Math.max(0.3, settings.settleTime);
    const kSettle = omega * omega;
    let k = kTalk;
    let c = P.drag;
    const resolving = this.quiet > P.silenceHold;
    if (resolving) {
      const r = smooth((this.quiet - P.silenceHold) / P.settleRamp);
      k = lerp(kTalk, kSettle, r);
      c = lerp(P.drag, 2 * Math.sqrt(k), r); // critically damped: no wobble, no overshoot
    }
    const damp = Math.exp(-c * dt);
    const { pos, vel, home, count } = this;
    let maxErr = 0;
    for (let i = 0; i < count * 2; i++) {
      const err = home[i] - pos[i];
      let v = (vel[i] + k * err * dt) * damp;
      vel[i] = v;
      const p = pos[i] + v * dt;
      pos[i] = p;
      const e = Math.abs(home[i] - p) + Math.abs(v) * 0.25;
      if (e > maxErr) maxErr = e;
    }
    if (resolving && this.quiet > P.silenceHold + P.settleRamp && maxErr < P.snapEpsilon) {
      pos.set(home);
      vel.fill(0);
      this.settled = true;
    }
  }
}
