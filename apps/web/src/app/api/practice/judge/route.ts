import { NextResponse } from "next/server";
import { PracticeContentChangedError, PracticeJudgeInputSchema } from "@kaoyan-open/kernel-schema";
import { getDb, submitPracticeJudgment } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, PracticeJudgeInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const res = submitPracticeJudgment(getDb(), guarded.data);
    if (!res) {
      return NextResponse.json(
        { ok: false, error: "未找到对应的作答记录" },
        { status: 404 },
      );
    }
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存核对结果失败" },
      { status: err instanceof PracticeContentChangedError ? 409 : 400 },
    );
  }
}
