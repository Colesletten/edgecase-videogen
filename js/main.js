// Edge Case · app controller
// Modes: idle (no audio yet) → live (mic on, field reacts) → recording →
// rendering (export sheet) → share (share sheet) → back to live.

import { DEFAULT_SETTINGS, SETTING_CONTROLS, PHYSICS, EXPORT, STORAGE_KEYS, GRID, THEMES } from './config.js';
import { makeEngine } from './engines.js';
import { FieldRenderer, squareLayout } from './renderer.js';
import { VoiceAnalyzer } from './analyzer.js';
import { MicInput, decodeFile } from './audio-input.js';
import { exportTake, ExportCancelled } from './exporter.js';

const $ = (s) => document.querySelector(s);

// ── Settings ─────────────────────────────────────────────────────────────────
function load(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; }
}
// v3 brought new defaults (smaller square, quieter threshold, sand plate); older
// saved settings carry over everything else.
function loadSettings() {
  const now = load(STORAGE_KEYS.settings, null);
  if (now) return { ...DEFAULT_SETTINGS, ...now };
  const old = load(STORAGE_KEYS.settingsOld, {});
  const { spacing, noiseGate, ...keep } = old;
  return { ...DEFAULT_SETTINGS, ...keep };
}
const settings = loadSettings();
if (!THEMES[settings.theme]) settings.theme = 'mono';
let calibration = load(STORAGE_KEYS.calibration, null);
const saveSettings = () => localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));

// ── State ────────────────────────────────────────────────────────────────────
let mode = 'idle';
function setMode(m) {
  mode = m;
  document.body.className = document.body.className.replace(/\bmode-\S+/g, '').trim() + ' mode-' + m;
  const status = { idle: 'Idle', live: mic.running ? 'Listening' : 'Mic off', recording: 'Recording', rendering: 'Rendering', share: 'Ready' }[m];
  $('#status-text').textContent = status;
  $('#btn-record').setAttribute('aria-label', m === 'recording' ? 'Stop' : 'Record');
}

// ── Engine + renderer ────────────────────────────────────────────────────────
const canvas = $('#field');
let field = makeEngine(settings.style); // the particle engine for the current style
let renderer;
try {
  renderer = new FieldRenderer(canvas, field.count);
} catch (e) {
  document.body.innerHTML = '<p style="padding:40px;font-family:ui-monospace,monospace;color:#fff">This browser can’t run WebGL.</p>';
  throw e;
}
let view = { w: innerWidth, h: innerHeight, dpr: 1 };
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  view = { w: innerWidth, h: innerHeight, dpr };
  renderer.resize(Math.round(view.w * dpr), Math.round(view.h * dpr));
  layoutSafeZone();
}
addEventListener('resize', resize);
resize();

// ── Audio ────────────────────────────────────────────────────────────────────
let analyzer = null;
let lastSamplesAt = 0;
let rangesAtRecordStart = null;
const mic = new MicInput((samples) => {
  lastSamplesAt = performance.now();
  if (analyzer) analyzer.push(samples, onVoiceEvent, null);
  if (mode === 'recording' && mic.recorded / mic.sampleRate >= EXPORT.maxTakeSec) stopRecording();
});
mic.onEnded = () => { toast('Mic stopped · tap to restart'); setMode('live'); };

// Each push from the voice: 'onset' (a syllable accent) or 'flow' (the continuous stream).
function onVoiceEvent(ev) {
  if (mode === 'rendering' || mode === 'share') return;
  firePulse(ev.x, ev.y, ev.vol, ev.kind, ev);
}
function firePulse(x01, y01, vol, kind = 'onset', extra = {}) {
  field.event({ kind, x: x01, y: y01, vol, ...extra }, settings);
  if (settings.debug && kind === 'onset') { const a = $('#aim'); a.classList.remove('flash'); void a.offsetWidth; a.classList.add('flash'); }
}

async function startAudio() {
  if (mic.running) return true;
  try {
    await mic.start();
    if (!analyzer || analyzer.sr !== mic.sampleRate) {
      analyzer = new VoiceAnalyzer(mic.sampleRate, { gateDb: settings.noiseGate, calibration });
    }
    if (mode === 'idle') setMode('live'); else setMode(mode);
    hint('Talk · tap the field to test', 3500);
    return true;
  } catch (err) {
    console.error(err);
    const blocked = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    toast(blocked ? 'Mic blocked · allow it in Settings' : 'Couldn’t start the mic');
    hint('Mic off · use Memo for a voice file', 0);
    if (mode === 'idle') setMode('live');
    return false;
  }
}

function speakingNow() {
  if (!analyzer || performance.now() - lastSamplesAt > 250) return false;
  return analyzer.time - analyzer.lastActiveT < 0.03;
}

// ── Wake lock ────────────────────────────────────────────────────────────────
let wakeLock = null;
let wantAwake = false;
async function keepAwake(on) {
  wantAwake = on;
  try {
    if (on && navigator.wakeLock && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* not supported */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (wantAwake) keepAwake(true);
    mic.resume();
  }
});

// ── Recording ────────────────────────────────────────────────────────────────
let recordStartedAt = 0;
async function startRecording() {
  if (!(await startAudio())) return;
  rangesAtRecordStart = analyzer.snapshotRanges();
  // Every take starts from a clean square and a fresh listener (with the same
  // learned voice ranges), so the preview hears exactly what the export hears.
  analyzer = new VoiceAnalyzer(mic.sampleRate, { gateDb: settings.noiseGate, calibration, ranges: rangesAtRecordStart });
  field.reset();
  renderer.clear();
  mic.startRecording();
  recordStartedAt = performance.now();
  setMode('recording');
  keepAwake(true);
}

function stopRecording() {
  if (mode !== 'recording') return;
  const take = mic.stopRecording();
  if (take.samples.length / take.sampleRate < 1) {
    keepAwake(false);
    setMode('live');
    toast('Too short · hold Record a little longer');
    return;
  }
  runExport(take, { gateDb: settings.noiseGate, calibration, ranges: rangesAtRecordStart });
}

$('#btn-record').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (mode === 'recording') stopRecording();
  else if (mode === 'live' || mode === 'idle') startRecording();
});

// ── Voice memo import ────────────────────────────────────────────────────────
$('#btn-import').addEventListener('click', () => { if (mode === 'live' || mode === 'idle') $('#file').click(); });
$('#file').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    toast('Reading ' + file.name);
    const take = await decodeFile(file, mic.ctx);
    let { samples } = take;
    const max = EXPORT.maxTakeSec * take.sampleRate;
    if (samples.length > max) { samples = samples.subarray(0, max); toast('Using the first 10 minutes'); }
    runExport({ samples, sampleRate: take.sampleRate }, { gateDb: settings.noiseGate, calibration });
  } catch (err) {
    console.error(err);
    toast('Couldn’t read that file');
  }
});

// ── Export ───────────────────────────────────────────────────────────────────
let exportAbort = null;
let lastResult = null;
async function runExport(take, analysisOpts) {
  setMode('rendering');
  openSheet('export');
  setProgress(0, 'Listening back');
  keepAwake(true);
  exportAbort = new AbortController();
  try {
    const result = await exportTake(take, {
      settings: { ...settings },
      analysisOpts,
      signal: exportAbort.signal,
      onProgress: ({ stage, p, format }) => {
        const label = stage === 'analyze' ? 'Listening back'
          : stage === 'master' ? 'Mastering audio'
          : stage === 'finalize' ? 'Finishing'
          : stage === 'done' ? 'Done'
          : format ? format.label : 'Rendering';
        setProgress(p, label);
      },
    });
    lastResult = result;
    showShare(result);
  } catch (err) {
    closeSheets();
    setMode('live');
    if (err instanceof ExportCancelled) toast('Cancelled');
    else { console.error(err); toast('Export failed · ' + (err.message || 'unknown error')); }
  } finally {
    keepAwake(false);
    exportAbort = null;
  }
}
$('#btn-cancel').addEventListener('click', () => exportAbort && exportAbort.abort());

const DOTS = 32;
const dotbar = $('#dotbar');
dotbar.innerHTML = '<i></i>'.repeat(DOTS);
function setProgress(p, label) {
  const on = Math.round(p * DOTS);
  dotbar.querySelectorAll('i').forEach((d, i) => {
    d.classList.toggle('on', i < on);
    d.classList.toggle('edge', i === on - 1 && p < 1);
  });
  dotbar.setAttribute('aria-valuenow', String(Math.round(p * 100)));
  $('#export-pct').textContent = Math.floor(p * 100) + '%';
  if (label) $('#export-stage').textContent = label;
}

// Loader: a small dot grid that scatters and resolves.
(function buildLoader() {
  const el = $('#loader');
  let html = '';
  for (let j = 0; j < 7; j++) for (let i = 0; i < 7; i++) {
    const cx = i - 3, cy = j - 3;
    const a = Math.atan2(cy, cx) + (Math.sin(i * 7.1 + j * 3.3) * 0.6);
    const r = 4 + Math.hypot(cx, cy) * 3 + (Math.cos(i * 2.7 + j * 5.9) + 1) * 3;
    const dx = (Math.cos(a) * r).toFixed(1), dy = (Math.sin(a) * r).toFixed(1);
    const d = (Math.hypot(cx, cy) * 0.06).toFixed(2);
    html += `<i style="--dx:${dx}px;--dy:${dy}px;--d:${d}s"></i>`;
  }
  el.innerHTML = html;
})();

// ── Share ────────────────────────────────────────────────────────────────────
let objectUrls = [];
const fmtBytes = (b) => (b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : Math.max(0.1, b / 1e6).toFixed(1) + ' MB');
const fmtTime = (s) => { s = Math.round(s); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };

function showShare(result) {
  objectUrls.forEach((u) => URL.revokeObjectURL(u));
  objectUrls = [];
  const clips = $('#clips');
  clips.innerHTML = '';
  for (const r of result.files) {
    const url = URL.createObjectURL(r.file);
    objectUrls.push(url);
    const row = document.createElement('div');
    row.className = 'clip';
    const vertical = r.height > r.width;
    row.innerHTML = `
      <div class="clip-thumb"><video class="${vertical ? 'v' : 'h'}" src="${url}" muted loop playsinline autoplay preload="metadata"></video></div>
      <div class="clip-info">
        <div class="label">${r.label}</div>
        <div class="small dim num">${r.width}×${r.height} · ${fmtTime(r.duration)}<br>${fmtBytes(r.file.size)} · ${r.file.name.split('.').pop().toUpperCase()}</div>
        <div class="clip-actions"><button class="pill glass label" data-share>Share</button></div>
      </div>`;
    row.querySelector('[data-share]').addEventListener('click', () => shareFiles([r.file]));
    clips.appendChild(row);
  }
  const d = result.files[0] ? result.files[0].duration : 0;
  $('#share-meta').textContent = fmtTime(d) + (result.lufs != null ? ' · −14 LUFS' : '') + (result.realtime ? ' · real-time' : '');
  setMode('share');
  openSheet('share');
}

async function shareFiles(files) {
  const data = { files };
  if (navigator.canShare && navigator.canShare(data)) {
    try {
      await navigator.share(data);
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('share failed, downloading instead', err);
    }
  }
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }
}
$('#btn-share-both').addEventListener('click', () => lastResult && shareFiles(lastResult.files.map((r) => r.file)));
$('#btn-new-take').addEventListener('click', () => { closeSheets(); setMode('live'); });

// ── Sheets ───────────────────────────────────────────────────────────────────
const sheets = { settings: $('#sheet-settings'), export: $('#sheet-export'), share: $('#sheet-share') };
let openName = null;
function openSheet(name) {
  for (const [k, el] of Object.entries(sheets)) {
    el.classList.toggle('open', k === name);
    el.setAttribute('aria-hidden', k === name ? 'false' : 'true');
  }
  openName = name;
  $('#scrim').classList.toggle('on', true);
  document.body.classList.add('sheet-open');
}
function closeSheets() {
  for (const el of Object.values(sheets)) { el.classList.remove('open'); el.setAttribute('aria-hidden', 'true'); el.style.transform = ''; }
  openName = null;
  $('#scrim').classList.remove('on');
  document.body.classList.remove('sheet-open');
}
// Tapping outside or dragging the handle down closes sheets that can be closed.
const closable = () => openName === 'settings' || openName === 'share';
function dismiss() {
  if (!closable()) return;
  if (openName === 'share') setMode('live');
  closeSheets();
}
$('#scrim').addEventListener('click', dismiss);
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', dismiss));
for (const el of Object.values(sheets)) {
  const handle = el.querySelector('.handle');
  let startY = null, dy = 0;
  handle.addEventListener('pointerdown', (e) => {
    if (!closable()) return;
    startY = e.clientY; dy = 0;
    el.classList.add('dragging');
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (startY === null) return;
    dy = Math.max(0, e.clientY - startY);
    el.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (startY === null) return;
    startY = null;
    el.classList.remove('dragging');
    el.style.transform = '';
    if (dy > 70) dismiss();
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

// ── Settings sheet ───────────────────────────────────────────────────────────
const controls = $('#controls');
function fmtVal(c, v) { return Number(v).toFixed(c.digits) + (c.unit ? ' ' + c.unit : ''); }
function buildControls() {
  controls.innerHTML = '';
  for (const c of SETTING_CONTROLS) {
    const wrap = document.createElement('label');
    wrap.className = 'ctrl';
    wrap.innerHTML = `<div class="ctrl-top"><span class="label">${c.label}</span><span class="ctrl-val num"></span></div>
      <input type="range" min="${c.min}" max="${c.max}" step="${c.step}">`;
    const input = wrap.querySelector('input');
    const val = wrap.querySelector('.ctrl-val');
    const sync = () => {
      input.value = settings[c.key];
      val.textContent = fmtVal(c, settings[c.key]);
      input.style.setProperty('--p', ((settings[c.key] - c.min) / (c.max - c.min)) * 100 + '%');
    };
    input.addEventListener('input', () => {
      settings[c.key] = Number(input.value);
      sync();
      saveSettings();
      if (c.key === 'noiseGate' && analyzer) analyzer.gateDb = settings.noiseGate;
      if (c.key === 'spacing' || c.key === 'particleSize') { renderer.clear(); layoutSafeZone(); }
    });
    sync();
    wrap._sync = sync;
    wrap._needsReturn = !!c.needsReturn;
    wrap._styles = c.styles || null;
    controls.appendChild(wrap);
  }
}
buildControls();

function setSwitch(el, on) { el.setAttribute('aria-checked', on ? 'true' : 'false'); }
const tTrails = $('#t-trails'), tDebug = $('#t-debug'), tReturn = $('#t-return');
function syncReturn() {
  const on = settings.returnToSquare !== false;
  setSwitch(tReturn, on);
  $('#return-sub').textContent = on ? 'On · settles after you stop' : 'Off · every take leaves its own shape';
  // Dim sliders that don't apply right now.
  controls.querySelectorAll('.ctrl').forEach((w) => w.classList.toggle('off',
    (!on && w._needsReturn) || (w._styles && !w._styles.includes(settings.style))));
}

// Style (scatter / sand plate) and color (black & white / green phosphor).
const segStyle = $('#seg-style'), segTheme = $('#seg-theme');
function setSeg(el, v) { el.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', b.dataset.v === v ? 'true' : 'false')); }
function applyStyle(style) {
  if (field.style !== style) { field = makeEngine(style); renderer.clear(); }
  settings.style = style;
  setSeg(segStyle, style);
  syncReturn();
  saveSettings();
}
function applyTheme(theme) {
  settings.theme = THEMES[theme] ? theme : 'mono';
  setSeg(segTheme, settings.theme);
  document.documentElement.classList.toggle('theme-green', settings.theme === 'green');
  renderer.clear();
  saveSettings();
}
segStyle.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && (mode === 'live' || mode === 'idle')) applyStyle(b.dataset.v); });
segTheme.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) applyTheme(b.dataset.v); });
tReturn.addEventListener('click', () => {
  settings.returnToSquare = settings.returnToSquare === false;
  syncReturn();
  saveSettings();
});
applyStyle(settings.style);
applyTheme(settings.theme);
tTrails.addEventListener('click', () => { settings.trails = !settings.trails; setSwitch(tTrails, settings.trails); renderer.clear(); saveSettings(); });
tDebug.addEventListener('click', () => toggleDebug());
function toggleDebug(force) {
  settings.debug = force ?? !settings.debug;
  setSwitch(tDebug, settings.debug);
  $('#debug').hidden = !settings.debug;
  $('#aim').hidden = !settings.debug;
  $('#safe').hidden = !settings.debug;
  layoutSafeZone();
  saveSettings();
}
setSwitch(tTrails, settings.trails);
toggleDebug(settings.debug);

function calibText() {
  if (!calibration) return 'Default range · learns as you talk';
  return `${Math.round(calibration.pitch[0])}–${Math.round(calibration.pitch[1])} Hz · ${calibration.pace[0].toFixed(1)}–${calibration.pace[1].toFixed(1)} syl/s`;
}
$('#calib-text').textContent = calibText();

$('#btn-settings').addEventListener('click', () => { if (mode === 'live' || mode === 'idle') openSheet('settings'); });
$('#btn-reset-square').addEventListener('click', () => field.recall());
$('#btn-defaults').addEventListener('click', () => {
  const keepDebug = settings.debug;
  Object.assign(settings, DEFAULT_SETTINGS, { debug: keepDebug, style: settings.style, theme: settings.theme });
  controls.querySelectorAll('.ctrl').forEach((w) => w._sync());
  setSwitch(tTrails, settings.trails);
  syncReturn();
  if (analyzer) analyzer.gateDb = settings.noiseGate;
  renderer.clear();
  layoutSafeZone();
  saveSettings();
});

// ── Calibration ──────────────────────────────────────────────────────────────
const CAL_SEC = 10;
const CAL_DOTS = 40;
let calTimer = null;
(function buildRing() {
  const ring = $('#calib-ring');
  for (let i = 0; i < CAL_DOTS; i++) {
    const a = (i / CAL_DOTS) * Math.PI * 2 - Math.PI / 2;
    const d = document.createElement('i');
    d.style.transform = `translate(${Math.cos(a) * 56}px, ${Math.sin(a) * 56}px)`;
    ring.appendChild(d);
  }
})();
async function calibrate() {
  if (calTimer || !(mode === 'live' || mode === 'idle')) return;
  closeSheets();
  if (!(await startAudio())) return;
  const el = $('#calibrate');
  el.hidden = false;
  analyzer.beginCalibration();
  const t0 = performance.now();
  const dots = el.querySelectorAll('.calib-ring i');
  calTimer = setInterval(() => {
    const t = (performance.now() - t0) / 1000;
    $('#calib-count').textContent = String(Math.max(0, Math.ceil(CAL_SEC - t)));
    const on = Math.floor((t / CAL_SEC) * CAL_DOTS);
    dots.forEach((d, i) => d.classList.toggle('on', i < on));
    if (t >= CAL_SEC) finishCalibration(true);
  }, 100);
}
function finishCalibration(done) {
  clearInterval(calTimer);
  calTimer = null;
  $('#calibrate').hidden = true;
  const result = analyzer ? analyzer.endCalibration() : null;
  if (!done) return;
  if (!result) { toast('Didn’t hear enough · try again'); return; }
  calibration = result;
  localStorage.setItem(STORAGE_KEYS.calibration, JSON.stringify(calibration));
  analyzer.setCalibration(calibration);
  $('#calib-text').textContent = calibText();
  toast('Saved · ' + calibText());
}
$('#btn-calibrate').addEventListener('click', calibrate);
$('#btn-calib-cancel').addEventListener('click', () => finishCalibration(false));

// ── Touch: first tap starts audio; later taps fire a test pulse ─────────────
function screenToSquare(px, py) {
  const L = squareLayout(view.w, view.h, settings, view.dpr);
  return { x: (px - L.cx) / L.half, y: -(py - L.cy) / L.half };
}
canvas.addEventListener('pointerdown', async (e) => {
  if (openName) return;
  if (mode === 'idle') { startAudio(); }
  if (mode === 'idle' || mode === 'live') {
    const p = screenToSquare(e.clientX, e.clientY);
    field.tap(p.x, p.y, settings);
  }
});
$('#hint').addEventListener('click', () => { if (mode === 'idle') startAudio(); });

// ── Keyboard (Mac) ───────────────────────────────────────────────────────────
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === ' ') {
    e.preventDefault();
    if (mode === 'recording') stopRecording();
    else if ((mode === 'live' || mode === 'idle') && !openName) startRecording();
  } else if (k === 'escape') dismiss();
  else if (k === 'h') document.body.classList.toggle('ui-hidden');
  else if (k === 'r') field.recall();
  else if (k === 'c') calibrate();
  else if (k === 'd') toggleDebug();
  else if (k === 's' && (mode === 'live' || mode === 'idle')) applyStyle(settings.style === 'sand' ? 'scatter' : 'sand');
  else if (k === 'g') applyTheme(settings.theme === 'green' ? 'mono' : 'green');
});

// ── Small UI helpers ─────────────────────────────────────────────────────────
let toastTimer = null;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
let hintTimer = null;
function hint(msg, ms) {
  const h = $('#hint');
  h.textContent = msg;
  h.classList.remove('gone');
  clearTimeout(hintTimer);
  if (ms) hintTimer = setTimeout(() => h.classList.add('gone'), ms);
}

function layoutSafeZone() {
  // Outline of the 9:16 export frame around the square, with the areas that
  // Instagram Reels / Shorts cover (top 15%, bottom 20%).
  const L = squareLayout(view.w, view.h, settings, view.dpr);
  const exportStep = Math.max(1, Math.round(settings.spacing)); // spacing in the 1080-wide video
  const frameW = (L.half * 2 * 1080) / ((GRID - 1) * exportStep);
  const frameH = (frameW * 16) / 9;
  const f = document.querySelector('.safe-frame');
  f.style.left = L.cx - frameW / 2 + 'px';
  f.style.top = L.cy - frameH / 2 + 'px';
  f.style.width = frameW + 'px';
  f.style.height = frameH + 'px';
}

// ── Main loop ────────────────────────────────────────────────────────────────
let last = performance.now();
let acc = 0;
let breath = 1;
const BREATH_SEC = 4.5; // one slow in-and-out
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  acc += dt;
  const step = 1 / PHYSICS.simHz;
  const speaking = speakingNow();
  let n = 0;
  while (acc >= step && n < 6) { field.step(step, speaking, settings); acc -= step; n++; }
  if (n === 6) acc = 0;

  // Breathe (a slow brightness pulse; the grid itself never moves) only when idle
  // at rest — never while recording, so the preview matches the video.
  const wantBreath = (mode === 'idle' || mode === 'live' || mode === 'share') && field.settled ? 1 : 0;
  breath += (wantBreath - breath) * Math.min(1, dt * 1.5);
  const wave = 0.5 - 0.5 * Math.cos((now / 1000) * ((Math.PI * 2) / BREATH_SEC));
  renderer.draw(field, settings, { alpha: 1 - breath * PHYSICS.breath * wave, trails: settings.trails, ink: THEMES[settings.theme].ink, glow: THEMES[settings.theme].glow });

  if (mode === 'recording') $('#timer-text').textContent = fmtTime(mic.recorded / mic.sampleRate);
  if (settings.debug) updateDebug();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function updateDebug() {
  const aim = $('#aim');
  aim.style.visibility = analyzer ? 'visible' : 'hidden';
  if (!analyzer) return;
  const s = analyzer.state;
  $('#d-pitch').textContent = s.pitch ? Math.round(s.pitch) + ' Hz' : '—';
  $('#d-pace').textContent = s.pace ? s.pace.toFixed(1) + ' /s' : '—';
  $('#d-vol').textContent = (s.db > -99 ? s.db.toFixed(0) : '−∞') + ' dB';
  $('#d-voice').textContent = s.active ? '● on' : '○ gate';
  const r = analyzer.ranges();
  $('#d-prange').textContent = `${Math.round(r.pitch[0])}–${Math.round(r.pitch[1])} Hz`;
  $('#d-rrange').textContent = `${r.pace[0].toFixed(1)}–${r.pace[1].toFixed(1)}`;
  const L = squareLayout(view.w, view.h, settings, view.dpr);
  const k = PHYSICS.pulseInset;
  aim.style.left = L.cx + (s.x * 2 - 1) * k * L.half + 'px';
  aim.style.top = L.cy - (s.y * 2 - 1) * k * L.half + 'px';
}

// ── Start ────────────────────────────────────────────────────────────────────
setMode('idle');
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// For testing from the console.
window.edgecase = { get field() { return field; }, settings, exportTake, get analyzer() { return analyzer; }, runExport, firePulse };
