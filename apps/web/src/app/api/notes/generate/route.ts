import { NextResponse } from "next/server";
import { NoteGenerateInputSchema } from "@kaoyan-open/kernel-schema";
import {
  getDb,
  getNoteStudioSnapshot,
  handleNoteGeneration,
} from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(getNoteStudioSnapshot(getDb()));
}

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, NoteGenerateInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const res = await handleNoteGeneration(getDb(), guarded.data);
    if (res && "blockedByGuard" in res && res.blockedByGuard) {
      return NextResponse.json(res, { status: 400 });
    }
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "笔记生成请求失败" },
      { status: 400 },
    );
  }
}
