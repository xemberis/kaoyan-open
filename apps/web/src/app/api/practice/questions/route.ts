import { NextResponse } from "next/server";
import { getDb, getPracticeSnapshot } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  return NextResponse.json(
    getPracticeSnapshot(getDb(), {
      questionId: searchParams.get("question_id"),
      scheduleId: searchParams.get("schedule_id"),
    }),
  );
}
