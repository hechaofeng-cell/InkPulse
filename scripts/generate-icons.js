'use strict';

/**
 * InkPulse ribbon icon generator (zero dependencies).
 *
 * Design language ("WPS-native, enterprise"):
 *  - transparent background, no coloured tile  -> sits naturally in the WPS ribbon
 *  - duotone line icons: navy outline + soft-blue tint fill + one orange accent
 *  - uniform 128x128 canvas, 0.07 stroke, rounded joins, consistent 0.84 safe area
 *
 * Usage: node scripts/generate-icons.js [--sheet <out.png>]
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.resolve(__dirname, '..', 'addon', 'images');
const SIZE = 128;
const SS = 4;

// ---------- palette ----------
const NAVY = [0x1f, 0x3a, 0x6e];
const TINT = [0xdc, 0xe8, 0xff];
const WHITE = [255, 255, 255];
const ACCENT = [0xff, 0x7a, 0x1a];
const W = 0.07; // stroke half-width => 0.07 * 64 ≈ 4.5px full stroke at 128px

// ---------- png encoder ----------
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// ---------- signed distance helpers (unit space [-1, 1]) ----------
const sdBox = (x, y, cx, cy, hx, hy, r = 0) => {
  const qx = Math.abs(x - cx) - hx + r;
  const qy = Math.abs(y - cy) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const sdSeg = (x, y, ax, ay, bx, by) => {
  const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay || 1)));
  return Math.hypot(pax - bax * h, pay - bay * h);
};
const sdCircle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;
const sdSparkle = (x, y, cx, cy, r) => {
  const a = Math.abs(x - cx) / r, b = Math.abs(y - cy) / r;
  return (Math.pow(a, 0.6) + Math.pow(b, 0.6) - 1) * r * 0.45;
};
// convex polygon (clockwise or ccw) signed distance
function sdPoly(x, y, pts) {
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    d = Math.min(d, sdSeg(x, y, xi, yi, xj, yj));
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside ? -d : d;
}

// ---------- layer helpers ----------
// A layer = { c: color, sd: (x,y)=>distance }; a pixel sample is covered when sd <= 0.
const fill = (sd, c) => ({ c, sd });
const line = (sd, c = NAVY, w = W) => ({ c, sd: (x, y) => Math.abs(sd(x, y)) - w });
const stroke = (ax, ay, bx, by, c = NAVY, w = W) => ({ c, sd: (x, y) => sdSeg(x, y, ax, ay, bx, by) - w });
const poly = (pts, c = NAVY, w = W) => pts.slice(1).map((p, i) => stroke(pts[i][0], pts[i][1], p[0], p[1], c, w));
const shape = (sd, f = TINT, c = NAVY) => [fill(sd, f), line(sd, c)];

function page(cx, cy, hx, hy) {
  return shape((x, y) => sdBox(x, y, cx, cy, hx, hy, 0.1), WHITE, NAVY);
}
const sparkle = (cx, cy, r, f = ACCENT) => fill((x, y) => sdSparkle(x, y, cx, cy, r), f);

function glyphZhong(cx, cy, s, c = NAVY, w = 0.055) {
  const sd = (x, y) => sdBox(x, y, cx, cy, 0.17 * s, 0.12 * s, 0.02);
  return [line(sd, c, w), stroke(cx, cy - 0.26 * s, cx, cy + 0.26 * s, c, w)];
}
function glyphA(cx, cy, s, c = NAVY, w = 0.055) {
  return [
    stroke(cx - 0.2 * s, cy + 0.24 * s, cx, cy - 0.26 * s, c, w),
    stroke(cx, cy - 0.26 * s, cx + 0.2 * s, cy + 0.24 * s, c, w),
    stroke(cx - 0.11 * s, cy + 0.07 * s, cx + 0.11 * s, cy + 0.07 * s, c, w)
  ];
}
function glyphWen(cx, cy, s, c = WHITE, w = 0.055) {
  return [
    stroke(cx, cy - 0.28 * s, cx, cy - 0.2 * s, c, w),
    stroke(cx - 0.24 * s, cy - 0.12 * s, cx + 0.24 * s, cy - 0.12 * s, c, w),
    stroke(cx + 0.1 * s, cy - 0.12 * s, cx - 0.14 * s, cy + 0.26 * s, c, w),
    stroke(cx - 0.12 * s, cy - 0.04 * s, cx + 0.2 * s, cy + 0.26 * s, c, w)
  ];
}

// ---------- icon definitions ----------
const ICONS = {
  // 智能润色: AI sparkle
  polish: () => [
    ...shape((x, y) => sdSparkle(x, y, -0.08, 0.08, 0.56), TINT, NAVY),
    sparkle(0.5, -0.48, 0.24),
    sparkle(0.52, 0.5, 0.13, NAVY)
  ],
  // 语法纠错: page + verified badge
  fix: () => [
    ...page(-0.1, -0.02, 0.5, 0.66),
    stroke(-0.34, -0.36, 0.14, -0.36),
    stroke(-0.34, -0.12, 0.14, -0.12),
    stroke(-0.34, 0.12, -0.08, 0.12),
    fill((x, y) => sdCircle(x, y, 0.4, 0.42, 0.34), WHITE),
    fill((x, y) => sdCircle(x, y, 0.4, 0.42, 0.3), ACCENT),
    ...poly([[0.26, 0.42], [0.37, 0.53], [0.56, 0.3]], WHITE, 0.06)
  ],
  // 精简提炼: compress arrows around an accent bar
  concise: () => [
    ...shape((x, y) => sdBox(x, y, 0, 0, 0.66, 0.76, 0.12), WHITE, NAVY),
    ...poly([[-0.3, -0.5], [0, -0.2], [0.3, -0.5]]),
    ...poly([[-0.3, 0.5], [0, 0.2], [0.3, 0.5]]),
    stroke(-0.36, 0, 0.36, 0, ACCENT, 0.075)
  ],
  // 智能互译: two overlapping tiles A / 文
  translate: () => [
    ...shape((x, y) => sdBox(x, y, -0.2, -0.2, 0.52, 0.46, 0.1), TINT, NAVY),
    ...glyphA(-0.3, -0.2, 1.05, NAVY),
    fill((x, y) => sdBox(x, y, 0.22, 0.22, 0.56, 0.5, 0.12), NAVY),
    fill((x, y) => sdBox(x, y, 0.22, 0.22, 0.5, 0.44, 0.09), ACCENT),
    ...glyphWen(0.22, 0.24, 1.25)
  ],
  // 中译英
  zh2en: () => [
    ...glyphZhong(-0.46, -0.3, 1.25),
    ...glyphA(0.46, 0.3, 1.25, NAVY),
    stroke(-0.5, 0.34, 0.06, 0.34, ACCENT, 0.065),
    ...poly([[-0.1, 0.16], [0.08, 0.34], [-0.1, 0.52]], ACCENT, 0.065)
  ],
  // 英译中
  en2zh: () => [
    ...glyphA(-0.46, -0.3, 1.25, NAVY),
    ...glyphZhong(0.46, 0.3, 1.25),
    stroke(-0.5, 0.34, 0.06, 0.34, ACCENT, 0.065),
    ...poly([[-0.1, 0.16], [0.08, 0.34], [-0.1, 0.52]], ACCENT, 0.065)
  ],
  // 正式专业: briefcase
  formal: () => [
    ...shape((x, y) => sdBox(x, y, 0, -0.5 + 0.12, 0.2, 0.14, 0.06), WHITE, NAVY),
    ...shape((x, y) => sdBox(x, y, 0, 0.12, 0.72, 0.5, 0.12), TINT, NAVY),
    stroke(-0.7, 0.02, 0.7, 0.02),
    fill((x, y) => sdBox(x, y, 0, 0.02, 0.1, 0.14, 0.04), WHITE),
    ...[line((x, y) => sdBox(x, y, 0, 0.02, 0.1, 0.14, 0.04))],
    fill((x, y) => sdBox(x, y, 0, 0.02, 0.05, 0.09, 0.02), ACCENT)
  ],
  // 学术表达: mortarboard
  academic: () => [
    ...shape((x, y) => sdPoly(x, y, [[-0.2, 0.12], [-0.2, 0.46], [0, 0.58], [0.2, 0.46], [0.2, 0.12]]), WHITE, NAVY),
    ...shape((x, y) => sdPoly(x, y, [[0, -0.52], [0.78, -0.12], [0, 0.28], [-0.78, -0.12]]), TINT, NAVY),
    stroke(0.78, -0.12, 0.78, 0.38, ACCENT, 0.05),
    fill((x, y) => sdCircle(x, y, 0.78, 0.44, 0.1), ACCENT)
  ],
  // 丰富扩写: page + accent plus badge
  expand: () => [
    ...page(-0.1, -0.02, 0.5, 0.66),
    stroke(-0.34, -0.36, 0.14, -0.36),
    stroke(-0.34, -0.12, 0.14, -0.12),
    fill((x, y) => sdCircle(x, y, 0.4, 0.42, 0.34), WHITE),
    fill((x, y) => sdCircle(x, y, 0.4, 0.42, 0.3), ACCENT),
    stroke(0.4, 0.26, 0.4, 0.58, WHITE, 0.06),
    stroke(0.24, 0.42, 0.56, 0.42, WHITE, 0.06)
  ],
  // 自定义指令: pencil + spark
  custom: () => {
    const L = (fn) => (x, y) => fn(((x - y) * 0.7071) , ((x + y) * 0.7071));
    const body = L((t, s) => sdBox(t, s, 0.08, 0, 0.38, 0.17, 0.03));
    const tip = L((t, s) => sdPoly(t, s, [[-0.3, -0.17], [-0.66, 0], [-0.3, 0.17]]));
    const eraser = L((t, s) => sdBox(t, s, 0.56, 0, 0.1, 0.17, 0.03));
    return [
      fill(body, TINT),
      ...shape(tip, WHITE, NAVY),
      line(body),
      fill(eraser, ACCENT),
      line(eraser),
      fill(L((t, s) => sdPoly(t, s, [[-0.5, -0.07], [-0.66, 0], [-0.5, 0.07]])), NAVY),
      sparkle(-0.5, -0.5, 0.2)
    ];
  },
  // 翻译侧边栏: window + docked panel
  sidebar: () => [
    ...shape((x, y) => sdBox(x, y, 0, 0, 0.78, 0.66, 0.14), WHITE, NAVY),
    fill((x, y) => Math.max(sdBox(x, y, 0.34, 0, 0.36, 0.6, 0.08), -1), TINT),
    stroke(0.1, -0.66, 0.1, 0.66),
    stroke(0.28, -0.3, 0.52, -0.3, ACCENT, 0.06),
    stroke(0.28, -0.04, 0.52, -0.04, ACCENT, 0.06),
    stroke(0.28, 0.22, 0.42, 0.22, ACCENT, 0.06),
    stroke(-0.5, -0.3, -0.2, -0.3, NAVY, 0.05),
    stroke(-0.5, -0.04, -0.2, -0.04, NAVY, 0.05),
    stroke(-0.5, 0.22, -0.3, 0.22, NAVY, 0.05)
  ],
  // 接口与密钥: gear
  settings: () => {
    const gear = (x, y) => {
      const r = Math.hypot(x, y);
      const sector = Math.PI / 4;
      let a = Math.atan2(y, x);
      a = ((((a + sector / 2) % sector) + sector) % sector) - sector / 2;
      const px = r * Math.cos(a), py = r * Math.sin(a);
      const teeth = sdBox(px, py, 0.5, 0, 0.14, 0.11, 0.03);
      return Math.min(r - 0.42, teeth);
    };
    return [
      ...shape((x, y) => Math.max(gear(x, y), -(sdCircle(x, y, 0, 0, 0.19))), TINT, NAVY),
      fill((x, y) => sdCircle(x, y, 0, 0, 0.19 - W), WHITE),
      fill((x, y) => sdCircle(x, y, 0, 0, 0.075), ACCENT)
    ];
  }
};

// ---------- renderer ----------
function renderRgba(build) {
  const layers = build();
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const spp = SS * SS;
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = ((px + (sx + 0.5) / SS) / SIZE) * 2 - 1;
          const v = ((py + (sy + 0.5) / SS) / SIZE) * 2 - 1;
          let col = null;
          for (let i = 0; i < layers.length; i++) {
            if (layers[i].sd(u / 0.92, v / 0.92) <= 0) col = layers[i].c;
          }
          if (col) { r += col[0]; g += col[1]; b += col[2]; a += 1; }
        }
      }
      const i = (py * SIZE + px) * 4;
      if (a > 0) {
        rgba[i] = Math.round(r / a);
        rgba[i + 1] = Math.round(g / a);
        rgba[i + 2] = Math.round(b / a);
        rgba[i + 3] = Math.round((a / spp) * 255);
      }
    }
  }
  return rgba;
}

function sheet(all, outPath) {
  const names = Object.keys(all);
  const cell = 144, cols = 6, rows = Math.ceil(names.length / cols);
  const w = cell * cols, h = cell * rows;
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { buf[i * 4] = 0xf5; buf[i * 4 + 1] = 0xf6; buf[i * 4 + 2] = 0xf8; buf[i * 4 + 3] = 255; }
  names.forEach((n, idx) => {
    const ox = (idx % cols) * cell + (cell - SIZE) / 2, oy = Math.floor(idx / cols) * cell + (cell - SIZE) / 2;
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const s = (y * SIZE + x) * 4, d = ((oy + y) * w + ox + x) * 4, al = all[n][s + 3] / 255;
      for (let c = 0; c < 3; c++) buf[d + c] = Math.round(all[n][s + c] * al + buf[d + c] * (1 - al));
    }
  });
  fs.writeFileSync(outPath, encodePng(w, h, buf));
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const all = {};
  for (const [name, build] of Object.entries(ICONS)) {
    all[name] = renderRgba(build);
    fs.writeFileSync(path.join(OUT_DIR, `${name}.png`), encodePng(SIZE, SIZE, all[name]));
  }
  const i = process.argv.indexOf('--sheet');
  if (i > -1 && process.argv[i + 1]) sheet(all, path.resolve(process.argv[i + 1]));
  console.log(`Generated ${Object.keys(ICONS).length} ${SIZE}x${SIZE} duotone PNG icons in ${OUT_DIR}`);
}

main();
