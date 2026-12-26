import { NextResponse } from "next/server";
import { ResolveConflictInputSchema } from "@kaoyan-open/kernel-schema";
import { getDb, resolveAttemptConflict } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, ResolveConflictInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const db = getDb();
    const res = resolveAttemptConflict(db, guarded.data);
    if (!res) {
      return NextResponse.json({ ok: false, error: "未找到对应的冲突记录" }, { status: 404 });
    }
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "处理冲突失败" },
      { status: 400 },
    );
  }
}
