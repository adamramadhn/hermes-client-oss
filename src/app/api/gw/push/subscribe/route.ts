import { NextRequest, NextResponse } from "next/server";

import { parseSubscription, upsertSubscription } from "@/lib/push/store";

/** POST /api/gw/push/subscribe — body: PushSubscription.toJSON(). Upsert by endpoint. */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, reason: "invalid JSON body" }, { status: 400 });
  }
  const sub = parseSubscription(body);
  if (!sub) return NextResponse.json({ ok: false, reason: "invalid subscription" }, { status: 400 });
  try {
    const count = await upsertSubscription(sub);
    return NextResponse.json({ ok: true, count });
  } catch {
    return NextResponse.json({ ok: false, reason: "could not store subscription" }, { status: 500 });
  }
}

export const dynamic = "force-dynamic";
