import { NextResponse } from "next/server";
import { VocabReviewInputSchema } from "@kaoyan-open/kernel-schema";
import { getDb, getVocabSnapshot, submitVocabReview } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, VocabReviewInputSchema);
  if (!guarded.ok) return guarded.response;

  const db = getDb();
  const result = submitVocabReview(db, guarded.data);
  if (!result) {
    return NextResponse.json(
      { ok: false, error: "未找到已启用的英语词条" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    ...result,
    snapshot: getVocabSnapshot(db),
  });
}
