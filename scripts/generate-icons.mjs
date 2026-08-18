/**
 * Генератор иконок расширения: рисует 日 на скруглённом градиентном квадрате
 * и пишет PNG без внешних зависимостей (zlib из стандартной библиотеки Node).
 *
 *   node scripts/generate-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const SIZES = [16, 32, 48, 128];
const SAMPLES = 4; // суперсэмплинг для сглаживания

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // фильтр None
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const lerp = (a, b, t) => a + (b - a) * t;

/** Скруглённый квадрат: точка внутри? */
function insideRoundedSquare(x, y, radius) {
  const min = radius;
  const max = 1 - radius;
  const cx = Math.min(Math.max(x, min), max);
  const cy = Math.min(Math.max(y, min), max);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}

/** Контур прямоугольника (кандзи 日: рамка + средняя черта). */
function insideGlyph(x, y) {
  const x0 = 0.315;
  const x1 = 0.685;
  const y0 = 0.2;
  const y1 = 0.8;
  const w = 0.072;

  if (x < x0 || x > x1 || y < y0 || y > y1) return false;

  const onFrame = x <= x0 + w || x >= x1 - w || y <= y0 + w || y >= y1 - w;
  const onMiddle = Math.abs(y - (y0 + y1) / 2) <= w / 2;
  return onFrame || onMiddle;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = 0.22;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let bgHits = 0;
      let glyphHits = 0;

      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = (px + (sx + 0.5) / SAMPLES) / size;
          const y = (py + (sy + 0.5) / SAMPLES) / size;
          if (!insideRoundedSquare(x, y, radius)) continue;
          bgHits += 1;
          if (insideGlyph(x, y)) glyphHits += 1;
        }
      }

      const total = SAMPLES * SAMPLES;
      const alpha = bgHits / total;
      const glyph = glyphHits / total;
      const t = (px / size + py / size) / 2;

      // Градиент фона: тёмно-синий -> акцентный синий.
      const bg = [lerp(38, 91, t), lerp(58, 141, t), lerp(140, 239, t)];
      const fg = [255, 250, 235];
      const mix = alpha > 0 ? glyph / alpha : 0;

      const offset = (py * size + px) * 4;
      rgba[offset] = Math.round(lerp(bg[0], fg[0], mix));
      rgba[offset + 1] = Math.round(lerp(bg[1], fg[1], mix));
      rgba[offset + 2] = Math.round(lerp(bg[2], fg[2], mix));
      rgba[offset + 3] = Math.round(alpha * 255);
    }
  }

  return encodePng(size, rgba);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const file = resolve(OUT_DIR, `icon${size}.png`);
  writeFileSync(file, renderIcon(size));
  console.log(`icon${size}.png — ok`);
}
