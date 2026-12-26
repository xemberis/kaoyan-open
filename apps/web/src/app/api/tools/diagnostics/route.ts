import { NextResponse } from "next/server";
import { DiagnosticsActionInputSchema } from "@kaoyan-open/kernel-schema";
import {
  getDb,
  getDiagnosticsSnapshot,
  rebuildAllFtsIndexes,
  runSafeCacheCleanFromTools,
} from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = getDb();
  return NextResponse.json(getDiagnosticsSnapshot(db));
}

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, DiagnosticsActionInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const db = getDb();
    if (guarded.data.action === "clean_caches") {
      return NextResponse.json(runSafeCacheCleanFromTools());
    }
    if (guarded.data.action === "rebuild_fts") {
      return NextResponse.json(rebuildAllFtsIndexes(db));
    }
    return NextResponse.json({ ok: true, diagnostics: getDiagnosticsSnapshot(db) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "诊断操作失败" },
      { status: 400 },
    );
  }
}
