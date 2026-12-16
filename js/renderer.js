// WebGL renderer for the particle field. Used for the live preview and for
// each export frame, so both look identical. Pure white dots on pure black.

import { GRID } from './config.js';

const VERT = `
attribute vec2 a_pos;
attribute vec2 a_phase;
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_half;
uniform float u_size;
uniform float u_time;
uniform float u_breath;
void main() {
  // Idle breathing: a slow swell of the whole square plus a tiny drift per dot.
  vec2 p = a_pos * (1.0 + u_breath * 2.0 * sin(u_time * 0.9))
         + u_breath * vec2(sin(u_time * 0.83 + a_phase.x), cos(u_time * 0.61 + a_phase.y));
  vec2 px = u_center + vec2(p.x, -p.y) * u_half;
  vec2 clip = px / u_res * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = u_size;
}`;

const FRAG = `
precision highp float;
uniform float u_size;
void main() {
  float d = length(gl_PointCoord - 0.5) * u_size;
  float a = clamp(u_size * 0.5 - d + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(1.0, 1.0, 1.0, a);
}`;

// Full-screen triangle used to fade the previous frame when trails are on.
const FADE_VERT = `
attribute vec2 a_xy;
void main() { gl_Position = vec4(a_xy, 0.0, 1.0); }`;
const FADE_FRAG = `
precision mediump float;
uniform vec4 u_color;
void main() { gl_FragColor = u_color; }`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

// Where the square sits in a frame of w × h pixels.
export function squareLayout(w, h, settings) {
  const unit = Math.min(w, h) / 1080;
  return {
    unit,
    cx: w / 2,
    cy: h / 2,
    half: ((GRID - 1) * settings.spacing * unit) / 2,
    size: Math.max(1, settings.particleSize * unit),
  };
}

export class FieldRenderer {
  constructor(canvas, count) {
    this.canvas = canvas;
    this.count = count;
    this.lost = false;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; }, false);
    canvas.addEventListener('webglcontextrestored', () => { this.init(); this.lost = false; }, false);
    this.init();
  }

  init() {
    const gl = this.canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true, // needed for trails and for capturing export frames
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl;

    this.prog = program(gl, VERT, FRAG);
    this.loc = {
      pos: gl.getAttribLocation(this.prog, 'a_pos'),
      phase: gl.getAttribLocation(this.prog, 'a_phase'),
      res: gl.getUniformLocation(this.prog, 'u_res'),
      center: gl.getUniformLocation(this.prog, 'u_center'),
      half: gl.getUniformLocation(this.prog, 'u_half'),
      size: gl.getUniformLocation(this.prog, 'u_size'),
      time: gl.getUniformLocation(this.prog, 'u_time'),
      breath: gl.getUniformLocation(this.prog, 'u_breath'),
    };
    this.posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.count * 8, gl.DYNAMIC_DRAW);

    // Fixed per-particle phases for the idle breathing drift.
    const phase = new Float32Array(this.count * 2);
    for (let i = 0; i < phase.length; i++) {
      const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
      phase[i] = (x - Math.floor(x)) * Math.PI * 2;
    }
    this.phaseBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.phaseBuf);
    gl.bufferData(gl.ARRAY_BUFFER, phase, gl.STATIC_DRAW);

    this.fadeProg = program(gl, FADE_VERT, FADE_FRAG);
    this.fadeLoc = {
      xy: gl.getAttribLocation(this.fadeProg, 'a_xy'),
      color: gl.getUniformLocation(this.fadeProg, 'u_color'),
    };
    this.triBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.triBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    this.needsClear = true;
  }

  resize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.needsClear = true;
    }
  }

  clear() { this.needsClear = true; }

  // positions: Float32Array of x,y pairs in square space.
  draw(positions, settings, { time = 0, breath = 0, trails = false } = {}) {
    if (this.lost) return;
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    gl.viewport(0, 0, w, h);

    if (!trails || this.needsClear) {
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.needsClear = false;
    } else {
      // Fade what's there: multiply by 0.72, then subtract a hair so it reaches true black.
      gl.useProgram(this.fadeProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.triBuf);
      gl.enableVertexAttribArray(this.fadeLoc.xy);
      gl.vertexAttribPointer(this.fadeLoc.xy, 2, gl.FLOAT, false, 0, 0);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ZERO, gl.SRC_ALPHA);
      gl.uniform4f(this.fadeLoc.color, 0, 0, 0, 0.72);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.uniform4f(this.fadeLoc.color, 3 / 255, 3 / 255, 3 / 255, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disableVertexAttribArray(this.fadeLoc.xy);
    }

    const L = squareLayout(w, h, settings);
    gl.useProgram(this.prog);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform2f(this.loc.res, w, h);
    gl.uniform2f(this.loc.center, L.cx, L.cy);
    gl.uniform1f(this.loc.half, L.half);
    gl.uniform1f(this.loc.size, L.size);
    gl.uniform1f(this.loc.time, time);
    gl.uniform1f(this.loc.breath, breath);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, positions);
    gl.enableVertexAttribArray(this.loc.pos);
    gl.vertexAttribPointer(this.loc.pos, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.phaseBuf);
    gl.enableVertexAttribArray(this.loc.phase);
    gl.vertexAttribPointer(this.loc.phase, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.POINTS, 0, this.count);
    gl.disableVertexAttribArray(this.loc.pos);
    gl.disableVertexAttribArray(this.loc.phase);
  }

  dispose() {
    const ext = this.gl && this.gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }
}
