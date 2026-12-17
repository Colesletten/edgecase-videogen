// WebGL renderer for the particle field. Used for the live preview and for
// each export frame, so both look identical. Pure white dots on pure black.

import { GRID } from './config.js';

const VERT = `
attribute vec3 a_pos;   // x, y in square space (−1…1 = the starting square), z = height
attribute float a_lum;  // per-dot brightness (shadows); 1 when unused
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_half;   // pixels per square unit
uniform float u_size;
uniform mat3 u_rot;     // camera orientation (identity = straight down)
uniform float u_dist;   // camera distance; 0 = no perspective
uniform float u_zoom;
uniform float u_glow;   // > 0: draw a faint halo around each dot (green phosphor)
varying float v_a;
varying float v_size;
varying float v_ps;
void main() {
  vec3 p = u_rot * a_pos;
  float s = (u_dist > 0.0 ? u_dist / max(0.2, u_dist - p.z) : 1.0) * u_zoom;
  vec2 px = u_center + vec2(p.x, -p.y) * u_half * s;
  vec2 clip = px / u_res * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  float sz = u_size * s;
  v_size = max(1.0, sz);
  v_ps = v_size + (u_glow > 0.0 ? 2.0 : 0.0);
  gl_PointSize = v_ps;
  v_a = a_lum * min(1.0, sz * sz); // dots smaller than a pixel fade instead of vanishing
}`;

const FRAG = `
precision highp float;
uniform float u_alpha;
uniform float u_glow;
uniform vec3 u_ink;
varying float v_a;
varying float v_size;
varying float v_ps;
void main() {
  // Dots of 1–2 px are solid pixels (crisp grid); bigger dots get round, smooth edges.
  vec2 q = (gl_PointCoord - 0.5) * v_ps;
  float a;
  if (u_glow > 0.0) {
    // Solid core plus a one-pixel halo. Besides the phosphor look, the halo keeps
    // the color saturated after video compression (which stores color at half size).
    float core = v_size * 0.5;
    float e = max(abs(q.x), abs(q.y)) - core;
    a = e <= 0.0 ? 1.0 : u_glow * (1.0 - 0.35 * clamp(length(q) - core - 0.5, 0.0, 1.0));
  } else {
    float d = length(q);
    a = v_size <= 2.0 ? 1.0 : clamp(v_size * 0.5 - d + 0.5, 0.0, 1.0);
  }
  gl_FragColor = vec4(u_ink, a * v_a * u_alpha);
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

// Where the square sits in a frame of w × h. Spacing and dot size snap to whole
// device pixels and every dot lands exactly on a pixel, so the resting grid is
// perfectly even. `scale` = device pixels per unit of w/h (devicePixelRatio when
// w/h are CSS pixels); results come back in the same units as w/h.
export function squareLayout(w, h, settings, scale = 1) {
  const W = w * scale, H = h * scale;
  const unit = Math.min(W, H) / 1080;
  const step = Math.max(1, Math.round(settings.spacing * unit));
  const size = Math.max(1, Math.round(settings.particleSize * unit));
  const half = ((GRID - 1) * step) / 2;
  const off = size % 2 === 1 ? 0.5 : 0; // odd sizes center on a pixel, even sizes on a pixel edge
  const cx = Math.floor(W / 2 - half) + off + half;
  const cy = Math.floor(H / 2 - half) + off + half;
  return { unit, step, size, cx: cx / scale, cy: cy / scale, half: half / scale };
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
    const U = (n) => gl.getUniformLocation(this.prog, n);
    this.loc = {
      pos: gl.getAttribLocation(this.prog, 'a_pos'),
      lum: gl.getAttribLocation(this.prog, 'a_lum'),
      res: U('u_res'), center: U('u_center'), half: U('u_half'), size: U('u_size'),
      rot: U('u_rot'), dist: U('u_dist'), zoom: U('u_zoom'), alpha: U('u_alpha'), ink: U('u_ink'), glow: U('u_glow'),
    };
    this.posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.count * 12, gl.DYNAMIC_DRAW);
    this.lumBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lumBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.count * 4, gl.DYNAMIC_DRAW);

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

  // engine: a Field (flat) or SandPlate (3D) — positions, camera and shading.
  // alpha < 1 dims the dots (the home screen's slow brightness "breathing").
  // ink: dot color [r, g, b] in 0…1.
  draw(engine, settings, { alpha = 1, trails = false, ink = [1, 1, 1], glow = 0 } = {}) {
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
    gl.uniform1f(this.loc.alpha, alpha);
    gl.uniform3f(this.loc.ink, ink[0], ink[1], ink[2]);
    gl.uniform1f(this.loc.glow, glow);
    const cam = engine.camera;
    gl.uniformMatrix3fv(this.loc.rot, false, cam.rot);
    gl.uniform1f(this.loc.dist, cam.dist);
    gl.uniform1f(this.loc.zoom, cam.zoom);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, engine.pos);
    gl.enableVertexAttribArray(this.loc.pos);
    gl.vertexAttribPointer(this.loc.pos, engine.dims, gl.FLOAT, false, 0, 0);
    if (engine.lum) {
      engine.shade();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lumBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, engine.lum);
      gl.enableVertexAttribArray(this.loc.lum);
      gl.vertexAttribPointer(this.loc.lum, 1, gl.FLOAT, false, 0, 0);
    } else {
      gl.disableVertexAttribArray(this.loc.lum);
      gl.vertexAttrib1f(this.loc.lum, 1);
    }
    gl.drawArrays(gl.POINTS, 0, this.count);
    gl.disableVertexAttribArray(this.loc.pos);
    if (engine.lum) gl.disableVertexAttribArray(this.loc.lum);
  }

  dispose() {
    const ext = this.gl && this.gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }
}
