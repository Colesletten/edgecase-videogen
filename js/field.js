// The particle field: a square grid of dots on damped springs.
// Coordinates are relative to the square: it spans −1…1 on both axes, +y is up.
// Everything here is deterministic: same pushes in the same order → same motion.

import { GRID, PHYSICS } from './config.js';

// Small, fast integer hash (lowbias32). Used as a seeded random source that
// depends only on (seed, push number, particle number), never on timing.
export function hash32(x) {
  x |= 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}
export function rand01(seed, a, b) {
  return hash32(hash32(seed ^ Math.imul(a + 1, 0x9e3779b1)) ^ Math.imul(b + 1, 0x85ebca77)) / 4294967296;
}
// Salts so each random choice draws from its own stream.
const S_ANGLE = 1_000_000, S_STRENGTH = 2_000_000, S_EDGE = 3_000_000, S_SHARE = 4_000_000, S_CENTER = 5_000_000;
const S_PULSE = 9_000_000; // per-push values (shape, swirl, wander)

const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const lerp = (a, b, t) => a + (b - a) * t;

// Camera for the flat (scatter) style: straight down, no perspective.
export const FLAT_CAMERA = { rot: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), dist: 0, zoom: 1 };

export class Field {
  constructor(grid = GRID) {
    this.style = 'scatter';
    this.dims = 2;          // x, y per particle
    this.camera = FLAT_CAMERA;
    this.lum = null;        // no per-particle shading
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
    // Each particle's fixed "weight": light ones move at a whisper, heavy ones
    // only for loud words. This is what leaves particles behind when you're quiet.
    this.weight = new Float32Array(this.count);
    for (let i = 0; i < this.count; i++) this.weight[i] = rand01(this.seed, 0x5eed, i);
    this.reset();
  }

  // Snap every particle home and forget all motion.
  reset() {
    this.pos.set(this.home);
    this.vel.fill(0);
    this.pulseCount = 0;
    this.quiet = Infinity; // seconds since the voice went quiet
    this.settled = true;   // exactly in the square
    this.still = false;    // stopped moving (Return off)
    this.forceReturn = false;
  }

  // Glide back into the square (used by Reset when Return is off).
  recall() {
    if (this.settled) return;
    this.forceReturn = true;
    this.recallT = 0;
    this.still = false;
  }

  // A voice event from the analyzer (x = pace, y = pitch, both 0…1).
  event(ev, settings) {
    const k = PHYSICS.pulseInset;
    this.pulse((ev.x * 2 - 1) * k, (ev.y * 2 - 1) * k, ev.vol, settings, ev.kind);
  }
  // A tap on the screen, in square space.
  tap(x, y, settings) { this.pulse(x, y, 0.72, settings); }
  shade() {}

  // Push particles away from (cx, cy) in square space. vol is 0…1.
  // kind 'onset' = a syllable accent; 'flow' = one of the continuous small pushes.
  pulse(cx, cy, vol, settings, kind = 'onset') {
    const P = PHYSICS;
    const v = Math.max(0, Math.min(1, vol));
    const id = this.pulseCount++;
    const seed = this.seed;
    const flow = kind === 'flow';
    const strength = flow ? settings.flow : P.accent;
    if (strength <= 0) return;

    const R = (flow ? lerp(P.flowRadiusMin, P.flowRadiusMax, v) : lerp(P.radiusMin, P.radiusMax, v)) * settings.pulseRadius;
    const curve = Math.pow(v, P.travelCurve);
    const travel = (flow ? lerp(P.flowTravelMin, P.flowTravelMax, curve) : lerp(P.travelMin, P.travelMax, curve)) * strength * settings.scatter;
    // Share of the particles in the area that actually move: quiet talking leaves most behind.
    const share = flow
      ? lerp(P.flowShareMin, P.flowShareMax, Math.pow(v, P.shareCurve))
      : lerp(P.shareMin, P.shareMax, Math.pow(v, P.shareCurve));

    // Per-push character: a wobbly outline (not a circle), a sideways twist, a little wander.
    const r = (k) => rand01(seed, id, S_PULSE + k);
    const a2 = P.shapeWarp * r(0) * 0.6, p2 = r(1) * 6.2832;
    const a3 = P.shapeWarp * r(2) * 0.45, p3 = r(3) * 6.2832;
    const a5 = P.shapeWarp * r(4) * 0.3, p5 = r(5) * 6.2832;
    const twist = (r(6) * 2 - 1) * P.swirl;
    if (flow) {
      cx += (r(7) * 2 - 1) * P.flowWander;
      cy += (r(8) * 2 - 1) * P.flowWander;
    }
    const Rbound = R * (1 + a2 + a3 + a5) * (1 + P.edgeJitter);
    const Rbound2 = Rbound * Rbound;

    // Under drag d, a particle launched at speed s coasts about s / d before stopping.
    const speed = travel * P.drag;
    const { pos, vel, count, weight } = this;
    const wFixed = P.weightFixed, wFree = 1 - P.weightFixed;
    for (let i = 0; i < count; i++) {
      const k = i * 2;
      const dx = pos[k] - cx;
      const dy = pos[k + 1] - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= Rbound2) continue;
      const ang = d2 > 1e-12 ? Math.atan2(dy, dx) : rand01(seed, id, i + S_CENTER) * 6.2832;
      const Ri = R
        * (1 + a2 * Math.sin(2 * ang + p2) + a3 * Math.sin(3 * ang + p3) + a5 * Math.sin(5 * ang + p5))
        * (1 + (rand01(seed, id, i + S_EDGE) * 2 - 1) * P.edgeJitter);
      const R2 = Ri * Ri;
      if (d2 >= R2) continue;
      const q = 1 - d2 / R2;
      // Only particles light enough for this loudness move (fewer toward the edge).
      if (weight[i] * wFixed + rand01(seed, id, i + S_SHARE) * wFree > share * (0.45 + 0.55 * q)) continue;
      const angle = ang + twist + (rand01(seed, id, i + S_ANGLE) * 2 - 1) * P.angleJitter;
      const s = speed * q * q * (1 + (rand01(seed, id, i + S_STRENGTH) * 2 - 1) * P.strengthJitter);
      vel[k] += Math.cos(angle) * s;
      vel[k + 1] += Math.sin(angle) * s;
    }
    this.settled = false;
    this.still = false;
  }

  // Advance the simulation by dt seconds. `speaking` = voice heard right now.
  step(dt, speaking, settings) {
    const P = PHYSICS;
    if (speaking) this.quiet = 0;
    else this.quiet += dt;
    if (this.settled || this.still) return;

    const omega = P.settleSharpness / Math.max(0.3, settings.settleTime);
    const kSettle = omega * omega;
    let k = 0;
    let c = P.drag;
    let canSnap = false;
    if (this.forceReturn) {
      this.recallT += dt;
      const r = smooth(this.recallT / P.settleRamp);
      k = kSettle * r;
      c = lerp(P.drag, 2 * Math.sqrt(kSettle), r);
      canSnap = this.recallT > P.settleRamp;
    } else if (settings.returnToSquare !== false) {
      const kTalk = settings.springSpeaking * P.springMax;
      k = kTalk;
      if (this.quiet > P.silenceHold) {
        const r = smooth((this.quiet - P.silenceHold) / P.settleRamp);
        k = lerp(kTalk, kSettle, r);
        c = lerp(P.drag, 2 * Math.sqrt(k), r); // critically damped: no wobble, no overshoot
        canSnap = this.quiet > P.silenceHold + P.settleRamp;
      }
    }

    const damp = Math.exp(-c * dt);
    const { pos, vel, home, count } = this;
    let maxErr = 0;
    let maxV = 0;
    for (let i = 0; i < count * 2; i++) {
      const v = (vel[i] + k * (home[i] - pos[i]) * dt) * damp;
      vel[i] = v;
      const p = pos[i] + v * dt;
      pos[i] = p;
      const av = v < 0 ? -v : v;
      if (av > maxV) maxV = av;
      if (canSnap) {
        const e = Math.abs(home[i] - p);
        if (e > maxErr) maxErr = e;
      }
    }
    if (canSnap && maxErr + maxV * 0.25 < P.snapEpsilon) {
      pos.set(home);
      vel.fill(0);
      this.settled = true;
      this.forceReturn = false;
    } else if (!this.forceReturn && settings.returnToSquare === false && maxV < P.stillEpsilon) {
      vel.fill(0);
      this.still = true; // Return off and nothing moving: skip work until the next push
    }
  }
}
