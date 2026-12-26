import { NextResponse } from "next/server";
import { PracticeDraftInputSchema } from "@kaoyan-open/kernel-schema";
import {
  clearDraftForQuestion,
  getDb,
  getDraftForQuestion,
  saveDraftForQuestion,
} from "@kaoyan-open/app-core";
import { guardWriteRequest, verifyLocalOrigin } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const questionId = searchParams.get("question_id");
  const scheduleId = searchParams.get("schedule_id");
  if (!questionId) {
    return NextResponse.json({ ok: false, error: "缺少 question_id" }, { status: 400 });
  }
  const db = getDb();
  const draft = getDraftForQuestion(db, questionId, scheduleId);
  return NextResponse.json({ ok: true, draft });
}

export async function PUT(request: Request) {
  const guarded = await guardWriteRequest(request, PracticeDraftInputSchema);
  if (!guarded.ok) return guarded.response;
  const db = getDb();
  const saved = saveDraftForQuestion(db, guarded.data);
  return NextResponse.json({ ok: true, draft: saved });
}

export async function DELETE(request: Request) {
  const csrfErr = verifyLocalOrigin(request);
  if (csrfErr) return csrfErr;
  const { searchParams } = new URL(request.url);
  const questionId = searchParams.get("question_id");
  const scheduleId = searchParams.get("schedule_id");
  if (!questionId) {
    return NextResponse.json({ ok: false, error: "缺少 question_id" }, { status: 400 });
  }
  const db = getDb();
  clearDraftForQuestion(db, questionId, scheduleId);
  return NextResponse.json({ ok: true });
}
