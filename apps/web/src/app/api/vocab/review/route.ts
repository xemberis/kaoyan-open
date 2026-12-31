import { NextResponse } from "next/server";
import { VocabReviewInputSchema } from "@kaoyan-open/kernel-schema";
import {
  getDb, getVocabSnapshot, submitVocabReview, VocabCardChangedError, VocabProgressConflictError,
} from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

function staleCardResponse(error = new VocabCardChangedError()) {
  return NextResponse.json({ ok: false, code: "VOCAB_CARD_STALE", error: error.message }, { status: 409 });
}

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, VocabReviewInputSchema);
  if (!guarded.ok) return guarded.response;
  const { pack_id, pack_version, pack_checksum } = guarded.data;
  if (!pack_id || !pack_version || !pack_checksum) return staleCardResponse();

  const db = getDb();
  let result;
  try {
    result = submitVocabReview(db, guarded.data);
  } catch (error) {
    if (error instanceof VocabCardChangedError) return staleCardResponse(error);
    if (error instanceof VocabProgressConflictError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 409 });
    }
    throw error;
  }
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
