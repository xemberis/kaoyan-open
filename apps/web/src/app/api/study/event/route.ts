import { NextResponse } from "next/server";
import { StudyEventInputSchema } from "@kaoyan-open/kernel-schema";
import { getDb, recordStudyEvent } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, StudyEventInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    return NextResponse.json(recordStudyEvent(getDb(), guarded.data));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "事件记录失败" },
      { status: 400 },
    );
  }
}
