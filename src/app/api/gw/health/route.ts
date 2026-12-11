import { NextResponse } from "next/server";

import { fetchGatewayHealth, gatewayConfig } from "@/lib/gateway/server";
import { currentPushStatus } from "@/lib/ledger-push/status";

/**
 * GET /api/gw/health — usable-gateway probe: the public health endpoint must
 * answer AND a credential must be configured (REST/WS are token-gated even
 * though /api/health itself is public). Never exposes token values.
 *
 * `ledgerPush` = pemantau push approval Cairn, HANYA "ok" | "down" (detail ada
 * di /ledger untuk owner). Tidak memengaruhi `ok` gateway.
 */
export async function GET() {
  const { hasToken } = gatewayConfig();
  const [result, push] = await Promise.all([
    fetchGatewayHealth(),
    currentPushStatus().catch(() => ({ status: "down" as const })),
  ]);
  const version = result.ok ? result.data.version ?? null : null;
  const ok = hasToken && result.ok;
  const reason = ok ? undefined : hasToken ? (result.ok ? undefined : result.reason) : "GATEWAY_TOKEN not configured";
  return NextResponse.json(
    {
      ok,
      hasToken,
      version,
      reason,
      ledgerPush: push.status === "ok" ? "ok" : "down",
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export const dynamic = "force-dynamic";
