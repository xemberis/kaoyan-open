import { NextResponse } from "next/server";
import { ConflictError, PracticeAttemptInputSchema, PracticeContentChangedError } from "@kaoyan-open/kernel-schema";
import { getDb, submitPracticeAttempt } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, PracticeAttemptInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    return NextResponse.json(submitPracticeAttempt(getDb(), guarded.data));
  } catch (err) {
    if (err instanceof ConflictError) {
      return NextResponse.json(
        {
          ok: false,
          conflict: true,
          conflict_id: err.conflictId,
          existing_attempt_id: err.existingAttemptId,
          error: err.message,
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "提交作答失败" },
      { status: err instanceof PracticeContentChangedError ? 409 : 400 },
    );
  }
}
