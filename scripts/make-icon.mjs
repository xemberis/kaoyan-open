import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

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
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const r = size * 0.22;
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      // Rounded square mask
      const dx = Math.max(r - x, 0, x - (size - 1 - r));
      const dy = Math.max(r - y, 0, y - (size - 1 - r));
      const inside = dx * dx + dy * dy <= r * r;
      if (!inside) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      // Scholarly indigo gradient (#4C3596 -> #2F1F6B)
      const t = (x + y) / (2 * size);
      let cr = Math.round(76 * (1 - t) + 47 * t);
      let cg = Math.round(53 * (1 - t) + 31 * t);
      let cb = Math.round(150 * (1 - t) + 107 * t);

      // Draw crisp warm-white open book / checklist emblem in center
      const nx = x / size;
      const ny = y / size;
      const inBookFrame =
        nx >= 0.24 &&
        nx <= 0.76 &&
        ny >= 0.22 &&
        ny <= 0.78 &&
        (nx <= 0.30 || nx >= 0.70 || ny <= 0.28 || ny >= 0.72 || Math.abs(nx - 0.5) <= 0.025);
      const inLine1 = nx >= 0.35 && nx <= 0.45 && ny >= 0.38 && ny <= 0.43;
      const inLine2 = nx >= 0.35 && nx <= 0.45 && ny >= 0.50 && ny <= 0.55;
      const inCheck = nx >= 0.56 && nx <= 0.66 && ny >= 0.44 && ny <= 0.58;

      if (inBookFrame || inLine1 || inLine2) {
        cr = 250;
        cg = 249;
        cb = 246;
      } else if (inCheck) {
        cr = 122;
        cg = 224;
        cb = 186;
      }

      raw[idx] = cr;
      raw[idx + 1] = cg;
      raw[idx + 2] = cb;
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function buildIco(sizes) {
  const pngs = sizes.map((s) => ({ size: s, data: renderIconPng(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(pngs.length, 4);

  const dirEntries = [];
  let offset = 6 + pngs.length * 16;
  for (const item of pngs) {
    const entry = Buffer.alloc(16);
    entry[0] = item.size >= 256 ? 0 : item.size;
    entry[1] = item.size >= 256 ? 0 : item.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(item.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += item.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngs.map((p) => p.data)]);
}

const outPath = path.resolve(
  process.cwd(),
  "apps",
  "web",
  "public",
  "kaoyan-open.ico",
);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, buildIco([16, 32, 48, 256]));
console.log("[make-icon] Generated:", path.relative(process.cwd(), outPath));
