import { NextRequest, NextResponse } from "next/server";

import { classify, fetchGatewaySessions, getGatewayManager } from "@/lib/gateway/server";
import { buildDefaultSessionTitle } from "@/lib/session-title";

/**
 * The gateway de-duplicates sessions by title, so a blank or constant title
 * hands back the SAME session_id on every create. Every default title must
 * therefore carry a timestamp plus a random suffix (see lib/session-title).
 */
const GENERIC_TITLES = new Set([
  "",
  "new session",
  "new chat",
  "sesi baru",
  "untitled",
]);

function isGenericTitle(title: string | undefined): boolean {
  return GENERIC_TITLES.has((title ?? "").trim().toLowerCase());
}

/**
 * GET /api/gw/sessions — real session list (all profiles, cron excluded).
 * The client falls back to mock data on failure.
 */
export async function GET() {
  const result = await fetchGatewaySessions();
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.reason },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    { ok: true, sessions: result.data.sessions ?? [] },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * POST /api/gw/sessions — create a session via the WS RPC `session.create`.
 * Body: { title?: string } — an omitted/blank/generic title is replaced by a
 * unique default, otherwise the gateway would return an existing session.
 */
export async function POST(request: NextRequest) {
  let body: { title?: string } = {};
  try {
    body = (await request.json()) as { title?: string };
  } catch {
    // Empty body is fine — title optional.
  }

  const requestedTitle = body.title?.trim() ?? "";
  const title = isGenericTitle(requestedTitle) ? buildDefaultSessionTitle() : requestedTitle;

  const manager = getGatewayManager();
  manager.ensureConnected();
  try {
    const result = (await manager.rpc(
      "session.create",
      {
        title,
      },
      30_000
    )) as { session_id?: string } | null;

    const sessionId = result?.session_id;
    if (!sessionId) {
      return NextResponse.json(
        { ok: false, reason: "gateway returned no session id" },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, session_id: sessionId, title });
  } catch (error) {
    // Pass through the gateway's refusal (error.data.reason / error.message)
    // so failures are diagnosable; the UI still shows a friendly toast.
    const failure = classify(error);
    console.error("[gw] session.create failed:", failure.reason);
    return NextResponse.json({ ok: false, reason: failure.reason }, { status: failure.status });
  }
}

export const dynamic = "force-dynamic";
