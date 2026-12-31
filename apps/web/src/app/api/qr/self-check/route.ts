import { NextResponse } from "next/server";
import { ConflictError, PracticeContentChangedError, QrSelfCheckInputSchema } from "@kaoyan-open/kernel-schema";
import { getDb, submitQrPaperSelfCheck } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, QrSelfCheckInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const db = getDb();
    const res = submitQrPaperSelfCheck(db, guarded.data);
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "纸笔自核记录失败" },
      { status: err instanceof PracticeContentChangedError || err instanceof ConflictError ? 409 : 400 },
    );
  }
}
