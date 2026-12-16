// Offline export: one take in, two finished MP4s out (9:16 and 16:9).
//
// 1. Re-analyze the raw take (same code as live) → pushes + speaking timeline.
// 2. Master the audio: 48 kHz, −14 LUFS, gentle limiter.
// 3. Replay the deterministic simulation at a fixed 30 fps for each format,
//    render each frame with WebGL, encode H.264 + AAC with WebCodecs, and mux
//    to MP4 with the metadata at the front (fast start).

import { EXPORT, PHYSICS, GRID } from './config.js';
import { Field } from './field.js';
import { FieldRenderer } from './renderer.js';
import { analyzeTake } from './analyzer.js';
import { resample, masterVoice } from './loudness.js';
import { opfsSupported, OpfsFile, clearExports } from './storage.js';

export class ExportCancelled extends Error {}

const tick = () => new Promise((r) => setTimeout(r, 0));

// Builds a "speaking at time t?" lookup from the per-hop activity flags.
function speakingLookup(analysis) {
  const { active, hopSec, t0 } = analysis;
  return (t) => {
    const i = Math.floor((t - t0) / hopSec);
    return i >= 0 && i < active.length && active[i] === 1;
  };
}

// Replays the take through a fresh Field. Call advance(t) once per frame.
function makeReplay(analysis, settings) {
  const field = new Field();
  const speaking = speakingLookup(analysis);
  const events = analysis.events;
  const P = PHYSICS;
  const dt = 1 / P.simHz;
  let simT = 0;
  let next = 0;
  return {
    field,
    advance(t) {
      while (simT + dt <= t + 1e-9) {
        simT += dt;
        while (next < events.length && events[next].t <= simT) {
          const e = events[next++];
          field.pulse((e.x * 2 - 1) * P.pulseInset, (e.y * 2 - 1) * P.pulseInset, e.vol, settings, e.kind);
        }
        field.step(dt, speaking(simT), settings);
      }
    },
  };
}

function makeAudioBuffer(samples, start, end) {
  const len = end - start;
  const buf = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate: EXPORT.audioSampleRate });
  const part = samples.subarray(start, end);
  buf.copyToChannel(part, 0);
  buf.copyToChannel(part, 1);
  return buf;
}

export async function exportTake(take, { settings, analysisOpts, onProgress, signal }) {
  const check = () => { if (signal && signal.aborted) throw new ExportCancelled('cancelled'); };
  const report = (stage, p, extra = {}) => onProgress && onProgress({ stage, p, ...extra });
  const duration = take.samples.length / take.sampleRate;
  if (duration < 0.5) throw new Error('That take is too short.');

  // Steps 1–2 count as the first 5% of the bar.
  report('analyze', 0);
  const analysis = await analyzeTake(take.samples, take.sampleRate, analysisOpts, (p) => report('analyze', p * 0.03));
  check();
  report('master', 0.03);
  const a48 = await resample(take.samples, take.sampleRate, EXPORT.audioSampleRate);
  const mastered = masterVoice(a48);
  check();
  report('master', 0.05, { lufs: mastered.inputLufs, gainDb: mastered.gainDb });

  // Let the video run on (in silence) until the square has settled after your
  // last word — or, with Return off, hold the finished shape for a moment.
  const lastIdx = analysis.active.lastIndexOf(1);
  const lastSpeech = lastIdx >= 0 ? analysis.t0 + lastIdx * analysis.hopSec : 0;
  const settledAt = settings.returnToSquare === false
    ? lastSpeech + EXPORT.holdTailSec
    : lastSpeech + PHYSICS.silenceHold + PHYSICS.settleRamp + settings.settleTime + EXPORT.tailPadSec;
  const videoDuration = Math.max(duration, Math.min(duration + EXPORT.maxTailSec, settledAt));
  let audioOut = mastered.samples;
  const outLen = Math.round(videoDuration * EXPORT.audioSampleRate);
  if (outLen > audioOut.length) {
    const padded = new Float32Array(outLen);
    padded.set(audioOut);
    audioOut = padded;
  }

  const MB = await import('mediabunny');
  const fullHD = { width: 1920, height: 1080 };
  const videoQuality = new MB.Quality({ bitrate: EXPORT.videoBitrate, bitrateMode: 'variable' });
  const canVideo = typeof VideoEncoder !== 'undefined' && (await MB.canEncodeVideo('avc', { ...fullHD, quality: videoQuality }));
  if (!canVideo) {
    return exportRealtime(take, audioOut, analysis, { settings, onProgress, signal, duration: videoDuration });
  }

  // Audio: the device's AAC encoder if it has one, otherwise a bundled encoder.
  let audioQuality = null;
  for (const br of EXPORT.audioBitrates) {
    const q = new MB.Quality({ bitrate: br });
    if (await MB.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: EXPORT.audioSampleRate, quality: q })) { audioQuality = q; break; }
  }
  if (!audioQuality) {
    const { registerAacEncoder } = await import('../vendor/mediabunny-aac-encoder.min.mjs');
    registerAacEncoder();
    audioQuality = new MB.Quality({ bitrate: 256_000 });
  }

  await clearExports();
  const useDisk = await opfsSupported();
  const results = [];
  const formats = EXPORT.formats;
  const fps = EXPORT.fps;
  const frames = Math.max(1, Math.round(videoDuration * fps));
  const perFormat = 0.95 / formats.length;

  for (let fi = 0; fi < formats.length; fi++) {
    const fmt = formats[fi];
    const base = 0.05 + fi * perFormat;
    report('render', base, { format: fmt });

    // Where the file goes: on-device storage if possible, memory otherwise.
    let disk = null;
    let target;
    if (useDisk) {
      try {
        disk = new OpfsFile(fmt.file);
        await disk.open();
        target = new MB.StreamTarget(disk.writable(), { chunked: true, chunkSize: 8 * 1024 * 1024 });
      } catch {
        disk = null;
      }
    }
    if (!target) target = new MB.BufferTarget();

    const output = new MB.Output({
      format: new MB.Mp4OutputFormat({ fastStart: disk ? 'reserve' : 'in-memory' }),
      target,
    });

    const canvas = document.createElement('canvas');
    canvas.width = fmt.width;
    canvas.height = fmt.height;
    const renderer = new FieldRenderer(canvas, GRID * GRID);
    renderer.resize(fmt.width, fmt.height);

    const video = new MB.CanvasSource(canvas, {
      codec: 'avc',
      quality: videoQuality,
      keyFrameInterval: EXPORT.keyFrameSec,
      latencyMode: 'quality',
    });
    const audio = new MB.AudioBufferSource({ codec: 'aac', quality: audioQuality });
    const audioPackets = Math.ceil((audioOut.length / 1024) * 1.35) + 64;
    output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: frames + 8 });
    output.addAudioTrack(audio, { maximumPacketCount: audioPackets });

    try {
      await output.start();
      const replay = makeReplay(analysis, settings);
      const sr = EXPORT.audioSampleRate;
      let audioSent = 0;
      const total = audioOut.length;
      for (let f = 0; f < frames; f++) {
        const t = f / fps;
        // Keep audio about a second ahead of video so the file interleaves neatly.
        const wantAudio = Math.min(total, Math.ceil((t + 1) * sr));
        if (wantAudio > audioSent) {
          await audio.add(makeAudioBuffer(audioOut, audioSent, wantAudio));
          audioSent = wantAudio;
        }
        replay.advance(t);
        renderer.draw(replay.field.pos, settings, { trails: settings.trails });
        await video.add(t, 1 / fps);
        if (f % 15 === 0) {
          check();
          report('render', base + perFormat * (f / frames), { format: fmt });
          if (f % 60 === 0) await tick();
        }
      }
      if (audioSent < total) await audio.add(makeAudioBuffer(audioOut, audioSent, total));
      video.close();
      audio.close();
      report('finalize', base + perFormat * 0.99, { format: fmt });
      await output.finalize();
    } catch (err) {
      try { await output.cancel(); } catch { /* already failed */ }
      if (disk) try { await disk.close(); } catch { /* ignore */ }
      renderer.dispose();
      throw err;
    }
    renderer.dispose();

    let file;
    if (disk) {
      await disk.close();
      file = await disk.getFile();
    } else {
      file = new File([target.buffer], fmt.file, { type: 'video/mp4' });
    }
    results.push({ ...fmt, file, duration: videoDuration });
  }
  report('done', 1);
  return { files: results, lufs: mastered.inputLufs, gainDb: mastered.gainDb };
}

// Fallback for browsers without WebCodecs: play the take back in real time and
// record two canvases with MediaRecorder. Slower (takes as long as the take).
async function exportRealtime(take, mastered48, analysis, { settings, onProgress, signal, duration }) {
  const types = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  const mime = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
  if (!mime) throw new Error('This browser can’t export video.');
  const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';

  const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: EXPORT.audioSampleRate });
  await ctx.resume();
  const buf = ctx.createBuffer(1, mastered48.length, EXPORT.audioSampleRate);
  buf.getChannelData(0).set(mastered48);
  const dest = ctx.createMediaStreamDestination();
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(dest);

  const replay = makeReplay(analysis, settings);
  const outs = EXPORT.formats.map((fmt) => {
    const canvas = document.createElement('canvas');
    const renderer = new FieldRenderer(canvas, GRID * GRID);
    renderer.resize(fmt.width, fmt.height);
    renderer.draw(replay.field.pos, settings);
    const stream = new MediaStream([...canvas.captureStream(EXPORT.fps).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: EXPORT.videoBitrate, audioBitsPerSecond: 192_000 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    return { fmt, canvas, renderer, rec, chunks, done };
  });

  outs.forEach((o) => o.rec.start(1000));
  const startAt = ctx.currentTime + 0.1;
  src.start(startAt);
  await new Promise((resolve, reject) => {
    const loop = () => {
      if (signal && signal.aborted) return reject(new ExportCancelled('cancelled'));
      const t = ctx.currentTime - startAt;
      if (t >= duration) return resolve();
      if (t >= 0) {
        replay.advance(t);
        outs.forEach((o) => o.renderer.draw(replay.field.pos, settings, { trails: settings.trails }));
      }
      onProgress && onProgress({ stage: 'render', p: 0.05 + 0.95 * Math.max(0, t / duration), format: { label: 'Both formats · real time' } });
      requestAnimationFrame(loop);
    };
    loop();
  }).finally(() => {
    outs.forEach((o) => o.rec.state !== 'inactive' && o.rec.stop());
    try { src.stop(); } catch { /* ended */ }
  });
  await Promise.all(outs.map((o) => o.done));
  ctx.close();
  const files = outs.map((o) => {
    o.renderer.dispose();
    const name = o.fmt.file.replace(/\.mp4$/, '.' + ext);
    return { ...o.fmt, file: new File(o.chunks, name, { type: mime.split(';')[0] }), duration };
  });
  return { files, lufs: null, gainDb: null, realtime: true };
}
