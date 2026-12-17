// Generates the app icons and iPhone splash screens: the resting particle square on black.
// Usage: node tools/make-icons.mjs   (writes into ./icons)

import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const OUT = new URL('../icons/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
// 8-bit grayscale PNG (pure black and white with anti-aliased edges).
function png(w, h, gray) {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    gray.copy ? gray.copy(raw, y * (w + 1) + 1, y * w, y * w + w) : raw.set(gray.subarray(y * w, y * w + w), y * (w + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Draw an n × n dot grid centered in a w × h image.
function dotSquare(w, h, { n, spacing, dot }) {
  const img = new Uint8Array(w * h);
  const r = dot / 2;
  const half = ((n - 1) * spacing) / 2;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const cx = w / 2 - half + i * spacing;
      const cy = h / 2 - half + j * spacing;
      for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++) {
        for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          const a = Math.max(0, Math.min(1, r - d + 0.5));
          const k = y * w + x;
          img[k] = Math.max(img[k], Math.round(a * 255));
        }
      }
    }
  }
  return img;
}

function write(name, w, h, opts) {
  writeFileSync(new URL(name, OUT), png(w, h, dotSquare(w, h, opts)));
  console.log('wrote', name);
}

// App icons: a coarser grid so the dots read at small sizes.
function icon(name, size, fill = 0.56, n = 14) {
  const spacing = (size * fill) / (n - 1);
  write(name, size, size, { n, spacing, dot: Math.max(1.2, spacing * 0.42) });
}
icon('apple-touch-icon.png', 180);
icon('icon-192.png', 192);
icon('icon-512.png', 512);
icon('icon-maskable-512.png', 512, 0.46);
icon('favicon-32.png', 32, 0.7, 5);

// Splash screens: exactly what the app shows on launch (200 × 200 grid at the
// default 1 px dots / 3 px spacing), snapped to whole pixels the same way the
// app does (see squareLayout in js/renderer.js).
const GRID = 200, SIZE = 1, SPACING = 3;
function pixelGrid(w, h) {
  const img = new Uint8Array(w * h);
  const unit = Math.min(w, h) / 1080;
  const step = Math.max(1, Math.round(SPACING * unit));
  const size = Math.max(1, Math.round(SIZE * unit));
  const half = ((GRID - 1) * step) / 2;
  const off = size % 2 === 1 ? 0.5 : 0;
  const x0 = Math.floor(w / 2 - half) + off, y0 = Math.floor(h / 2 - half) + off;
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
    const px = Math.round(x0 + i * step - size / 2), py = Math.round(y0 + j * step - size / 2);
    for (let y = py; y < py + size; y++) for (let x = px; x < px + size; x++) img[y * w + x] = 255;
  }
  return img;
}
const splash = [[1320, 2868], [1290, 2796], [1284, 2778], [1260, 2736], [1206, 2622], [1179, 2556], [1170, 2532], [1125, 2436], [1080, 2340]];
for (const [w, h] of splash) {
  writeFileSync(new URL(`splash-${w}x${h}.png`, OUT), png(w, h, pixelGrid(w, h)));
  console.log('wrote', `splash-${w}x${h}.png`);
}
