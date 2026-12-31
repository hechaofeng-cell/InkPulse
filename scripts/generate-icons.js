'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.resolve(__dirname, '..', 'addon', 'images');
const SIZE = 64;
const SS = 4; // 4x4 supersampling for smooth anti-aliasing

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function hexToRgb(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay || 1)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdRing(px, py, cx, cy, r, thickness) {
  return Math.abs(Math.hypot(px - cx, py - cy) - r) - thickness;
}

// 4-point sparkle star SDF
function sdSparkle(px, py, cx, cy, r) {
  const x = Math.abs(px - cx) / r;
  const y = Math.abs(py - cy) / r;
  // Superellipse with exponent 0.55 gives a crisp AI sparkle star
  const d = Math.pow(x, 0.55) + Math.pow(y, 0.55) - 1;
  return d * r * 0.4;
}

const ICONS = {
  read: {
    top: '#8b5cf6',
    bottom: '#5b21b6',
    glyph(x, y) {
      const speaker = x >= -0.51 && x <= -0.06 && Math.abs(y) <= Math.max(0.16, x + 0.51);
      const wave = x > 0 && Math.abs(y) < (x + 0.14) * 1.1 &&
        Math.min(sdRing(x, y, -0.14, 0, 0.36, 0.055), sdRing(x, y, -0.14, 0, 0.6, 0.055)) <= 0;
      return speaker || wave;
    }
  },
  polish: {
    top: '#3b82f6',
    bottom: '#1d4ed8',
    glyph(x, y) {
      // Big 4-point AI sparkle + small companion sparkle
      const main = sdSparkle(x, y, -0.05, 0.04, 0.48);
      const mini = sdSparkle(x, y, 0.36, -0.34, 0.2);
      return Math.min(main, mini) <= 0;
    }
  },
  fix: {
    top: '#10b981',
    bottom: '#047857',
    glyph(x, y) {
      // Crisp checkmark
      const d1 = sdSegment(x, y, -0.36, 0.04, -0.08, 0.32) - 0.1;
      const d2 = sdSegment(x, y, -0.08, 0.32, 0.4, -0.28) - 0.1;
      return Math.min(d1, d2) <= 0;
    }
  },
  concise: {
    top: '#f59e0b',
    bottom: '#d97706',
    glyph(x, y) {
      // Compress inward arrows + center bar
      const bar = sdSegment(x, y, -0.38, 0, 0.38, 0) - 0.075;
      const topShaft = sdSegment(x, y, 0, -0.46, 0, -0.18) - 0.065;
      const topL = sdSegment(x, y, -0.18, -0.32, 0, -0.16) - 0.065;
      const topR = sdSegment(x, y, 0.18, -0.32, 0, -0.16) - 0.065;
      const botShaft = sdSegment(x, y, 0, 0.46, 0, 0.18) - 0.065;
      const botL = sdSegment(x, y, -0.18, 0.32, 0, 0.16) - 0.065;
      const botR = sdSegment(x, y, 0.18, 0.32, 0, 0.16) - 0.065;
      return Math.min(bar, topShaft, topL, topR, botShaft, botL, botR) <= 0;
    }
  },
  formal: {
    top: '#4f46e5',
    bottom: '#3730a3',
    glyph(x, y) {
      // Clean briefcase / formal document lines
      const body = Math.max(sdRoundedBox(x, y - 0.08, 0.42, 0.28, 0.09), -sdRoundedBox(x, y - 0.08, 0.29, 0.15, 0.04));
      const handle = Math.max(sdRoundedBox(x, y + 0.24, 0.18, 0.12, 0.06), -sdRoundedBox(x, y + 0.21, 0.1, 0.08, 0.03));
      const mid = sdSegment(x, y, -0.34, 0.06, 0.34, 0.06) - 0.055;
      return Math.min(body, handle, mid) <= 0;
    }
  },
  academic: {
    top: '#8b5cf6',
    bottom: '#6d28d9',
    glyph(x, y) {
      // Graduation cap diamond + base + tassel
      const dx = Math.abs(x);
      const dy = Math.abs(y + 0.12);
      const cap = dx / 0.52 + dy / 0.26 - 1;
      const base = sdRoundedBox(x, y - 0.22, 0.26, 0.11, 0.05);
      const tassel = sdSegment(x, y, 0.44, -0.08, 0.44, 0.24) - 0.05;
      return Math.min(cap * 0.25, base, tassel) <= 0;
    }
  },
  expand: {
    top: '#06b6d4',
    bottom: '#0e7490',
    glyph(x, y) {
      // Crisp plus icon
      const h = sdSegment(x, y, -0.36, 0, 0.36, 0) - 0.095;
      const v = sdSegment(x, y, 0, -0.36, 0, 0.36) - 0.095;
      return Math.min(h, v) <= 0;
    }
  },
  custom: {
    top: '#ec4899',
    bottom: '#be185d',
    glyph(x, y) {
      // Magic pencil / wand diagonal + sparkle dot
      const shaft = sdSegment(x, y, -0.34, 0.34, 0.24, -0.24) - 0.09;
      const tip = sdCircle(x, y, -0.38, 0.38, 0.06);
      const star = sdSparkle(x, y, 0.32, -0.32, 0.2);
      return Math.min(shaft, tip, star) <= 0;
    }
  },
  translate: {
    top: '#0ea5e9',
    bottom: '#0369a1',
    glyph(x, y) {
      // Crisp globe ring + equator + meridian + bidirectional arrows
      const outer = sdRing(x, y, 0, 0, 0.42, 0.065);
      const eq = sdSegment(x, y, -0.4, 0, 0.4, 0) - 0.055;
      const mer = sdSegment(x, y, 0, -0.4, 0, 0.4) - 0.055;
      const arcL = Math.abs(Math.hypot((x + 0.12) * 1.55, y) - 0.38) - 0.045;
      const arcR = Math.abs(Math.hypot((x - 0.12) * 1.55, y) - 0.38) - 0.045;
      const inside = sdCircle(x, y, 0, 0, 0.43);
      return Math.min(outer, eq, mer, Math.max(Math.min(arcL, arcR), inside)) <= 0;
    }
  },
  zh2en: {
    top: '#14b8a6',
    bottom: '#0f766e',
    glyph(x, y) {
      // Clean letter "A" + right arrow -> English
      const legL = sdSegment(x, y, -0.42, 0.32, -0.18, -0.32) - 0.075;
      const legR = sdSegment(x, y, -0.18, -0.32, 0.06, 0.32) - 0.075;
      const cross = sdSegment(x, y, -0.34, 0.08, -0.02, 0.08) - 0.065;
      const arr = sdSegment(x, y, 0.14, 0, 0.46, 0) - 0.065;
      const head1 = sdSegment(x, y, 0.32, -0.16, 0.48, 0) - 0.06;
      const head2 = sdSegment(x, y, 0.32, 0.16, 0.48, 0) - 0.06;
      return Math.min(legL, legR, cross, arr, head1, head2) <= 0;
    }
  },
  en2zh: {
    top: '#f97316',
    bottom: '#c2410c',
    glyph(x, y) {
      // Clean stylized "中" glyph
      const box = Math.max(sdRoundedBox(x, y + 0.04, 0.36, 0.22, 0.05), -sdRoundedBox(x, y + 0.04, 0.22, 0.1, 0.02));
      const stem = sdSegment(x, y, 0, -0.42, 0, 0.44) - 0.075;
      return Math.min(box, stem) <= 0;
    }
  },
  settings: {
    top: '#64748b',
    bottom: '#334155',
    glyph(x, y) {
      // Crisp gear ring + 8 teeth
      const ring = sdRing(x, y, 0, 0, 0.25, 0.085);
      let teeth = 999;
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        const cx = Math.cos(a) * 0.38;
        const cy = Math.sin(a) * 0.38;
        teeth = Math.min(teeth, sdCircle(x, y, cx, cy, 0.085));
      }
      return Math.min(ring, teeth) <= 0;
    }
  }
};

function renderIcon(spec) {
  const top = hexToRgb(spec.top);
  const bottom = hexToRgb(spec.bottom);
  const rgba = Buffer.alloc(SIZE * SIZE * 4);

  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = ((px + (sx + 0.5) / SS) / SIZE) * 2 - 1; // [-1, 1]
          const v = ((py + (sy + 0.5) / SS) / SIZE) * 2 - 1; // [-1, 1]

          const bgDist = sdRoundedBox(u, v, 0.86, 0.86, 0.28);
          if (bgDist <= 0) {
            const t = Math.max(0, Math.min(1, (v + 0.86) / 1.72));
            let r = top[0] + (bottom[0] - top[0]) * t;
            let g = top[1] + (bottom[1] - top[1]) * t;
            let b = top[2] + (bottom[2] - top[2]) * t;

            // Subtle top highlight
            if (v < -0.65 && bgDist > -0.1) {
              r = Math.min(255, r + 18);
              g = Math.min(255, g + 18);
              b = Math.min(255, b + 18);
            }

            if (spec.glyph(u, v)) {
              r = 255;
              g = 255;
              b = 255;
            }

            rAcc += r;
            gAcc += g;
            bAcc += b;
            aAcc += 255;
          }
        }
      }

      const samples = SS * SS;
      const idx = (py * SIZE + px) * 4;
      if (aAcc > 0) {
        const covered = aAcc / 255;
        rgba[idx] = Math.round(rAcc / covered);
        rgba[idx + 1] = Math.round(gAcc / covered);
        rgba[idx + 2] = Math.round(bAcc / covered);
        rgba[idx + 3] = Math.round(aAcc / samples);
      } else {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      }
    }
  }

  return encodePng(SIZE, SIZE, rgba);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const [name, spec] of Object.entries(ICONS)) {
    const outPath = path.join(OUT_DIR, `${name}.png`);
    fs.writeFileSync(outPath, renderIcon(spec));
  }
  console.log(`Generated ${Object.keys(ICONS).length} Retina 64x64 PNG icons in ${OUT_DIR}`);
}

main();
