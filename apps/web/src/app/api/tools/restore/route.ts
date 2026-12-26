import { NextResponse } from "next/server";
import { RestoreActionInputSchema, type ExportBundle } from "@kaoyan-open/kernel-schema";
import { getDb, handleRestoreAction } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, RestoreActionInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const res = handleRestoreAction(getDb(), {
      action: guarded.data.action,
      bundle: guarded.data.bundle as ExportBundle,
      excludeNoteIds: guarded.data.excludeNoteIds,
      overwriteNewerNoteIds: guarded.data.overwriteNewerNoteIds,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "恢复校验失败" },
      { status: 400 },
    );
  }
}
