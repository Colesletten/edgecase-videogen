// Quick check of the voice analysis outside the browser.
// Usage: node tools/test-analyzer.mjs file1.wav [file2.wav …]   (16-bit PCM WAV)
// With no files it runs synthetic checks (known pitch and syllable rate).

import { readFileSync } from 'node:fs';
import { analyzeTake, VoiceAnalyzer } from '../js/analyzer.js';

function readWav(path) {
  const b = readFileSync(path);
  let p = 12, fmt = null, data = null;
  while (p < b.length) {
    const id = b.toString('ascii', p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    if (id === 'data') data = b.subarray(p + 8, p + 8 + size);
    p += 8 + size + (size & 1);
  }
  if (!fmt || fmt.bits !== 16) throw new Error('need 16-bit PCM WAV');
  const n = data.length / 2 / fmt.ch;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < fmt.ch; c++) s += data.readInt16LE((i * fmt.ch + c) * 2) / 32768;
    out[i] = s / fmt.ch;
  }
  return { samples: out, sr: fmt.sr };
}

const pct = (arr, p) => { const s = arr.slice().sort((a, b) => a - b); return s[Math.floor(p * (s.length - 1))]; };

async function report(name, samples, sr) {
  const res = await analyzeTake(samples, sr, { gateDb: -50 });
  const dur = samples.length / sr;
  const activeSec = res.active.reduce((a, b) => a + b, 0) * res.hopSec;
  const on = res.events.filter((e) => e.kind === 'onset');
  const flow = res.events.filter((e) => e.kind === 'flow');
  const f = (v, d = 2) => v.toFixed(d);
  console.log(`\n${name}: ${f(dur)}s, speaking ${f(activeSec)}s, ${on.length} onsets → ${f(on.length / Math.max(0.1, activeSec))} /s, ${flow.length} flow pushes → ${f(flow.length / Math.max(0.1, activeSec))} /s`);
  if (on.length) {
    const xs = on.map((e) => e.x), ys = on.map((e) => e.y), vs = on.map((e) => e.vol), ps = on.map((e) => e.pitch), pa = on.map((e) => e.pace);
    console.log(`  pitch Hz  p10 ${f(pct(ps, 0.1), 0)}  p50 ${f(pct(ps, 0.5), 0)}  p90 ${f(pct(ps, 0.9), 0)}`);
    console.log(`  pace /s   p10 ${f(pct(pa, 0.1))}  p50 ${f(pct(pa, 0.5))}  p90 ${f(pct(pa, 0.9))}`);
    console.log(`  x  p10 ${f(pct(xs, 0.1))} p50 ${f(pct(xs, 0.5))} p90 ${f(pct(xs, 0.9))} | y  p10 ${f(pct(ys, 0.1))} p50 ${f(pct(ys, 0.5))} p90 ${f(pct(ys, 0.9))} | vol p10 ${f(pct(vs, 0.1))} p90 ${f(pct(vs, 0.9))}`);
  }
  return res;
}

function synth(sr, { f0, sylRate, seconds, noiseDb = -70 }) {
  const n = Math.floor(sr * seconds);
  const out = new Float32Array(n);
  const sylLen = 1 / sylRate;
  let phase = 0;
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const noiseAmp = Math.pow(10, noiseDb / 20);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const k = Math.floor(t / sylLen);
    const u = (t - k * sylLen) / sylLen; // 0..1 inside a syllable
    const env = u < 0.65 ? Math.min(1, (u * sylLen) / 0.02) * Math.sqrt(1 - u / 0.65) : 0; // quick attack, fade, short gap
    phase += (2 * Math.PI * f0) / sr;
    // a few harmonics so it's speech-like
    const v = Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase) + 0.2 * Math.sin(4 * phase);
    out[i] = 0.12 * env * v + noiseAmp * rnd();
  }
  return out;
}

const files = process.argv.slice(2);
if (files.length) {
  for (const path of files) {
    const { samples, sr } = readWav(path);
    await report(path.split('/').pop(), samples, sr);
  }
} else {
  const sr = 48000;
  for (const [f0, rate] of [[110, 3], [150, 5], [220, 4], [300, 5]]) {
    const s = synth(sr, { f0, sylRate: rate, seconds: 6 });
    const res = await report(`synthetic f0=${f0}Hz, ${rate} syllables/s`, s, sr);
    const ok = Math.abs(res.events.filter((e) => e.kind === 'onset').length / 6 - rate) < rate * 0.25;
    const pitchOk = res.events.filter((e) => e.kind === 'onset').every((e) => Math.abs(e.pitch - f0) / f0 < 0.06);
    console.log(`  ${ok ? 'PASS' : 'FAIL'} onset rate · ${pitchOk ? 'PASS' : 'FAIL'} pitch`);
  }
  // Chunking must not change results.
  const s = synth(sr, { f0: 180, sylRate: 4, seconds: 4 });
  const a = [], b = [];
  const an1 = new VoiceAnalyzer(sr), an2 = new VoiceAnalyzer(sr);
  an1.push(s, (e) => a.push(e));
  for (let i = 0; i < s.length; i += 128) an2.push(s.subarray(i, i + 128), (e) => b.push(e));
  console.log(`\nchunking invariance: ${JSON.stringify(a) === JSON.stringify(b) ? 'PASS' : 'FAIL'} (${a.length} events)`);
}
