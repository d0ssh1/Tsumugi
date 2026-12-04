/**
 * Генератор иконок Wakaru: японские скобки 「」 по углам тёмного скруглённого
 * квадрата и точка между ними — выделенный фрагмент, который сейчас разберут.
 * Пишет PNG без внешних зависимостей (zlib из стандартной библиотеки Node).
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

/** Скруглённый квадрат: точка внутри? */
function insideRoundedSquare(x, y, radius) {
  const min = radius;
  const max = 1 - radius;
  const cx = Math.min(Math.max(x, min), max);
  const cy = Math.min(Math.max(y, min), max);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}

/** Расстояние от точки до отрезка — по нему рисуются штрихи со скруглёнными концами. */
function distanceToSegment(x, y, [x1, y1, x2, y2]) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

/** Скобки 「 и 」 в координатах 0..128: по два штриха на уголок. */
const BRACKETS = [
  [38, 34, 58, 34],
  [38, 34, 38, 60],
  [90, 94, 70, 94],
  [90, 94, 90, 68],
].map((segment) => segment.map((value) => value / 128));

/**
 * На мелких размерах штрих толще, а точка крупнее или убрана совсем: иначе на
 * панели браузера скобки растворяются в фоне, а точка превращается в пятно.
 */
const STYLE = {
  16: { stroke: 16, dot: 0 },
  32: { stroke: 13, dot: 10 },
  48: { stroke: 12, dot: 9 },
  128: { stroke: 11, dot: 8 },
};

const BACKGROUND = [20, 23, 31]; // #14171F — фон тултипа
const ACCENT = [252, 215, 80]; // #FCD750 — акцент тултипа
const DOT = [244, 241, 230]; // #F4F1E6

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = 30 / 128;
  const { stroke, dot } = STYLE[size];
  const half = stroke / 2 / 128;
  const dotRadius = dot / 128;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let bgHits = 0;
      let accentHits = 0;
      let dotHits = 0;

      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = (px + (sx + 0.5) / SAMPLES) / size;
          const y = (py + (sy + 0.5) / SAMPLES) / size;
          if (!insideRoundedSquare(x, y, radius)) continue;
          bgHits += 1;
          if (BRACKETS.some((segment) => distanceToSegment(x, y, segment) <= half)) accentHits += 1;
          else if (dotRadius > 0 && Math.hypot(x - 0.5, y - 0.5) <= dotRadius) dotHits += 1;
        }
      }

      const offset = (py * size + px) * 4;
      if (bgHits === 0) continue;
      const a = accentHits / bgHits;
      const d = dotHits / bgHits;
      for (let channel = 0; channel < 3; channel += 1) {
        const base = BACKGROUND[channel] * (1 - a - d) + ACCENT[channel] * a + DOT[channel] * d;
        rgba[offset + channel] = Math.round(base);
      }
      rgba[offset + 3] = Math.round((bgHits / (SAMPLES * SAMPLES)) * 255);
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
