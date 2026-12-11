import { NextRequest, NextResponse } from "next/server";

import { guardT3Link } from "@/lib/t3/link-auth";
import { addLink, isValidThreadId } from "@/lib/t3/links";

const headers = { "Cache-Control": "no-store" };

/**
 * POST /api/t3/link {session_id, thread_id, title?}
 *   → {ok: true, threads: [thread_id…]}
 *
 * Registers a Hermes-session → T3-thread link. The HERMES AGENT calls this
 * (from the host, loopback) right after `t3 thread start` — never the user by
 * hand. Requires `Authorization: Bearer <token>` (own token file, separate from
 * the widget token; see lib/t3/link-auth.ts), checked BEFORE the body is read;
 * fail-closed when the token file is missing/empty. thread_id is strictly
 * format-validated; every downstream exec uses fixed argv (no shell, no
 * interpolation).
 */
export async function POST(request: NextRequest) {
  const denied = await guardT3Link(request);
  if (denied) return denied;

  let sessionId = "";
  let threadId = "";
  let title: string | undefined;
  try {
    const body = (await request.json()) as { session_id?: unknown; thread_id?: unknown; title?: unknown };
    sessionId = typeof body.session_id === "string" ? body.session_id.trim() : "";
    threadId = typeof body.thread_id === "string" ? body.thread_id.trim() : "";
    title = typeof body.title === "string" ? body.title : undefined;
  } catch {
    return NextResponse.json({ ok: false, reason: "expected JSON" }, { status: 400, headers });
  }

  if (!sessionId || sessionId.length > 200) {
    return NextResponse.json({ ok: false, reason: "session_id wajib diisi" }, { status: 400, headers });
  }
  if (!isValidThreadId(threadId)) {
    return NextResponse.json({ ok: false, reason: "thread_id format tidak valid" }, { status: 400, headers });
  }

  const links = await addLink(sessionId, threadId, title);
  return NextResponse.json(
    { ok: true, threads: links.map((link) => link.thread_id) },
    { headers }
  );
}

export const dynamic = "force-dynamic";
