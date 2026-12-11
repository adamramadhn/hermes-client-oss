import { NextResponse } from "next/server";

import { fetchModelOptions } from "@/lib/gateway/server";

/** GET /api/gw/model/options — grouped per-provider model lists + current model. */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  const result = await fetchModelOptions();
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.reason },
      { status: result.status === 0 ? 502 : result.status, headers }
    );
  }
  return NextResponse.json(
    {
      ok: true,
      providers: result.data.providers ?? [],
      model: result.data.model ?? "",
      provider: result.data.provider ?? "",
    },
    { headers }
  );
}

export const dynamic = "force-dynamic";
