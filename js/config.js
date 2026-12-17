// ─────────────────────────────────────────────────────────────────────────────
// Edge Case · tunable constants
// Everything you might want to tweak by hand lives in this file.
// Units: "px@1080" means pixels when the frame's shorter side is 1080px
// (true for both exports), so the look is identical in preview and video.
// ─────────────────────────────────────────────────────────────────────────────

export const GRID = 200; // particles per side → 200 × 200 = 40,000

// Defaults for the settings sheet. Saved to localStorage once changed.
export const DEFAULT_SETTINGS = {
  style: 'sand',        // 'scatter' (2D push) or 'sand' (3D vibrating sand plate)
  theme: 'mono',        // 'mono' (pure black & white) or 'green' (green phosphor monitor)
  particleSize: 1.0,    // dot diameter, px@1080
  spacing: 3.0,         // distance between dot centers, px@1080 (3 → square ≈ 55% of the short side)
  scatter: 1.0,         // scatter: how far particles get thrown · sand: how high grains jump
  pulseRadius: 1.0,     // scatter: how much each push reaches · sand: strength of syllable rings
  flow: 1.0,            // scatter: strength of the continuous stream · sand: how fast sand travels to the lines
  springSpeaking: 0.5,  // pull back toward the square while you talk (scatter only)
  settleTime: 3.0,      // seconds to slide back into the square after you stop
  noiseGate: -60,       // dBFS; anything quieter is treated as silence (low, so soft talking counts)
  returnToSquare: true, // off = never return: every take leaves its own shape (generative art)
  trails: false,        // subtle motion trails
  debug: false,         // live readouts + aim dot + safe-zone guides
};

// Slider definitions for the settings sheet. `needsReturn` sliders dim when Return is off;
// `styles` lists the styles a slider applies to (dims otherwise).
export const SETTING_CONTROLS = [
  // Size and spacing are whole pixels so the grid stays perfectly even.
  { key: 'particleSize',   label: 'Particle size',   min: 1,   max: 4,    step: 1,    unit: 'PX', digits: 0 },
  { key: 'spacing',        label: 'Grid spacing',    min: 2,   max: 6,    step: 1,    unit: 'PX', digits: 0 },
  { key: 'scatter',        label: 'Scatter',         min: 0.2, max: 2.5,  step: 0.05, unit: '×',  digits: 2 },
  { key: 'pulseRadius',    label: 'Pulse size',      min: 0.3, max: 2.0,  step: 0.05, unit: '×',  digits: 2 },
  { key: 'flow',           label: 'Flow',            min: 0,   max: 2.0,  step: 0.05, unit: '×',  digits: 2 },
  { key: 'springSpeaking', label: 'Spring while talking', min: 0, max: 1, step: 0.01, unit: '',   digits: 2, needsReturn: true, styles: ['scatter'] },
  { key: 'settleTime',     label: 'Settle time',     min: 1.0, max: 6.0,  step: 0.1,  unit: 'S',  digits: 1, needsReturn: true },
  { key: 'noiseGate',      label: 'Noise gate',      min: -75, max: -25,  step: 1,    unit: 'DB', digits: 0 },
];

// Particle physics. Distances are in "square half-widths" (the square spans −1…1).
export const PHYSICS = {
  simHz: 60,              // fixed physics steps per second (same live and in export)
  drag: 3.5,              // how quickly thrown particles slow down (per second)
  springMax: 3.0,         // spring stiffness at "Spring while talking" = 1
  silenceHold: 0.5,       // seconds of silence before the square starts to resolve
  settleRamp: 0.8,        // seconds for the springs to reach full strength
  settleSharpness: 8,     // higher = tighter landing at the end of settle time
  snapEpsilon: 0.0006,    // when everything is this close to home, snap exactly into place
  stillEpsilon: 0.00005,  // with Return off, motion below this counts as stopped

  // Syllable pulses (accents on each syllable onset).
  travelMin: 0.03,        // push distance for the quietest syllable (at scatter 1)
  travelMax: 1.8,         // push distance for the loudest (well past the square's edge)
  accent: 0.7,            // overall strength of syllable pulses next to the flow
  radiusMin: 0.08,        // pulse radius, quietest syllable (at pulse radius 1)
  radiusMax: 0.5,         // pulse radius, loudest syllable
  shareMin: 0.1,          // share of particles in the area that move, quietest syllable…
  shareMax: 1.0,          // …and loudest

  // Continuous flow (small pushes ~50× a second while you talk).
  flowTravelMin: 0.01,
  flowTravelMax: 0.4,
  flowRadiusMin: 0.05,
  flowRadiusMax: 0.26,
  flowShareMin: 0.06,     // quiet talking nudges a few particles and leaves the rest…
  flowShareMax: 0.8,      // …loud talking moves most of them
  flowWander: 0.05,       // random spray around the aim point

  // Shared shaping.
  travelCurve: 2.2,       // >1 keeps quiet talking small and lets loud words explode
  shareCurve: 1.3,        // how quickly louder talking picks up more of the particles
  weightFixed: 0.75,      // how much each particle's fixed weight decides whether it moves (rest is chance)
  angleJitter: 0.9,       // radians of random spread on each particle's push direction
  strengthJitter: 0.7,    // ± random variation in each particle's push
  edgeJitter: 0.35,       // ± random variation in each particle's distance to the edge (ragged)
  shapeWarp: 0.45,        // how far each push's outline bends away from a circle (blobs, not discs)
  swirl: 0.7,             // max radians each push twists sideways (curls instead of straight blasts)
  pulseInset: 0.85,       // aim points stay inside this fraction of the square
  breath: 0.28,           // idle "breathing" on the home screen: how far the dots dim at the low point
  seed: 0x0ec0ec,         // fixed seed → the same audio always makes the same motion
};

// Voice analysis.
export const ANALYSIS = {
  targetRate: 16000,      // audio is reduced to about this rate before analysis
  hopSec: 0.01,           // one analysis step every 10 ms
  fftSize: 512,
  pitchMin: 70,           // Hz
  pitchMax: 400,          // Hz
  yinWindowSec: 0.024,
  yinThreshold: 0.15,
  voicedMaxAperiodicity: 0.3,
  fluxBandLow: 250,       // Hz, band used to find syllable onsets
  fluxBandHigh: 4000,
  onsetHistorySec: 0.6,   // window for the adaptive onset threshold
  onsetK: 1.4,            // onset must exceed recent average × this…
  onsetDelta: 0.9,        // …plus this (mean dB rise per frequency bin)
  refractorySec: 0.08,    // no double-firing within 80 ms
  fireDelaySec: 0.06,     // wait this long after an onset to read its loudness and pitch
  flowHz: 50,             // continuous-stream pushes per second while you talk
  paceWindowSec: 2.0,     // syllables per second over this rolling window
  rangeMemorySec: 60,     // rolling percentile ranges forget after about this much speech
  rangeLowPct: 0.1,
  rangeHighPct: 0.9,
  defaultPitch: [95, 230],    // Hz, starting range before it learns your voice
  defaultPace: [2.2, 6.2],    // syllables / second
  defaultLoud: [-40, -18],    // dBFS of syllable peaks
  defaultLevel: [-50, -24],   // dBFS of moment-to-moment level (for the flow; low so soft talking registers)
  // Six bands of the voice's spectrum (Hz edges). Their balance is the "vowel color":
  // "oo" sits low, "ah" in the middle, "ee" and "s" high. Drives the sand plate's layers.
  bandEdges: [150, 400, 700, 1100, 1700, 2600, 4000],
  minPitchSpanSemis: 4,
  minPaceSpan: 1.5,
  minLoudSpanDb: 8,
  priorWeightSec: 8,          // how strongly the saved/default range holds before your voice takes over
  loudPriorOnsets: 10,        // same, for loudness (counted in syllables), so it adapts within a few seconds
  levelPriorSec: 2,           // same, for the flow's level
};

// Export.
export const EXPORT = {
  fps: 30,
  videoBitrate: 16_000_000,         // top of the 12–16 Mbps range: 1px dots are fine detail
  audioBitrates: [320_000, 256_000, 192_000], // first one the device accepts wins
  audioSampleRate: 48000,
  keyFrameSec: 2,
  targetLufs: -14,
  limiterCeilingDb: -1.5,           // sample-peak ceiling (≈ −1 dBTP)
  maxGainDb: 24,
  maxTakeSec: 600,                  // recording stops itself at 10 minutes
  tailPadSec: 0.6,                  // video runs on this long after the square settles…
  holdTailSec: 2.5,                 // …or, with Return off, holds the final shape this long
  maxTailSec: 7,                    // never adds more than this past the end of the take
  formats: [
    { id: 'vertical',   label: 'Vertical 9:16',   width: 1080, height: 1920, file: 'edge-case-vertical-9x16.mp4' },
    { id: 'horizontal', label: 'Horizontal 16:9', width: 1920, height: 1080, file: 'edge-case-horizontal-16x9.mp4' },
  ],
};

// The sand plate: grains on an invisible black plate that vibrates with your voice.
// Sand jumps off the parts that shake and collects on the lines that stay still.
export const SAND = {
  plate: 1.5,             // plate half-width (the starting square spans −1…1)
  gridRes: 112,           // resolution of the vibration map
  gravity: 2.2,           // low gravity → slow, floaty hops (square half-widths / s²)
  lockFlows: 75,          // the plate's "personality" locks after this many flow pushes (≈1.5 s of talking)
  blendSec: 0.9,          // after the lock, the pattern fades in over this long
  shimmer: 0.45,          // before the lock: uniform shaking that loosens the square
  nodeShimmer: 0.04,      // after the lock: tiny shaking everywhere, so lines stay alive
  patternSharp: 0.8,      // <1 widens the shaking areas around each line
  hopRate: 6,             // hops per second for a grain at full shake (× Flow)
  hopMin: 0.004,          // smallest hop (whisper shimmer)
  hopMax: 0.26,           // highest hop at full shake (× Scatter)
  reach: 0.16,            // furthest a grain travels toward a line in one hop
  jitter: 0.05,           // random sideways spread per hop at full shake
  bounce: 0.28,           // how much a falling grain bounces
  cMin: 1.0,              // pattern complexity at your lowest pitch…
  cMax: 4.2,              // …and highest
  plateau: 0.4,           // how strongly patterns "lock" between pitches (0 = smooth zoom)
  paceSlow: 0.9,          // seconds for the pattern to follow your voice when you talk slowly…
  paceFast: 0.15,         // …and fast
  ringSpeed: [0.8, 2.0],  // syllable ring speed, low → high pitch (half-widths / s)
  ringWidth: 0.07,
  ringAmp: 0.9,
  ringPush: 0.06,         // how far a ring throws sand outward
  ringLife: 1.6,          // seconds a ring lasts
  maxTilt: 0.72,          // radians (≈41°) the camera tilts while you talk
  tiltIn: 1.6,            // seconds to tilt in…
  tiltOut: 2.4,           // …and to return to looking straight down
  quietBeforeOut: 0.9,    // seconds of quiet before the camera starts to return
  yawSpeed: 0.09,         // radians / s of slow orbit while you talk
  camDist: 5,             // camera distance (lower = stronger perspective)
  zoomOut: 0.13,          // pull back this much at full tilt so the plate stays in frame
  shadowRes: 96,
  shadowK: 0.55,          // how quickly overlapping shadows darken
  shadowDark: 0.75,       // darkest a grain gets in shadow
  shadowOffset: [0.32, -0.5], // shadow direction per unit of height
  tailSec: 5.6,           // with Return off, the video runs this long after your last word
  forceFamily: null,      // testing only: 'square' | 'lattice' | 'ring' overrides the personality
};

// Color themes. The UI uses `css` (an "r, g, b" triplet); the dots use `ink` (0…1).
export const THEMES = {
  mono:  { label: 'B&W',   css: '255, 255, 255', ink: [1, 1, 1],     glow: 0 },
  green: { label: 'Green', css: '51, 255, 51',   ink: [0.2, 1, 0.2], glow: 0.3 }, // green phosphor monitor, with a faint glow
};

export const STORAGE_KEYS = {
  settings: 'edgecase.settings.v3', // v3: sand plate, themes, smaller square, quieter threshold
  settingsOld: 'edgecase.settings.v2',
  calibration: 'edgecase.calibration.v1',
};
