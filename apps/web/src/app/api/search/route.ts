import { NextResponse } from "next/server";
import { getDb, searchWorkspace } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") ?? "";
  const db = getDb();
  return NextResponse.json(searchWorkspace(db, q));
}
