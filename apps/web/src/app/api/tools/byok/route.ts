import { NextResponse } from "next/server";
import { ByokActionInputSchema } from "@kaoyan-open/kernel-schema";
import { getByokStatus, getDb, handleByokAction } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(getByokStatus(getDb()));
}

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, ByokActionInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const res = await handleByokAction(getDb(), guarded.data);
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "BYOK 请求失败" },
      { status: 400 },
    );
  }
}
