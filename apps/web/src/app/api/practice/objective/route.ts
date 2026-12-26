import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb, submitObjectiveAnswer } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

const ObjectiveSubmitSchema = z.object({
  question_id: z.string().min(1).max(120),
  picked_option: z.string().min(1).max(4),
});

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, ObjectiveSubmitSchema);
  if (!guarded.ok) return guarded.response;
  const result = submitObjectiveAnswer(getDb(), guarded.data);
  if (!result) {
    return NextResponse.json({ error: "未找到对应的客观选择题" }, { status: 404 });
  }
  return NextResponse.json(result);
}
