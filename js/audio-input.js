// Microphone input. Streams raw mono samples to a callback and, while
// recording, keeps every sample: that raw take is the source of truth for export.

export class MicInput {
  constructor(onSamples) {
    this.onSamples = onSamples;
    this.ctx = null;
    this.stream = null;
    this.recording = false;
    this.chunks = [];
    this.recorded = 0;
    this.onEnded = null;
  }

  get running() { return !!this.stream && this.ctx && this.ctx.state === 'running'; }
  get sampleRate() { return this.ctx ? this.ctx.sampleRate : 48000; }

  // Must be called from a tap/click (Safari requires a gesture for audio).
  async start() {
    if (this.stream) { await this.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = this.ctx || new AC({ latencyHint: 'interactive' });
    const resumed = this.ctx.resume(); // start inside the gesture
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    await resumed;
    const src = this.ctx.createMediaStreamSource(this.stream);
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    sink.connect(this.ctx.destination);

    if (this.ctx.audioWorklet) {
      await this.ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
      this.node = new AudioWorkletNode(this.ctx, 'edge-case-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      this.node.port.onmessage = (e) => this.handle(e.data);
    } else {
      // Older browsers.
      this.node = this.ctx.createScriptProcessor(1024, 1, 1);
      this.node.onaudioprocess = (e) => this.handle(new Float32Array(e.inputBuffer.getChannelData(0)));
    }
    src.connect(this.node);
    this.node.connect(sink);
    this.source = src;

    for (const track of this.stream.getAudioTracks()) {
      track.addEventListener('ended', () => { this.stop(); if (this.onEnded) this.onEnded(); });
    }
  }

  async resume() {
    if (this.ctx && this.ctx.state !== 'running') {
      try { await this.ctx.resume(); } catch { /* needs a tap */ }
    }
  }

  handle(samples) {
    if (this.recording) {
      this.chunks.push(samples);
      this.recorded += samples.length;
    }
    this.onSamples(samples);
  }

  startRecording() {
    this.chunks = [];
    this.recorded = 0;
    this.recording = true;
  }

  // Returns the take as one Float32Array.
  stopRecording() {
    this.recording = false;
    const out = new Float32Array(this.recorded);
    let o = 0;
    for (const c of this.chunks) { out.set(c, o); o += c.length; }
    this.chunks = [];
    return { samples: out, sampleRate: this.sampleRate };
  }

  stop() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.stream = null;
    if (this.node) try { this.node.disconnect(); } catch { /* already gone */ }
    this.recording = false;
  }
}

// Decode an audio (or video) file the user picked into mono samples.
export async function decodeFile(file, ctx) {
  const data = await file.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const c = ctx || new AC();
  const buf = await new Promise((resolve, reject) => {
    const p = c.decodeAudioData(data, resolve, reject);
    if (p && p.then) p.then(resolve, reject);
  });
  const n = buf.length;
  const out = new Float32Array(n);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) out[i] += d[i] / buf.numberOfChannels;
  }
  if (!ctx && c.close) c.close();
  return { samples: out, sampleRate: buf.sampleRate };
}
