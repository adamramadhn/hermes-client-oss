import { NextResponse } from "next/server";

import { collectWidgetSummary } from "@/lib/widget/collect";

/**
 * GET /api/gw/widget — the compact /widget page's data (same-origin, behind
 * the normal app auth like every /api/gw/* route; NO bearer). Same summary as
 * /api/widget/summary, plus each approval's execution_generation so the page
 * can answer it through /api/gw/control.
 */
export async function GET() {
  const result = await collectWidgetSummary();
  if (!result.ok) {
    return NextResponse.json({ ok: false, reason: result.reason }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json(result.summary, { headers: { "Cache-Control": "no-store" } });
}

export const dynamic = "force-dynamic";
