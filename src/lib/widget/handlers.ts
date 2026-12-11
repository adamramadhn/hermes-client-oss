/**
 * Request handlers for the widget companion API, with every dependency
 * injected so tests run without a gateway or the real token file. The Next
 * route files only wire these up (no extra exports in route.ts).
 *
 * Order: rate limit (per IP) → bearer auth → work. The token is never logged
 * or echoed.
 */
import { bearerMatches } from "@/lib/widget/auth";
import { parseWidgetAction, performWidgetAction, type ControlRunner } from "@/lib/widget/action";
import { clientIp, type RateLimiter } from "@/lib/widget/rate-limit";
import { toPublicSummary, type WidgetSummaryInternal } from "@/lib/widget/summary";

export interface WidgetDeps {
  readToken: () => Promise<string | null>;
  limiter: RateLimiter;
}

type Collected = { ok: true; summary: WidgetSummaryInternal } | { ok: false; reason: string };

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

async function gate(request: Request, deps: WidgetDeps): Promise<Response | null> {
  if (!deps.limiter.hit(clientIp(request.headers))) return json({ ok: false, reason: "rate_limited" }, 429);
  const expected = await deps.readToken();
  if (!bearerMatches(request.headers.get("authorization"), expected)) {
    return json({ ok: false, reason: "unauthorized" }, 401);
  }
  return null;
}

export async function handleWidgetSummary(
  request: Request,
  deps: WidgetDeps & { collect: () => Promise<Collected> }
): Promise<Response> {
  const denied = await gate(request, deps);
  if (denied) return denied;
  const result = await deps.collect();
  if (!result.ok) return json({ ok: false, reason: "gateway_unavailable" }, 503);
  return json(toPublicSummary(result.summary));
}

export async function handleWidgetAction(
  request: Request,
  deps: WidgetDeps & { runControl: ControlRunner; onDone?: () => void }
): Promise<Response> {
  const denied = await gate(request, deps);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, reason: "invalid_json" }, 400);
  }
  const parsed = parseWidgetAction(body);
  if (!parsed.ok) return json({ ok: false, reason: parsed.reason }, 400);
  const outcome = await performWidgetAction(parsed.value, deps.runControl);
  if (outcome.ok) {
    deps.onDone?.();
    return json({ ok: true });
  }
  return json({ ok: false, reason: outcome.reason }, outcome.status);
}
