import { NextResponse } from "next/server";
import { QrResolveInputSchema } from "@kaoyan-open/kernel-schema";
import { getDb, resolveQrPayload } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, QrResolveInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    return NextResponse.json(resolveQrPayload(getDb(), guarded.data.payload));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "二维码解析失败" },
      { status: 400 },
    );
  }
}
