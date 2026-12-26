import { NextResponse } from "next/server";
import { getDb, getHealthSummary } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(getHealthSummary(getDb()));
}
