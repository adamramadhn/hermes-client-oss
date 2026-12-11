import { NextRequest, NextResponse } from "next/server";

import { runControl } from "@/lib/gateway/control";

/**
 * POST /api/gw/control — session-control RPCs over the manager WebSocket.
 * Action table + wire contract: lib/gateway/control.ts (shared with the
 * widget action API, /api/widget/action).
 */
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, reason: "invalid JSON body" }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action : "";
  const outcome = await runControl(action, body);
  if (outcome.ok) return NextResponse.json({ ok: true, result: outcome.result });
  return NextResponse.json(
    { ok: false, reason: outcome.reason },
    { status: outcome.kind === "unknown_action" ? 400 : 502 }
  );
}

export const dynamic = "force-dynamic";
