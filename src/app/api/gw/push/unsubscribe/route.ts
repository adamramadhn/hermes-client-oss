import { NextRequest, NextResponse } from "next/server";

import { removeSubscriptions } from "@/lib/push/store";

/** POST /api/gw/push/unsubscribe — body: { endpoint }. Removes that subscription. */
export async function POST(request: NextRequest) {
  let body: { endpoint?: unknown };
  try {
    body = (await request.json()) as { endpoint?: unknown };
  } catch {
    return NextResponse.json({ ok: false, reason: "invalid JSON body" }, { status: 400 });
  }
  if (typeof body.endpoint !== "string" || !body.endpoint) {
    return NextResponse.json({ ok: false, reason: "endpoint is required" }, { status: 400 });
  }
  try {
    await removeSubscriptions([body.endpoint]);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false, reason: "could not update subscriptions" }, { status: 500 });
  }
}

export const dynamic = "force-dynamic";
