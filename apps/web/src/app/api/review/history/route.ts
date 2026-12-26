import { NextResponse } from "next/server";
import { getDb, getPointHistory } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const stablePointId = searchParams.get("stable_point_id");
  const conceptId = searchParams.get("concept_id");
  if (!stablePointId) {
    return NextResponse.json({ ok: false, error: "缺少 stable_point_id" }, { status: 400 });
  }
  const db = getDb();
  return NextResponse.json(getPointHistory(db, { conceptId, stablePointId }));
}
