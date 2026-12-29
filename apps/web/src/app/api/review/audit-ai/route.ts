import { NextResponse } from "next/server";
import { ReviewAiAuditInputSchema } from "@kaoyan-open/kernel-schema";
import { auditReviewAiText } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, ReviewAiAuditInputSchema);
  if (!guarded.ok) return guarded.response;
  const audit = auditReviewAiText(guarded.data.text);
  return NextResponse.json({ ok: true, audit });
}
