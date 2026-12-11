import { NextRequest, NextResponse } from "next/server";

import { mutateSession } from "@/lib/gateway/server";

/**
 * PATCH  /api/gw/sessions/[id]  { title }  → session.mutate rename
 * DELETE /api/gw/sessions/[id]             → session.mutate delete
 * A running session refuses delete: 409 { reason }.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let body: { title?: unknown };
  try {
    body = (await request.json()) as { title?: unknown };
  } catch {
    return NextResponse.json({ ok: false, reason: "invalid JSON body" }, { status: 400 });
  }
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
  if (!title) return NextResponse.json({ ok: false, reason: "title is required" }, { status: 400 });
  const result = await mutateSession(id, "rename", { title });
  if (!result.ok) return NextResponse.json({ ok: false, reason: result.reason }, { status: result.status });
  return NextResponse.json({ ok: true, title });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await mutateSession(id, "delete", {});
  if (!result.ok) return NextResponse.json({ ok: false, reason: result.reason }, { status: result.status });
  return NextResponse.json({ ok: true });
}

export const dynamic = "force-dynamic";
