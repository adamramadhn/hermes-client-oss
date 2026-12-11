import { NextRequest, NextResponse } from "next/server";

import { setGatewayModel } from "@/lib/gateway/server";

const headers = { "Cache-Control": "no-store" };

/**
 * POST /api/gw/model/set — assign the main-slot model.
 * Body: {provider, model, confirm_expensive_model?} — scope is pinned to "main".
 *
 * The gateway's HTTP-200 `{ok:false, confirm_required:true, confirm_message}`
 * refusal is FORWARDED VERBATIM (it's a question to the user, not a proxy
 * failure); the client re-posts with confirm_expensive_model:true. Non-2xx
 * refusals surface the gateway's own reason (FastAPI `detail`), never a
 * generic "gateway error".
 */
export async function POST(request: NextRequest) {
  let body: { provider?: unknown; model?: unknown; confirm_expensive_model?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    // Empty/malformed body → validated below.
  }

  const provider = typeof body.provider === "string" ? body.provider.trim() : "";
  const model = typeof body.model === "string" ? body.model.trim() : "";
  const confirmExpensive = body.confirm_expensive_model === true;

  if (!provider || !model) {
    return NextResponse.json(
      { ok: false, reason: "provider dan model wajib diisi" },
      { status: 400, headers }
    );
  }

  const result = await setGatewayModel({
    scope: "main",
    provider,
    model,
    confirm_expensive_model: confirmExpensive,
  });

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.detail ?? result.reason },
      { status: result.status === 0 ? 502 : result.status, headers }
    );
  }
  // Pass the gateway body through untouched (ok:true … | confirm_required …).
  return NextResponse.json(result.data, { headers });
}

export const dynamic = "force-dynamic";
