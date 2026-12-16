// ─────────────────────────────────────────────────────────────────────────────
// Edge Case · tunable constants
// Everything you might want to tweak by hand lives in this file.
// Units: "px@1080" means pixels when the frame's shorter side is 1080px
// (true for both exports), so the look is identical in preview and video.
// ─────────────────────────────────────────────────────────────────────────────

export const GRID = 100; // particles per side → 100 × 100 = 10,000

// Defaults for the settings sheet. Saved to localStorage once changed.
export const DEFAULT_SETTINGS = {
  particleSize: 2.5,    // dot diameter, px@1080
  spacing: 6.0,         // gap between dot centers, px@1080 (6 → square ≈ 55% of the short side)
  scatter: 1.0,         // how far pulses throw particles (multiplier)
  pulseRadius: 1.0,     // how much of the grid one pulse reaches (multiplier)
  springSpeaking: 0.5,  // pull back toward the square while you talk (0 = drift freely)
  settleTime: 3.0,      // seconds to slide back into the square after you stop
  noiseGate: -50,       // dBFS; anything quieter is treated as silence
  trails: false,        // subtle motion trails
  debug: false,         // live readouts + aim dot + safe-zone guides
};

// Slider definitions for the settings sheet.
export const SETTING_CONTROLS = [
  { key: 'particleSize',   label: 'Particle size',   min: 1.0, max: 5.0,  step: 0.1, unit: 'PX',  digits: 1 },
  { key: 'spacing',        label: 'Grid spacing',    min: 4.0, max: 8.0,  step: 0.1, unit: 'PX',  digits: 1 },
  { key: 'scatter',        label: 'Scatter',         min: 0.2, max: 2.5,  step: 0.05, unit: '×',  digits: 2 },
  { key: 'pulseRadius',    label: 'Pulse radius',    min: 0.3, max: 2.0,  step: 0.05, unit: '×',  digits: 2 },
  { key: 'springSpeaking', label: 'Spring while talking', min: 0, max: 1, step: 0.01, unit: '',   digits: 2 },
  { key: 'settleTime',     label: 'Settle time',     min: 1.0, max: 6.0,  step: 0.1, unit: 'S',   digits: 1 },
  { key: 'noiseGate',      label: 'Noise gate',      min: -75, max: -25,  step: 1,   unit: 'DB',  digits: 0 },
];

// Particle physics. Distances are in "square half-widths" (the square spans −1…1).
export const PHYSICS = {
  simHz: 60,              // fixed physics steps per second (same live and in export)
  drag: 3.5,              // how quickly thrown particles slow down while you talk (per second)
  springMax: 3.0,         // spring stiffness at "Spring while talking" = 1
  silenceHold: 0.5,       // seconds of silence before the square starts to resolve
  settleRamp: 0.8,        // seconds for the springs to reach full strength
  settleSharpness: 8,     // higher = tighter landing at the end of settle time
  snapEpsilon: 0.0006,    // when everything is this close to home, snap exactly into place
  travelMin: 0.03,        // push distance for the quietest word (at scatter 1)
  travelMax: 1.8,         // push distance for the loudest word (well past the square's edge)
  travelCurve: 2.2,       // >1 keeps quiet words small and lets loud words explode
  radiusMin: 0.08,        // pulse radius for the quietest word (at pulse radius 1)
  radiusMax: 0.55,        // pulse radius for the loudest word
  angleJitter: 0.9,       // radians of random spread on each particle's push direction
  strengthJitter: 0.7,    // ± fraction of random variation in each particle's push
  edgeJitter: 0.35,       // ± fraction of random variation in each pulse's edge (ragged, organic holes)
  pulseInset: 0.85,       // pulse centers stay inside this fraction of the square
  breath: 0.002,          // idle "breathing" on the home screen (fraction of the square)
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
  paceWindowSec: 2.0,     // syllables per second over this rolling window
  rangeMemorySec: 60,     // rolling percentile ranges forget after about this much speech
  rangeLowPct: 0.1,
  rangeHighPct: 0.9,
  defaultPitch: [95, 230],    // Hz, starting range before it learns your voice
  defaultPace: [2.2, 6.2],    // syllables / second
  defaultLoud: [-36, -16],    // dBFS of syllable peaks
  minPitchSpanSemis: 4,
  minPaceSpan: 1.5,
  minLoudSpanDb: 8,
  priorWeightSec: 8,          // how strongly the saved/default range holds before your voice takes over
  loudPriorOnsets: 10,        // same, for loudness (counted in syllables), so it adapts within a few seconds
};

// Export.
export const EXPORT = {
  fps: 30,
  videoBitrate: 14_000_000,         // 12–16 Mbps target for 1080p
  audioBitrates: [320_000, 256_000, 192_000], // first one the device accepts wins
  audioSampleRate: 48000,
  keyFrameSec: 2,
  targetLufs: -14,
  limiterCeilingDb: -1.5,           // sample-peak ceiling (≈ −1 dBTP)
  maxGainDb: 24,
  maxTakeSec: 600,                  // recording stops itself at 10 minutes
  tailPadSec: 0.6,                  // video runs on this long after the square settles…
  maxTailSec: 6,                    // …but never adds more than this past the end of the take
  formats: [
    { id: 'vertical',   label: 'Vertical 9:16',   width: 1080, height: 1920, file: 'edge-case-vertical-9x16.mp4' },
    { id: 'horizontal', label: 'Horizontal 16:9', width: 1920, height: 1080, file: 'edge-case-horizontal-16x9.mp4' },
  ],
};

export const STORAGE_KEYS = {
  settings: 'edgecase.settings.v1',
  calibration: 'edgecase.calibration.v1',
};
