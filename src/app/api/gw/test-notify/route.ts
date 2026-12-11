import { NextResponse } from "next/server";

import { notifyAll, ntfyConfig } from "@/lib/gateway/notifier";
import { webPushConfig } from "@/lib/push/send";

/**
 * POST /api/gw/test-notify — send a test notification to every enabled
 * channel (Web Push subscriptions; ntfy only when NTFY_ENABLED=true).
 */
export async function POST() {
  if (!webPushConfig().enabled && !ntfyConfig().enabled) {
    return NextResponse.json({ ok: false, reason: "push not configured" }, { status: 503 });
  }
  const result = await notifyAll({ title: "Test", message: "Push works", tags: ["bell"], priority: 3, url: "/" });
  if (result.webPush === 0 && !result.ntfy) {
    return NextResponse.json({ ok: false, reason: "no subscribed device — turn on the bell first" }, { status: 409 });
  }
  return NextResponse.json({ ok: true, devices: result.webPush });
}

export const dynamic = "force-dynamic";
