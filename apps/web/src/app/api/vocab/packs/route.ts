import { NextResponse } from "next/server";
import { VocabPackActionInputSchema } from "@kaoyan-open/kernel-schema";
import {
  getDb,
  listOptionalVocabPacks,
  mountOptionalVocabPack,
  toggleOptionalVocabPack,
} from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    ok: true,
    packs: listOptionalVocabPacks(getDb()),
  });
}

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, VocabPackActionInputSchema);
  if (!guarded.ok) return guarded.response;

  const db = getDb();
  const { action, pack_id, enabled } = guarded.data;
  try {
    if (action === "mount") {
      const res = mountOptionalVocabPack(db, pack_id);
      return NextResponse.json({
        ...res,
        packs: listOptionalVocabPacks(db),
      });
    }
    const res = toggleOptionalVocabPack(db, pack_id, Boolean(enabled));
    return NextResponse.json({
      ...res,
      packs: listOptionalVocabPacks(db),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
