#!/usr/bin/env node
'use strict';
// Draws Watchtower's Home Screen icon (public/icon-180.png, public/icon-512.png): an amber pixel-art tower
// on the app's dark background. Pure Node, no dependencies. Run again after editing the bitmap.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// 12 x 12 pixel art: # = amber, + = dim amber (the light beam), . = background
const ART = [
  '............',
  '+..........+',
  '.+..####..+.',
  '..+.#..#.+..',
  '....####....',
  '.....##.....',
  '.....##.....',
  '....####....',
  '....#..#....',
  '...######...',
  '...#....#...',
  '..########..',
];
const BG = [0x14, 0x14, 0x14];
const FG = [0xff, 0xb0, 0x00];
const DIM = [0x6a, 0x4c, 0x0c];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size) {
  const pad = Math.round(size * 0.14);
  const cell = Math.floor((size - 2 * pad) / ART.length);
  const off = Math.floor((size - cell * ART.length) / 2);
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const cx = Math.floor((x - off) / cell), cy = Math.floor((y - off) / cell);
      const ch = cy >= 0 && cy < ART.length && cx >= 0 && cx < ART.length && x >= off && y >= off ? ART[cy][cx] : '.';
      const col = ch === '#' ? FG : ch === '+' ? DIM : BG;
      col.forEach((v, i) => { raw[y * (size * 3 + 1) + 1 + x * 3 + i] = v; });
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
for (const size of [180, 512]) fs.writeFileSync(path.join(__dirname, '..', 'public', `icon-${size}.png`), png(size));
console.log('wrote public/icon-180.png and public/icon-512.png');
