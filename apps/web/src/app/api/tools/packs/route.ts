import { NextResponse } from "next/server";
import { PackActionInputSchema, type ContentPackBundle } from "@kaoyan-open/kernel-schema";
import { getDb, handlePackAction, listPacksFormatted } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ packs: listPacksFormatted(getDb()) });
}

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, PackActionInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const res = handlePackAction(getDb(), {
      action: guarded.data.action,
      pack_id: guarded.data.pack_id,
      enabled: guarded.data.enabled,
      bundle: guarded.data.bundle as ContentPackBundle | undefined,
      autoComputeChecksum: guarded.data.autoComputeChecksum,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "内容包操作失败" },
      { status: 400 },
    );
  }
}
