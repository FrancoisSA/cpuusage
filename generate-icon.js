const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');

// ── PNG encoder ──────────────────────────────────────────────────────────────
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(buf) {
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}
function pngChunk(type, data) {
  const tb = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const cv  = Buffer.alloc(4); cv.writeUInt32BE(crc32(Buffer.concat([tb, data])));
  return Buffer.concat([len, tb, data, cv]);
}
function createPNG(size, pixelFn) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixelFn(x, y);
      const i = y * (1 + size * 4) + 1 + x * 4;
      raw[i] = r; raw[i+1] = g; raw[i+2] = b; raw[i+3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// ── Icon design ───────────────────────────────────────────────────────────────
function renderIcon(size) {
  const radius = Math.round(size * 0.22);  // macOS rounded-square radius

  // Background: dark (#1C1C1E)
  const bg = [28, 28, 30];

  // Bar dimensions
  const barW   = Math.round(size * 0.18);
  const barH   = Math.round(size * 0.62);
  const gap    = Math.round(size * 0.08);
  const totalW = barW * 2 + gap;
  const startX = Math.round((size - totalW) / 2);
  const startY = Math.round((size - barH) / 2);

  // CPU bar (left): Apple blue, 65% fill
  const cpuX1 = startX, cpuX2 = startX + barW - 1;
  // RAM bar (right): Apple green, 45% fill
  const ramX1 = startX + barW + gap, ramX2 = ramX1 + barW - 1;

  const cpuFill = Math.round(barH * 0.65);
  const ramFill = Math.round(barH * 0.45);
  const barR    = Math.round(barW * 0.3);  // bar corner radius

  // Colors
  const cpuColor = [0, 122, 255];    // #007AFF
  const ramColor = [48, 209, 88];    // #30D158
  const emptyBar = [58, 58, 60];     // #3A3A3C

  function inRoundedRect(x, y, x1, y1, x2, y2, r) {
    if (x < x1 || x > x2 || y < y1 || y > y2) return false;
    // corners
    const corners = [[x1+r, y1+r],[x2-r, y1+r],[x1+r, y2-r],[x2-r, y2-r]];
    for (const [cx, cy] of corners) {
      if (x <= cx-r || x >= cx+r-1 || y <= cy-r || y >= cy+r-1) continue;
      const dx = x - cx + 0.5, dy = y - cy + 0.5;
      if (Math.sqrt(dx*dx + dy*dy) > r) return false;
    }
    return true;
  }

  function inRoundedSquare(x, y) {
    const cx = size / 2, cy = size / 2;
    const half = size / 2;
    if (x < 0 || x >= size || y < 0 || y >= size) return false;
    // distance from each corner center
    const corners = [[radius, radius],[size-radius-1, radius],[radius, size-radius-1],[size-radius-1, size-radius-1]];
    const inCornerZone = x < radius || x > size-radius-1 || y < radius || y > size-radius-1;
    if (!inCornerZone) return true;
    for (const [cx, cy] of corners) {
      const dx = x - cx + 0.5, dy = y - cy + 0.5;
      if (Math.sqrt(dx*dx + dy*dy) <= radius) return true;
    }
    return (x >= radius && x <= size-radius-1) || (y >= radius && y <= size-radius-1);
  }

  return createPNG(size, (x, y) => {
    if (!inRoundedSquare(x, y)) return [0, 0, 0, 0];

    const inCpu = inRoundedRect(x, y, cpuX1, startY, cpuX2, startY + barH - 1, barR);
    const inRam = inRoundedRect(x, y, ramX1, startY, ramX2, startY + barH - 1, barR);

    if (inCpu) {
      const filled = y >= (startY + barH - cpuFill);
      return [...(filled ? cpuColor : emptyBar), 255];
    }
    if (inRam) {
      const filled = y >= (startY + barH - ramFill);
      return [...(filled ? ramColor : emptyBar), 255];
    }
    return [...bg, 255];
  });
}

// ── Build iconset ─────────────────────────────────────────────────────────────
const iconsetDir = path.join(__dirname, 'icon.iconset');
if (!fs.existsSync(iconsetDir)) fs.mkdirSync(iconsetDir);

const sizes = [16, 32, 64, 128, 256, 512, 1024];
for (const s of sizes) {
  const png = renderIcon(s);
  if (s <= 512) {
    fs.writeFileSync(path.join(iconsetDir, `icon_${s}x${s}.png`), png);
  }
  if (s >= 32) {
    const half = s / 2;
    fs.writeFileSync(path.join(iconsetDir, `icon_${half}x${half}@2x.png`), png);
  }
}

console.log('iconset generated →', iconsetDir);
