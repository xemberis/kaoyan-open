import zlib from "node:zlib";
import { renderQrRgba } from "./qr-svg";

export interface ExportBookletRubric {
  stable_point_id: string;
  title: string;
  rule_text: string;
  weight: number | null;
  accept_examples: string[];
  reject_examples: string[];
  evidence_locator: string;
}

export interface ExportBookletItem {
  question_id: string;
  question_version: string;
  stem: string;
  reference_answer: string;
  rubrics: ExportBookletRubric[];
}

export interface ExportBookletInput {
  mode: "questions" | "answers";
  title: string;
  subtitle: string;
  lineSpace: "compact" | "standard" | "wide";
  batchQrPayload: string | null;
  batchQrSvg: string | null;
  items: ExportBookletItem[];
}

const MANUAL_CHECK_HINT = "本卷题目超出统一核对码容量。请在「扫码核对」打开「无码选题核对」，按卷面题号逐题核对。";

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatMathHtml(raw: string): string {
  return escapeHtml(raw)
    .replace(/r_xx/g, "<i>r</i><sub>xx</sub>")
    .replace(/r_tt/g, "<i>r</i><sub>tt</sub>")
    .replace(/r_ab/g, "<i>r</i><sub>ab</sub>")
    .replace(/r_hh/g, "<i>r</i><sub>hh</sub>")
    .replace(/r_kk/g, "<i>r</i><sub>kk</sub>")
    .replace(/r_xy/g, "<i>r</i><sub>xy</sub>")
    .replace(/S_X\^2/g, "<i>S</i><sub>X</sub><sup>2</sup>")
    .replace(/S_T\^2/g, "<i>S</i><sub>T</sub><sup>2</sup>")
    .replace(/S_E\^2/g, "<i>S</i><sub>E</sub><sup>2</sup>")
    .replace(/S_X/g, "<i>S</i><sub>X</sub>")
    .replace(/r\^2/g, "<i>r</i><sup>2</sup>");
}

// ---------- Pure-TS CRC32 + Minimal PNG Encoder (for embedding crisp Batch QR in DOCX) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, data, crcBuf]);
}

function encodeRgbaToPng(rgba: Uint8ClampedArray, width: number, height: number): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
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
    raw[y * (stride + 1)] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

// ---------- Pure-TS Standard ZIP Builder (DEFLATE + CRC32, zero external deps) ----------
interface ZipEntry {
  name: string;
  data: Buffer;
}

function buildZipBuffer(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 6 });
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function wp(
  text: string,
  opts: {
    bold?: boolean;
    sizeHalfPt?: number;
    color?: string;
    spaceBefore?: number;
    spaceAfter?: number;
    borderBottom?: boolean;
  } = {},
): string {
  const pPr: string[] = [];
  if (opts.spaceBefore !== undefined || opts.spaceAfter !== undefined) {
    pPr.push(
      `<w:spacing w:before="${opts.spaceBefore ?? 0}" w:after="${opts.spaceAfter ?? 80}" w:line="320" w:lineRule="auto"/>`,
    );
  }
  if (opts.borderBottom) {
    pPr.push(`<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="CCCCCC"/></w:pBdr>`);
  }
  const rPr: string[] = [
    `<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>`,
  ];
  if (opts.bold) rPr.push("<w:b/>");
  if (opts.sizeHalfPt) rPr.push(`<w:sz w:val="${opts.sizeHalfPt}"/><w:szCs w:val="${opts.sizeHalfPt}"/>`);
  if (opts.color) rPr.push(`<w:color w:val="${opts.color}"/>`);

  return `<w:p>${pPr.length ? `<w:pPr>${pPr.join("")}</w:pPr>` : ""}<w:r><w:rPr>${rPr.join("")}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function qrDrawingXml(relId: string, sizeEmu = 1_150_000): string {
  return `<w:p><w:pPr><w:spacing w:before="40" w:after="60"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${sizeEmu}" cy="${sizeEmu}"/><wp:docPr id="1" name="BatchQR"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="batch-qr.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${sizeEmu}" cy="${sizeEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

/**
 * Generates a 100% valid, offline OOXML .docx buffer (Word / WPS compatible).
 * Question mode omits reference answers and embeds one unified QR when it fits.
 */
export function buildBookletDocxBuffer(input: ExportBookletInput): Buffer {
  const qrPayload = input.mode === "questions" ? input.batchQrPayload : null;
  let qrPngBuf: Buffer | null = null;
  if (qrPayload) {
    let rgba: ReturnType<typeof renderQrRgba> | null = null;
    try {
      rgba = renderQrRgba(qrPayload, { scale: 5, marginModules: 4 });
    } catch {
      // The full paper booklet is still usable when the unified code cannot fit.
    }
    if (rgba) qrPngBuf = encodeRgbaToPng(rgba.data, rgba.width, rgba.height);
  }

  const bodyParts: string[] = [];
  bodyParts.push(wp(input.title, { bold: true, sizeHalfPt: 34, color: "1D2128", spaceAfter: 60 }));
  bodyParts.push(
    wp(input.subtitle, { sizeHalfPt: 19, color: "5B6270", spaceAfter: 120, borderBottom: true }),
  );

  if (qrPngBuf) {
    bodyParts.push(
      wp("本卷统一核对二维码（写完后扫一次即可核对全部题目，不含答案与隐私）：", {
        bold: true,
        sizeHalfPt: 19,
        color: "2C437A",
        spaceBefore: 80,
        spaceAfter: 40,
      }),
    );
    bodyParts.push(qrDrawingXml("rIdQr"));
  } else if (qrPayload) {
    bodyParts.push(wp(MANUAL_CHECK_HINT, { sizeHalfPt: 19, color: "5B6270", spaceAfter: 60 }));
  }

  const blankLines = input.lineSpace === "compact" ? 4 : input.lineSpace === "wide" ? 9 : 6;

  input.items.forEach((item, idx) => {
    const meta = `第 ${idx + 1} 题 · ${item.question_id} · 题版 ${item.question_version}`;
    if (input.mode === "questions") {
      bodyParts.push(
        wp(`${meta}    [ □ 命中  □ 遗漏  □ 待核  |  用时 ____ 分 ]`, {
          bold: true,
          sizeHalfPt: 19,
          color: "4B5261",
          spaceBefore: 160,
          spaceAfter: 60,
        }),
      );
      bodyParts.push(wp(item.stem, { sizeHalfPt: 22, color: "1D2128", spaceAfter: 100 }));
      for (let l = 0; l < blankLines; l++) {
        bodyParts.push(wp(" ", { sizeHalfPt: 20, spaceAfter: 140, borderBottom: true }));
      }
    } else {
      bodyParts.push(
        wp(meta, { bold: true, sizeHalfPt: 20, color: "2C437A", spaceBefore: 180, spaceAfter: 60 }),
      );
      bodyParts.push(wp(`题干：${item.stem}`, { sizeHalfPt: 21, color: "1D2128", spaceAfter: 80 }));
      bodyParts.push(
        wp(`参考答案：${item.reference_answer}`, {
          bold: true,
          sizeHalfPt: 21,
          color: "2F6B55",
          spaceAfter: 80,
        }),
      );
      item.rubrics.forEach((r, rIdx) => {
        const w = r.weight !== null ? `${r.weight} 分` : "逐点计数";
        bodyParts.push(
          wp(`  ${rIdx + 1}. 【${r.title}】（${w}）${r.rule_text}`, {
            sizeHalfPt: 19,
            color: "1D2128",
            spaceAfter: 40,
          }),
        );
        if (r.accept_examples.length > 0) {
          bodyParts.push(
            wp(`     可算对：${r.accept_examples.join("；")}`, {
              sizeHalfPt: 18,
              color: "4B5261",
              spaceAfter: 30,
            }),
          );
        }
        if (r.reject_examples.length > 0) {
          bodyParts.push(
            wp(`     不算对：${r.reject_examples.join("；")}`, {
              sizeHalfPt: 18,
              color: "7B8292",
              spaceAfter: 40,
            }),
          );
        }
      });
    }
  });

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyParts.join("\n    ")}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${qrPngBuf ? '<Default Extension="png" ContentType="image/png"/>' : ""}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${qrPngBuf ? '<Relationship Id="rIdQr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/batch-qr.png"/>' : ""}
</Relationships>`;

  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rootRelsXml, "utf8") },
    { name: "word/_rels/document.xml.rels", data: Buffer.from(docRelsXml, "utf8") },
    { name: "word/document.xml", data: Buffer.from(documentXml, "utf8") },
  ];
  if (qrPngBuf) {
    entries.push({ name: "word/media/batch-qr.png", data: qrPngBuf });
  }
  return buildZipBuffer(entries);
}

/**
 * Generates self-contained offline A4 HTML suitable for headless browser PDF rendering.
 */
export function buildBookletPrintHtml(input: ExportBookletInput): string {
  const lineHeightMm = input.lineSpace === "compact" ? 32 : input.lineSpace === "wide" ? 68 : 48;
  const itemsHtml = input.items
    .map((item, idx) => {
      if (input.mode === "questions") {
        return `<section class="item">
          <div class="meta-row">
            <span class="meta">第 ${idx + 1} 题 · ${escapeHtml(item.question_id)} · 题版 ${escapeHtml(item.question_version)}</span>
            <span class="check-box">□ 命中 &nbsp; □ 遗漏 &nbsp; □ 待核 ｜ 用时 ____ 分</span>
          </div>
          <p class="stem">${formatMathHtml(item.stem)}</p>
          <div class="lines" style="height:${lineHeightMm}mm"></div>
        </section>`;
      }
      const rows = item.rubrics
        .map(
          (r) => `<tr>
            <td><strong>${escapeHtml(r.title)}</strong></td>
            <td>
              <div>${formatMathHtml(r.rule_text)}</div>
              <div class="sub">可算对：${escapeHtml(r.accept_examples.join("；"))}</div>
              <div class="sub">不算对：${escapeHtml(r.reject_examples.join("；"))}</div>
            </td>
            <td class="num">${r.weight !== null ? `${r.weight} 分` : "逐点计数"}</td>
          </tr>`,
        )
        .join("");
      return `<section class="item">
        <div class="meta">第 ${idx + 1} 题 · ${escapeHtml(item.question_id)} · 题版 ${escapeHtml(item.question_version)}</div>
        <p class="stem">${formatMathHtml(item.stem)}</p>
        <div class="answer"><strong>参考答案：</strong>${formatMathHtml(item.reference_answer)}</div>
        <table><thead><tr><th style="width:22%">采分点</th><th>判定规则与正反例</th><th style="width:12%">分值</th></tr></thead><tbody>${rows}</tbody></table>
      </section>`;
    })
    .join("\n");

  const qrBlock =
    input.mode === "questions" && input.batchQrSvg
      ? `<div class="qr-box">${input.batchQrSvg}<div class="qr-cap">本卷统一核对码<br/>扫一次核对全部 ${input.items.length} 题</div></div>`
      : input.mode === "questions" && input.batchQrPayload
        ? `<div class="subtitle">${escapeHtml(MANUAL_CHECK_HINT)}</div>`
        : "";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(input.title)}</title>
<style>
  @page { size: A4; margin: 14mm 15mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; color: #1d2128; font-size: 13px; line-height: 1.75; }
  header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #1d2128; padding-bottom: 10px; margin-bottom: 16px; }
  h1 { margin: 0 0 4px; font-size: 19px; font-family: "Songti SC", "SimSun", serif; }
  .subtitle { color: #5b6270; font-size: 11.5px; }
  .qr-box { text-align: center; flex-shrink: 0; border: 1px solid #d7d4ce; border-radius: 6px; padding: 6px; }
  .qr-box svg { width: 86px; height: 86px; display: block; margin: 0 auto; }
  .qr-cap { font-size: 10px; color: #5b6270; line-height: 1.35; margin-top: 4px; }
  .item { break-inside: avoid; padding-bottom: 14px; margin-bottom: 14px; border-bottom: 1px solid #e3e1dc; }
  .item:last-child { border-bottom: 0; }
  .meta-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
  .meta { font-size: 11px; color: #5b6270; }
  .check-box { border: 1px solid #c5c2bc; border-radius: 4px; padding: 2px 7px; font-size: 10.5px; color: #4b5261; white-space: nowrap; }
  .stem { margin: 0 0 8px; font-size: 14px; font-family: "Songti SC", "SimSun", serif; line-height: 1.85; }
  .lines { background: repeating-linear-gradient(to bottom, transparent 0, transparent 7.8mm, #d7d4ce 7.8mm, #d7d4ce calc(7.8mm + 1px)); }
  .answer { border-left: 3px solid #2f6b55; padding-left: 10px; margin: 8px 0 10px; font-size: 12.5px; }
  table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
  th, td { border-bottom: 1px solid #e3e1dc; padding: 5px 6px; text-align: left; vertical-align: top; }
  th { color: #5b6270; font-weight: 600; }
  .sub { font-size: 10.5px; color: #6b7280; margin-top: 2px; }
  .num { text-align: right; white-space: nowrap; }
</style>
</head>
<body>
  <header>
    <div>
      <h1>${escapeHtml(input.title)}</h1>
      <div class="subtitle">${escapeHtml(input.subtitle)}</div>
    </div>
    ${qrBlock}
  </header>
  ${itemsHtml}
</body>
</html>`;
}
