// The sand plate: 40,000 grains on an invisible black plate that vibrates with
// your voice. Like sand on a vibrating metal plate, grains jump off the parts
// that shake and collect along the lines that stay still.
//
// Coordinates match the scatter style: the starting square spans −1…1 on x and
// y (+y toward the back of the plate), z is height above the plate.
// Deterministic: the same voice events in the same order give the same motion.
//
// What the voice controls:
//   pitch        → which pattern (higher = more lines), with plateaus between
//   vowel color  → six pattern layers mixed by the voice's six bands
//   volume       → how hard the plate shakes (hop height, how many grains go)
//   syllables    → ring-shaped shock waves rolling out from the center
//   pace         → how quickly the pattern follows your voice
//   first ~1.5 s → the plate's "personality": family, symmetry, outline, spin

import { GRID, PHYSICS, SAND } from './config.js';
import { hash32, rand01 } from './field.js';

const TAU = Math.PI * 2;
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const lerp = (a, b, t) => a + (b - a) * t;
const NB = 6; // voice bands → pattern layers

// Complexity ratios for the six layers; one set is picked per plate.
const RATIO_SETS = [
  [1, 1.5, 2, 2.5, 3, 3.5],
  [1, 1.33, 1.67, 2, 2.33, 2.67],
  [1, 2, 3, 3.5, 4, 4.5],
  [1, 1.25, 1.5, 1.75, 2, 2.5],
];

// The plate's personality, derived from a hash of your first ~1.5 s of voice.
function makePersonality(h) {
  const r = (k) => rand01(h, 0x9e11, k);
  const pick = r(0);
  const family = SAND.forceFamily || (pick < 0.36 ? 'square' : pick < 0.7 ? 'lattice' : 'ring');
  const p = {
    family,
    sign: r(1) < 0.5 ? 1 : -1,           // square: which of the two classic figures
    gap: 0.6 + r(2) * 1.6,               // square: how different its two wave counts are
    kScale: 0.85 + r(3) * 0.4,           // overall fineness of the pattern
    warp: (r(4) * 2 - 1) * 0.3,          // ring: rings bunch toward the center or the edge
    spokeDepth: 0.3 + r(5) * 0.45,       // ring: how strongly spokes cut through the rings (≥0.5 = spoke lines)
    yawDir: r(6) < 0.5 ? 1 : -1,         // which way the camera orbits
    ratios: RATIO_SETS[Math.floor(r(7) * RATIO_SETS.length)],
    dirs: 2 + Math.floor(r(8) * 6),      // lattice: 2…7 wave directions (4- to 14-fold symmetry)
    spokes: 3 + Math.floor(r(9) * 7),    // ring: 3…9 spokes
  };
  // The plate's outline and the rotation that leaves the pattern unchanged.
  if (family === 'square') { p.sides = 4; p.period = Math.PI / 2; }
  else if (family === 'lattice') { p.sides = 2 * p.dirs; p.period = Math.PI / p.dirs; }
  else { p.sides = 0; p.period = TAU / p.spokes; } // round plate
  return p;
}

// Distance from the center measured in the plate's own outline (a regular
// polygon with a flat side facing +x, or a circle when sides = 0).
function outlineRadius(x, y, sides) {
  const r = Math.sqrt(x * x + y * y);
  if (!sides || r === 0) return r;
  const seg = TAU / sides;
  const th = Math.atan2(y, x);
  return r * Math.cos(th - seg * Math.round(th / seg));
}

export class SandPlate {
  constructor(grid = GRID) {
    this.style = 'sand';
    this.dims = 3;
    this.grid = grid;
    this.count = grid * grid;
    this.home = new Float32Array(this.count * 3);
    this.pos = new Float32Array(this.count * 3);
    this.vel = new Float32Array(this.count * 3);
    this.lum = new Float32Array(this.count).fill(1);
    for (let j = 0; j < grid; j++) {
      for (let i = 0; i < grid; i++) {
        const k = (j * grid + i) * 3;
        this.home[k] = -1 + (2 * i) / (grid - 1);
        this.home[k + 1] = 1 - (2 * j) / (grid - 1);
      }
    }
    this.seed = PHYSICS.seed;
    this.L = SAND.plate;

    // Vibration map: an R × R grid over the plate, sampled by every grain.
    const R = (this.R = SAND.gridRes);
    this.Lg = this.L * 1.06;
    this.cellXs = new Float32Array(R);
    for (let i = 0; i < R; i++) this.cellXs[i] = -this.Lg + ((i + 0.5) * 2 * this.Lg) / R;
    this.A = new Float32Array(R * R);       // pattern: 0 on the still lines, ±1 where it shakes most
    this.K = new Float32Array(R * R);       // syllable rings
    this.cellRho = new Float32Array(R * R); // outline radius of each cell
    this.cellSpoke = new Float32Array(R * R);
    this.cellBin = new Uint16Array(R * R);
    this.ringTab = new Float32Array(1024);
    this.tmpA = new Float32Array(R); this.tmpB = new Float32Array(R);
    this.tmpC = new Float32Array(R); this.tmpD = new Float32Array(R);

    // Shadows cast by airborne grains onto grains on the plate.
    const SR = (this.SR = SAND.shadowRes);
    this.sh = new Float32Array(SR * SR);
    this.sh2 = new Float32Array(SR * SR);

    this.camera = { rot: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), dist: SAND.camDist, zoom: 1 };
    this.reset();
  }

  reset() {
    this.pos.set(this.home);
    this.vel.fill(0);
    this.lum.fill(1);
    this.lumFlat = true;
    this.time = 0;
    this.steps = 0;
    this.shadedAt = -1;
    this.quiet = Infinity;
    this.settled = true;
    this.still = false;
    this.forceReturn = false;
    this.grainsHome = true;
    this.wasReturning = false;
    this.air = 0;
    this.drive = 0;
    this.driveTarget = 0;
    this.lastFlowT = -1e9;
    this.tPitch = 0.5; this.pitch = 0.5;
    this.tPace = 0.5; this.pace = 0.5;
    this.tBands = new Float64Array(NB).fill(1 / NB);
    this.bands = new Float64Array(NB).fill(1 / NB);
    this.waves = [];
    this.kActive = false;
    this.K.fill(0);
    this.A.fill(0);
    this.cam = { e: 0, tilt: 0, yaw: 0, rest: true };
    this.updateCamera();
    this.unlock();
  }

  // Forget the plate's personality: the next ~1.5 s of voice picks a new one.
  unlock() {
    this.P = null;
    this.locked = false;
    this.blend = 0;
    this.flows = 0;
    this.feat = 0x2545f491;
    this.prepareCells(4);
  }

  // Glide back into the square (Reset).
  recall() {
    if (this.settled) return;
    this.forceReturn = true;
    this.recallT = 0;
    this.still = false;
  }

  // ── Voice in ──────────────────────────────────────────────────────────────
  event(ev, settings) {
    const q = (v, n) => Math.round(v * n) | 0;
    if (ev.kind === 'flow') {
      this.driveTarget = ev.vol;
      this.tPitch = ev.y;
      this.tPace = ev.x;
      if (ev.bands) for (let b = 0; b < NB; b++) this.tBands[b] = ev.bands[b];
      this.lastFlowT = this.time;
      if (!this.locked) {
        let top = 0;
        if (ev.bands) for (let b = 1; b < NB; b++) if (ev.bands[b] > ev.bands[top]) top = b;
        this.feat = hash32(this.feat ^ Math.imul(q(ev.y, 24) + 1, 0x27d4eb2d) ^ Math.imul(q(ev.vol, 12) + 7, 0x165667b1) ^ Math.imul(top + 3, 0x9e3779b1));
        if (++this.flows >= SAND.lockFlows) this.lock();
      }
    } else {
      this.spawnRing(ev.vol, ev.y);
      if (!this.locked) this.feat = hash32(this.feat ^ 0x51ab ^ Math.imul(q(ev.y, 24) + 5, 0x85ebca77));
    }
    this.settled = false;
    this.still = false;
    this.grainsHome = false;
  }

  // A tap: a ring from the center.
  tap(x, y, settings) {
    this.spawnRing(0.72, 0.5);
    this.settled = false;
    this.still = false;
    this.grainsHome = false;
  }

  spawnRing(vol, pitch01) {
    const v = Math.max(0, Math.min(1, vol));
    this.waves.push({ t0: this.time, amp: SAND.ringAmp * Math.pow(v, 1.3), speed: lerp(SAND.ringSpeed[0], SAND.ringSpeed[1], pitch01) });
    if (this.waves.length > 10) this.waves.shift();
  }

  lock() {
    this.locked = true;
    this.P = makePersonality(hash32(this.feat ^ this.seed));
    this.prepareCells(this.P.sides);
  }

  // Per-cell values that only change with the plate's personality.
  prepareCells(sides) {
    const { R, cellXs, cellRho, cellSpoke, cellBin } = this;
    const P = this.P;
    const rMax = this.Lg * Math.SQRT2;
    for (let j = 0; j < R; j++) {
      const y = cellXs[j];
      for (let i = 0; i < R; i++) {
        const x = cellXs[i];
        const c = j * R + i;
        cellRho[c] = outlineRadius(x, y, sides);
        if (P && P.family === 'ring') {
          const r = Math.sqrt(x * x + y * y);
          const rn = r / this.L;
          const rw = r * (1 + P.warp * rn * rn);
          cellBin[c] = Math.min(1023, Math.floor((rw / (rMax * 1.35)) * 1024));
          cellSpoke[c] = 1 - P.spokeDepth + P.spokeDepth * Math.cos(P.spokes * Math.atan2(y, x));
        }
      }
    }
    this.sides = sides;
  }

  // ── Vibration maps ────────────────────────────────────────────────────────
  computeA() {
    const { A, R, P, L, cellXs } = this;
    A.fill(0);
    if (!P || this.blend <= 0) return;
    // Pitch → complexity, with plateaus so patterns hold while pitch wobbles.
    const raw = SAND.cMin + this.pitch * (SAND.cMax - SAND.cMin);
    const fl = Math.floor(raw);
    const p = SAND.plateau;
    const c = fl + smooth((raw - fl - p / 2) / (1 - p));
    for (let b = 0; b < NB; b++) {
      const w = this.bands[b];
      if (w < 0.025) continue;
      const cb = Math.min(14, c * P.ratios[b] * P.kScale);
      if (P.family === 'square') {
        const a = cb, bb = cb + P.gap, s = P.sign;
        const ca = this.tmpA, cbb = this.tmpB;
        for (let i = 0; i < R; i++) {
          const u = (Math.PI * cellXs[i]) / L;
          ca[i] = Math.cos(a * u);
          cbb[i] = Math.cos(bb * u);
        }
        for (let j = 0; j < R; j++) {
          const caj = ca[j] * w * s, cbj = cbb[j] * w;
          const row = j * R;
          for (let i = 0; i < R; i++) A[row + i] += ca[i] * cbj + cbb[i] * caj;
        }
      } else if (P.family === 'lattice') {
        const N = P.dirs;
        const k = (cb * Math.PI) / L;
        const wN = w / N;
        const CX = this.tmpA, SX = this.tmpB, CY = this.tmpC, SY = this.tmpD;
        for (let d = 0; d < N; d++) {
          const th = (d * Math.PI) / N;
          const kc = k * Math.cos(th), ks = k * Math.sin(th);
          for (let i = 0; i < R; i++) {
            const x = cellXs[i];
            CX[i] = Math.cos(kc * x); SX[i] = Math.sin(kc * x);
            CY[i] = Math.cos(ks * x) * wN; SY[i] = Math.sin(ks * x) * wN;
          }
          for (let j = 0; j < R; j++) {
            const cy = CY[j], sy = SY[j], row = j * R;
            for (let i = 0; i < R; i++) A[row + i] += CX[i] * cy - SX[i] * sy;
          }
        }
      } else {
        const tab = this.ringTab;
        const rMax = this.Lg * Math.SQRT2 * 1.35;
        const k = (cb * Math.PI) / L;
        for (let q = 0; q < 1024; q++) tab[q] = Math.cos((k * (q + 0.5) * rMax) / 1024) * w;
        const { cellBin, cellSpoke } = this;
        for (let c2 = 0; c2 < R * R; c2++) A[c2] += tab[cellBin[c2]] * cellSpoke[c2];
      }
    }
    // Normalize to ±1 over the plate.
    let m = 1e-6;
    const rho = this.cellRho;
    for (let c2 = 0; c2 < R * R; c2++) if (rho[c2] <= L) { const v = A[c2] < 0 ? -A[c2] : A[c2]; if (v > m) m = v; }
    const inv = 1 / m;
    for (let c2 = 0; c2 < R * R; c2++) A[c2] *= inv;
  }

  computeK() {
    const { K, R, cellRho, waves } = this;
    if (!waves.length) {
      if (this.kActive) { K.fill(0); this.kActive = false; }
      return;
    }
    K.fill(0);
    const wdt = SAND.ringWidth, lim = 3 * wdt, inv = 1 / (wdt * wdt);
    for (let n = waves.length - 1; n >= 0; n--) {
      const w = waves[n];
      const age = this.time - w.t0;
      if (age > SAND.ringLife) { waves.splice(n, 1); continue; }
      const Rw = w.speed * age;
      const f = 1 - age / SAND.ringLife;
      const amp = w.amp * f * f;
      for (let c = 0; c < R * R; c++) {
        const d = cellRho[c] - Rw;
        if (d > -lim && d < lim) K[c] += amp * Math.exp(-d * d * inv);
      }
    }
    this.kActive = waves.length > 0;
  }

  // ── Camera ────────────────────────────────────────────────────────────────
  stepCamera(dt, settings) {
    const c = this.cam;
    const active = this.time - this.lastFlowT < SAND.quietBeforeOut;
    c.e = active ? Math.min(1, c.e + dt / SAND.tiltIn) : Math.max(0, c.e - dt / SAND.tiltOut);
    const ee = smooth(c.e);
    c.tilt = SAND.maxTilt * ee;
    // Ease back to an angle that looks identical: the square grid's when
    // returning, otherwise the pattern's own symmetry.
    const period = settings.returnToSquare !== false || !this.P ? Math.PI / 2 : this.P.period;
    const target = Math.round(c.yaw / period) * period;
    if (active) c.yaw += SAND.yawSpeed * (this.P ? this.P.yawDir : 1) * ee * dt;
    else {
      const d = target - c.yaw;
      c.yaw = Math.abs(d) < 1e-4 ? target : c.yaw + d * Math.min(1, dt * 2.5);
    }
    c.rest = c.e === 0 && c.yaw === target;
    this.updateCamera();
  }

  updateCamera() {
    const c = this.cam;
    const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw);
    const ct = Math.cos(c.tilt), st = Math.sin(c.tilt);
    // Column-major: yaw about the plate's normal, then tilt the plate away from the viewer.
    this.camera.rot.set([cy, ct * sy, -st * sy, -sy, ct * cy, -st * cy, 0, st, ct]);
    this.camera.zoom = 1 - SAND.zoomOut * smooth(c.e);
  }

  // ── Simulation ────────────────────────────────────────────────────────────
  step(dt, speaking, settings) {
    if (speaking) this.quiet = 0;
    else this.quiet += dt;
    if (this.settled || this.still) return;
    this.time += dt;
    this.steps++;

    if (this.time - this.lastFlowT > 0.07) this.driveTarget = 0;
    const tau = this.driveTarget > this.drive ? 0.04 : 0.22;
    this.drive += (this.driveTarget - this.drive) * (1 - Math.exp(-dt / tau));
    if (this.driveTarget === 0 && this.drive < 1e-3) this.drive = 0;
    this.pace += (this.tPace - this.pace) * (1 - Math.exp(-dt / 0.5));
    const kf = 1 - Math.exp(-dt / lerp(SAND.paceSlow, SAND.paceFast, this.pace));
    this.pitch += (this.tPitch - this.pitch) * kf;
    for (let b = 0; b < NB; b++) this.bands[b] += (this.tBands[b] - this.bands[b]) * kf;
    if (this.locked && this.blend < 1) this.blend = Math.min(1, this.blend + dt / SAND.blendSec);

    this.stepCamera(dt, settings);
    const shaking = this.drive > 0.002 || this.waves.length > 0;
    if (shaking && (this.steps % 2 === 0 || this.mapsStale)) {
      if (this.drive > 0.002) this.computeA();
      this.computeK();
      this.mapsStale = false;
    } else if (!shaking) {
      this.mapsStale = true;
      if (this.kActive) this.computeK();
    }

    const returning = this.forceReturn || (settings.returnToSquare !== false && this.quiet > PHYSICS.silenceHold);
    if (returning) this.stepReturn(dt, settings);
    else this.stepGrains(dt, settings, shaking);

    if (this.grainsHome && this.cam.rest) {
      this.cam.yaw = 0; // the square looks the same at every quarter turn
      this.updateCamera();
      this.settled = true;
      this.unlock();
    } else if (!returning && this.air === 0 && !shaking && this.cam.rest && !this.grainsHome) {
      this.still = true; // Return off and nothing moving: skip work until the next sound
    }
  }

  stepGrains(dt, settings, shaking) {
    const { pos, vel, count, A, K, R, L, Lg } = this;
    if (this.wasReturning) {
      for (let i = 0; i < count; i++) if (pos[i * 3 + 2] <= 0) { vel[i * 3] = 0; vel[i * 3 + 1] = 0; vel[i * 3 + 2] = 0; }
      this.wasReturning = false;
    }
    const g = SAND.gravity;
    const invH = R / (2 * Lg);
    const drive = this.drive, blend = this.blend;
    const hasK = this.kActive;
    const rate = SAND.hopRate * settings.flow * dt;
    const hopMax = SAND.hopMax * settings.scatter;
    const ringMul = settings.pulseRadius;
    const shimmer = (1 - blend) * SAND.shimmer;
    const seed = this.seed, sid = this.steps;
    const L2 = L * L, sides = this.sides;
    let air = 0;

    for (let i = 0; i < count; i++) {
      const k3 = i * 3;
      let z = pos[k3 + 2], vz = vel[k3 + 2];

      // In the air: fall under (low) gravity, bounce a little, stay on the plate.
      if (z > 0 || vz > 0) {
        let x = pos[k3], y = pos[k3 + 1], vx = vel[k3], vy = vel[k3 + 1];
        vz -= g * dt;
        x += vx * dt; y += vy * dt; z += vz * dt;
        if (z <= 0) {
          z = 0;
          if (vz < -0.25) { vz = -vz * SAND.bounce; vx *= 0.45; vy *= 0.45; }
          else { vz = 0; vx = 0; vy = 0; }
        }
        if (x * x + y * y > L2) {
          const rho = outlineRadius(x, y, sides);
          if (rho > L) { const sc = L / rho; x *= sc; y *= sc; vx *= -0.3; vy *= -0.3; }
        }
        pos[k3] = x; pos[k3 + 1] = y; pos[k3 + 2] = z;
        vel[k3] = vx; vel[k3 + 1] = vy; vel[k3 + 2] = vz;
        if (z > 0 || vz > 0) air++;
        continue;
      }
      if (!shaking) continue;

      // On the plate: how hard is it shaking here?
      const x = pos[k3], y = pos[k3 + 1];
      const fx = (x + Lg) * invH - 0.5, fy = (y + Lg) * invH - 0.5;
      let i0 = Math.floor(fx), j0 = Math.floor(fy);
      if (i0 < 0) i0 = 0; else if (i0 > R - 2) i0 = R - 2;
      if (j0 < 0) j0 = 0; else if (j0 > R - 2) j0 = R - 2;
      let tx = fx - i0, ty = fy - j0;
      tx = tx < 0 ? 0 : tx > 1 ? 1 : tx;
      ty = ty < 0 ? 0 : ty > 1 ? 1 : ty;
      const c0 = j0 * R + i0;
      const a00 = A[c0], a10 = A[c0 + 1], a01 = A[c0 + R], a11 = A[c0 + R + 1];
      const ax0 = a00 + (a10 - a00) * tx, ax1 = a01 + (a11 - a01) * tx;
      const a = ax0 + (ax1 - ax0) * ty;
      const aa = a < 0 ? -a : a;
      let kk = 0;
      if (hasK) {
        const k0 = K[c0] + (K[c0 + 1] - K[c0]) * tx;
        const k1 = K[c0 + R] + (K[c0 + R + 1] - K[c0 + R]) * tx;
        kk = (k0 + (k1 - k0) * ty) * ringMul;
      }
      // Pattern shake (wider than |A| so the gaps between lines stay busy).
      const S = drive * (blend * (aa * (1.6 - 0.6 * aa) + SAND.nodeShimmer) + shimmer) + kk;
      if (S < 0.008) continue;
      if (rand01(seed, sid, i) >= rate * S) continue;

      // Hop.
      const Sc = S > 1 ? 1 : S;
      const r2 = rand01(seed ^ 0xa5a5a5, sid, i), r3 = rand01(seed ^ 0x5a5a5a, sid, i);
      const h = SAND.hopMin + hopMax * Sc * Sc * (0.35 + 0.65 * r2);
      const vz0 = Math.sqrt(2 * g * h);
      const tAir = (2 * vz0) / g;
      let dx = 0, dy = 0;
      if (blend > 0) {
        // Toward the nearest still line (a Newton step along the slope).
        const gx = ((a10 - a00) * (1 - ty) + (a11 - a01) * ty) * invH;
        const gy = (ax1 - ax0) * invH;
        const gl = Math.sqrt(gx * gx + gy * gy) + 1e-4;
        let dist = (0.7 * aa) / gl;
        if (dist > SAND.reach) dist = SAND.reach;
        const sg = (a > 0 ? -dist : dist) * blend / gl;
        dx = gx * sg; dy = gy * sg;
      }
      const ang = r3 * TAU;
      const jr = SAND.jitter * Sc * (0.3 + 0.7 * r2) * (1 - 0.4 * blend);
      dx += Math.cos(ang) * jr; dy += Math.sin(ang) * jr;
      if (kk > 0.02) {
        const rr = Math.sqrt(x * x + y * y) + 1e-4;
        const push = SAND.ringPush * (kk > 1 ? 1 : kk);
        dx += (x / rr) * push; dy += (y / rr) * push;
      }
      vel[k3] = dx / tAir; vel[k3 + 1] = dy / tAir; vel[k3 + 2] = vz0;
      air++;
    }
    this.air = air;
    this.grainsHome = false;
  }

  // Slide every grain back to its place in the square (Return on, or Reset).
  stepReturn(dt, settings) {
    const P = PHYSICS;
    this.wasReturning = true;
    if (this.grainsHome) return;
    const omega = P.settleSharpness / Math.max(0.3, settings.settleTime);
    const kSettle = omega * omega;
    let r, canSnap;
    if (this.forceReturn) {
      this.recallT += dt;
      r = smooth(this.recallT / P.settleRamp);
      canSnap = this.recallT > P.settleRamp;
    } else {
      r = smooth((this.quiet - P.silenceHold) / P.settleRamp);
      canSnap = this.quiet > P.silenceHold + P.settleRamp;
    }
    const k = kSettle * r;
    const c = lerp(P.drag, 2 * Math.sqrt(kSettle), r);
    const damp = Math.exp(-c * dt);
    const g = SAND.gravity * (1 - r);
    const { pos, vel, home, count } = this;
    let maxErr = 0, maxV = 0, air = 0;
    for (let i = 0; i < count * 3; i++) {
      let v = (vel[i] + k * (home[i] - pos[i]) * dt) * damp;
      if (i % 3 === 2) {
        v -= g * dt;
        if (pos[i] + v * dt <= 0) { pos[i] = 0; vel[i] = 0; continue; }
        air++;
      }
      vel[i] = v;
      const p = pos[i] + v * dt;
      pos[i] = p;
      const av = v < 0 ? -v : v;
      if (av > maxV) maxV = av;
      const e = home[i] - p;
      if (e > maxErr) maxErr = e; else if (-e > maxErr) maxErr = -e;
    }
    this.air = air;
    if (canSnap && maxErr + maxV * 0.25 < P.snapEpsilon) {
      this.pos.set(home);
      this.vel.fill(0);
      this.air = 0;
      this.grainsHome = true;
      this.forceReturn = false;
    }
  }

  // ── Shading: grains on the plate darken under airborne grains ─────────────
  shade() {
    if (this.shadedAt === this.steps) return;
    this.shadedAt = this.steps;
    const { lum, pos, count, sh, sh2, SR } = this;
    if (this.air === 0) {
      if (!this.lumFlat) { lum.fill(1); this.lumFlat = true; }
      return;
    }
    this.lumFlat = false;
    const Lg = this.Lg * 1.15;
    const inv = SR / (2 * Lg);
    const [ox, oy] = SAND.shadowOffset;
    sh.fill(0);
    for (let i = 0; i < count; i++) {
      const z = pos[i * 3 + 2];
      if (z <= 0.002) continue;
      const ci = Math.floor((pos[i * 3] + ox * z + Lg) * inv), cj = Math.floor((pos[i * 3 + 1] + oy * z + Lg) * inv);
      if (ci >= 0 && ci < SR && cj >= 0 && cj < SR) sh[cj * SR + ci] += 1;
    }
    // Soften (3 × 3 box, twice).
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 0; j < SR; j++) for (let i = 0; i < SR; i++) {
        const c = j * SR + i;
        sh2[c] = (sh[c] * 2 + (i > 0 ? sh[c - 1] : 0) + (i < SR - 1 ? sh[c + 1] : 0)) * 0.25;
      }
      for (let j = 0; j < SR; j++) for (let i = 0; i < SR; i++) {
        const c = j * SR + i;
        sh[c] = (sh2[c] * 2 + (j > 0 ? sh2[c - SR] : 0) + (j < SR - 1 ? sh2[c + SR] : 0)) * 0.25;
      }
    }
    // Shadow strength relative to how many grains a cell holds in the starting square.
    const cell = (2 * Lg) / SR;
    const k = SAND.shadowK / Math.max(1e-6, (count / 4) * cell * cell);
    const dark = SAND.shadowDark;
    for (let i = 0; i < count; i++) {
      if (pos[i * 3 + 2] > 0.002) { lum[i] = 1; continue; }
      const ci = Math.floor((pos[i * 3] + Lg) * inv), cj = Math.floor((pos[i * 3 + 1] + Lg) * inv);
      const s = ci >= 0 && ci < SR && cj >= 0 && cj < SR ? sh[cj * SR + ci] : 0;
      lum[i] = s > 0 ? 1 - dark * (1 - Math.exp(-k * s)) : 1;
    }
  }
}
