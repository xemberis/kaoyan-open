import { NextResponse } from "next/server";
import {
  exportUserBackupJson,
  exportUserBackupMarkdown,
  getDb,
} from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const format = searchParams.get("format");
  const db = getDb();
  if (format === "markdown" || format === "md") {
    const md = exportUserBackupMarkdown(db);
    return new NextResponse(md, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="kaoyan-open-notes-checklist.md"`,
      },
    });
  }
  return NextResponse.json(exportUserBackupJson(db));
}
