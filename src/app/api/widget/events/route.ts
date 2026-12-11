import { handleWidgetEvents } from "@/lib/widget/events-server";
import { eventsDeps } from "@/lib/widget/server";

/**
 * GET /api/widget/events — SSE push for the native widget companion (bearer
 * token): `state` (= /api/widget/summary JSON) on connect and on change,
 * `ping` every ~25 s. Logic: lib/widget/events-server.ts.
 */
export async function GET(request: Request) {
  return handleWidgetEvents(request, eventsDeps());
}

export const dynamic = "force-dynamic";
