// ─────────────────────────────────────────────────────────────────────────────
// Edge Case · tunable constants
// Everything you might want to tweak by hand lives in this file.
// Units: "px@1080" means pixels when the frame's shorter side is 1080px
// (true for both exports), so the look is identical in preview and video.
// ─────────────────────────────────────────────────────────────────────────────

export const GRID = 200; // particles per side → 200 × 200 = 40,000

// Defaults for the settings sheet. Saved to localStorage once changed.
export const DEFAULT_SETTINGS = {
  particleSize: 1.0,    // dot diameter, px@1080
  spacing: 4.0,         // distance between dot centers, px@1080 (4 → square ≈ 74% of the short side)
  scatter: 1.0,         // how far particles get thrown (multiplier)
  pulseRadius: 1.0,     // how much of the grid each push reaches (multiplier)
  flow: 1.0,            // strength of the continuous stream while you talk (0 = syllable pulses only)
  springSpeaking: 0.5,  // pull back toward the square while you talk (0 = drift freely)
  settleTime: 3.0,      // seconds to slide back into the square after you stop
  noiseGate: -50,       // dBFS; anything quieter is treated as silence
  returnToSquare: true, // off = never return: every take leaves its own shape (generative art)
  trails: false,        // subtle motion trails
  debug: false,         // live readouts + aim dot + safe-zone guides
};

// Slider definitions for the settings sheet. `needsReturn` sliders dim when Return is off.
export const SETTING_CONTROLS = [
  // Size and spacing are whole pixels so the grid stays perfectly even.
  { key: 'particleSize',   label: 'Particle size',   min: 1,   max: 4,    step: 1,    unit: 'PX', digits: 0 },
  { key: 'spacing',        label: 'Grid spacing',    min: 2,   max: 6,    step: 1,    unit: 'PX', digits: 0 },
  { key: 'scatter',        label: 'Scatter',         min: 0.2, max: 2.5,  step: 0.05, unit: '×',  digits: 2 },
  { key: 'pulseRadius',    label: 'Pulse radius',    min: 0.3, max: 2.0,  step: 0.05, unit: '×',  digits: 2 },
  { key: 'flow',           label: 'Flow',            min: 0,   max: 2.0,  step: 0.05, unit: '×',  digits: 2 },
  { key: 'springSpeaking', label: 'Spring while talking', min: 0, max: 1, step: 0.01, unit: '',   digits: 2, needsReturn: true },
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
  defaultLoud: [-36, -16],    // dBFS of syllable peaks
  defaultLevel: [-44, -22],   // dBFS of moment-to-moment level (for the flow)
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
  maxTailSec: 6,                    // never adds more than this past the end of the take
  formats: [
    { id: 'vertical',   label: 'Vertical 9:16',   width: 1080, height: 1920, file: 'edge-case-vertical-9x16.mp4' },
    { id: 'horizontal', label: 'Horizontal 16:9', width: 1920, height: 1080, file: 'edge-case-horizontal-16x9.mp4' },
  ],
};

export const STORAGE_KEYS = {
  settings: 'edgecase.settings.v2', // v2: new defaults for the 200 × 200 grid
  calibration: 'edgecase.calibration.v1',
};
