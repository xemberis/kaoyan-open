import { NextResponse } from "next/server";
import { NoteUpsertInputSchema } from "@kaoyan-open/kernel-schema";
import {
  deleteUserNote,
  getDb,
  listNotesAndTombstones,
  upsertUserNote,
} from "@kaoyan-open/app-core";
import { guardWriteRequest, verifyLocalOrigin } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(listNotesAndTombstones(getDb()));
}

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, NoteUpsertInputSchema);
  if (!guarded.ok) return guarded.response;
  try {
    return NextResponse.json(upsertUserNote(getDb(), guarded.data));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存笔记失败" },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const csrfErr = verifyLocalOrigin(request);
  if (csrfErr) return csrfErr;
  try {
    const { searchParams } = new URL(request.url);
    const noteId = searchParams.get("note_id");
    if (!noteId) {
      return NextResponse.json({ ok: false, error: "缺少 note_id" }, { status: 400 });
    }
    const tombstone = deleteUserNote(getDb(), noteId);
    if (!tombstone) {
      return NextResponse.json({ ok: false, error: "未找到对应笔记" }, { status: 404 });
    }
    return NextResponse.json({
      ok: true,
      tombstone,
      message: "笔记已删除并写入墓碑记录。",
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "删除笔记失败" },
      { status: 400 },
    );
  }
}
