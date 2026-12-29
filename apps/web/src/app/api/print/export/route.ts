import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { buildExportBooklet, getDb } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

function findLocalBrowserExecutable(): string | null {
  const candidates =
    process.platform === "win32"
      ? [
          path.join(process.env["PROGRAMFILES(X86)"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(process.env["PROGRAMFILES"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(process.env["PROGRAMFILES"] || "", "Google", "Chrome", "Application", "chrome.exe"),
          path.join(process.env["PROGRAMFILES(X86)"] || "", "Google", "Chrome", "Application", "chrome.exe"),
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          ]
        : [
            "/usr/bin/microsoft-edge",
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];
  return candidates.find((p) => p && fs.existsSync(p)) ?? null;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const format = url.searchParams.get("format") === "pdf" ? "pdf" : "docx";
  const mode = url.searchParams.get("mode") === "answers" ? "answers" : "questions";
  const filterParam = url.searchParams.get("filter");
  const filter =
    filterParam === "rewrite" ||
    filterParam === "error_tag" ||
    filterParam === "ids" ||
    filterParam === "custom"
      ? filterParam
      : "all";
  const errorTag = url.searchParams.get("error_tag") || null;
  const packId = url.searchParams.get("pack_id") || null;
  const idsRaw = url.searchParams.get("ids") || "";
  const ids = idsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const maxMinutesRaw = Number(url.searchParams.get("max_minutes") || 0);
  const maxMinutes = Number.isFinite(maxMinutesRaw) && maxMinutesRaw > 0 ? maxMinutesRaw : null;
  const lineSpaceParam = url.searchParams.get("line_space");
  const lineSpace =
    lineSpaceParam === "compact" || lineSpaceParam === "wide" ? lineSpaceParam : "standard";
  const customTitle = (url.searchParams.get("title") || "").trim().slice(0, 60) || null;

  const db = getDb();

  if (format === "docx") {
    const out = buildExportBooklet(db, {
      format: "docx",
      mode,
      filter,
      packId,
      errorTag,
      ids: ids.length > 0 ? ids : undefined,
      maxMinutes,
      lineSpace,
      customTitle,
    });
    if (!("buffer" in out) || !out.buffer) {
      return NextResponse.json({ error: "DOCX 导出失败" }, { status: 500 });
    }
    return new NextResponse(new Uint8Array(out.buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${out.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  // PDF export via local headless Edge/Chrome (100% offline, real CJK vector PDF)
  const out = buildExportBooklet(db, {
    format: "html",
    mode,
    filter,
    packId,
    errorTag,
    ids: ids.length > 0 ? ids : undefined,
    maxMinutes,
    lineSpace,
    customTitle,
  });
  if (!("html" in out) || !out.html) {
    return NextResponse.json({ error: "PDF 渲染内容生成失败" }, { status: 500 });
  }

  const browserBin = findLocalBrowserExecutable();
  if (!browserBin) {
    return NextResponse.json(
      { ok: false, fallbackBrowserPrint: true, message: "未检测到本机 Edge/Chrome，可直接使用浏览器另存为 PDF" },
      { status: 200 },
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kaoyan-pdf-"));
  const id = crypto.randomBytes(4).toString("hex");
  const htmlPath = path.join(tmpDir, `booklet-${id}.html`);
  const pdfPath = path.join(tmpDir, `booklet-${id}.pdf`);
  try {
    fs.writeFileSync(htmlPath, out.html, "utf8");
    const fileUrl = `file:///${htmlPath.replace(/\\/g, "/")}`;
    await execFileAsync(
      browserBin,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--no-pdf-header-footer",
        `--print-to-pdf=${pdfPath}`,
        fileUrl,
      ],
      { timeout: 25_000, windowsHide: true },
    );
    if (!fs.existsSync(pdfPath)) {
      return NextResponse.json(
        { ok: false, fallbackBrowserPrint: true, message: "PDF 生成超时，已切换浏览器另存为 PDF" },
        { status: 200 },
      );
    }
    const pdfBuf = fs.readFileSync(pdfPath);
    return new NextResponse(new Uint8Array(pdfBuf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${out.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { ok: false, fallbackBrowserPrint: true, message: "本机无头渲染不可用，已切换浏览器另存为 PDF" },
      { status: 200 },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
