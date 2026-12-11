import { NextResponse } from "next/server";

import { webPushConfig } from "@/lib/push/send";

/** GET /api/gw/push/vapid — the VAPID PUBLIC key only (applicationServerKey). */
export function GET() {
  const { publicKey, enabled } = webPushConfig();
  if (!enabled) return NextResponse.json({ ok: false, reason: "web push not configured" }, { status: 503 });
  return NextResponse.json({ ok: true, publicKey }, { headers: { "Cache-Control": "no-store" } });
}

export const dynamic = "force-dynamic";
