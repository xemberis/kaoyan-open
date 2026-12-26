import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb, savePointReminder } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

const ReminderSchema = z.object({
  stable_point_id: z.string().min(1).max(160),
  content: z.string().max(400),
});

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, ReminderSchema);
  if (!guarded.ok) return guarded.response;
  const db = getDb();
  const res = savePointReminder(db, guarded.data.stable_point_id, guarded.data.content);
  return NextResponse.json(res);
}
