import { NextResponse } from "next/server";
import { getDb, getVocabSnapshot } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q") ?? "";
  const filterParam = searchParams.get("filter");
  const filter =
    filterParam === "syllabus" ||
    filterParam === "cleared_example" ||
    filterParam === "redacted_example" ||
    filterParam === "mastered"
      ? filterParam
      : "all";
  const limitRaw = Number(searchParams.get("limit") || 40);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 40;

  return NextResponse.json(
    getVocabSnapshot(getDb(), { query, filter, limit }),
  );
}
