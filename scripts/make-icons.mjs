import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(size, paint) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const px = (x, y, r, g, b) => {
    const xx = Math.round(x);
    const yy = Math.round(y);
    if (xx < 0 || yy < 0 || xx >= size || yy >= size) return;
    const i = yy * stride + 1 + xx * 4;
    raw[i] = r;
    raw[i + 1] = g;
    raw[i + 2] = b;
    raw[i + 3] = 255;
  };
  paint(px, size);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function paint(px, size) {
  const u = size / 64;
  const fill = (x, y, w, h, color) => {
    const [r, g, b] = color;
    for (let yy = y * u; yy < (y + h) * u; yy++) {
      for (let xx = x * u; xx < (x + w) * u; xx++) px(xx, yy, r, g, b);
    }
  };
  const dark = [28, 23, 19];
  const gold = [217, 174, 95];
  const leaf = [78, 154, 62];
  fill(0, 0, 64, 64, dark);
  fill(18, 8, 28, 3.2, gold);
  fill(20, 11.2, 24, 2.2, gold);
  fill(8, 18, 12, 26, gold);
  fill(44, 18, 12, 26, gold);
  fill(20, 15, 24, 32, gold);
  fill(24.5, 19, 15, 23, dark);
  fill(24.5, 19, 5, 23, gold);
  fill(24.5, 36, 15, 6, gold);
  fill(20, 47, 24, 2, gold);
  fill(22, 49.2, 6, 4, gold);
  fill(36, 49.2, 6, 4, gold);
  fill(32, 28, 12, 10, leaf);
}

mkdirSync("icons", { recursive: true });
for (const size of [180, 192, 512]) {
  writeFileSync(`icons/icon-${size}.png`, png(size, paint));
}
