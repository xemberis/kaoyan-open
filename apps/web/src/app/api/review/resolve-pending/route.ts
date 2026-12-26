import { NextResponse } from "next/server";
import { ResolvePendingInputSchema } from "@kaoyan-open/kernel-schema";
import { getDb, resolvePendingJudgment } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, ResolvePendingInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const db = getDb();
    const res = resolvePendingJudgment(db, guarded.data);
    if (!res) {
      return NextResponse.json({ ok: false, error: "未找到对应的作答记录" }, { status: 404 });
    }
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "解除待核失败" },
      { status: 400 },
    );
  }
}
