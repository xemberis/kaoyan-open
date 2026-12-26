import { NextResponse } from "next/server";
import { DeloadActionInputSchema } from "@kaoyan-open/kernel-schema";
import { executeDeloadAction, getDb } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, DeloadActionInputSchema);
  if (!guarded.ok) return guarded.response;
  const db = getDb();
  const res = executeDeloadAction(db, guarded.data.action);
  return NextResponse.json(res);
}
