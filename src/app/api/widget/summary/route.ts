import { handleWidgetSummary } from "@/lib/widget/handlers";
import { summaryDeps } from "@/lib/widget/server";

/**
 * GET /api/widget/summary — native widget companion (bearer token, see
 * lib/widget/*). Contract locked with the Android app; do not reshape.
 */
export async function GET(request: Request) {
  return handleWidgetSummary(request, summaryDeps());
}

export const dynamic = "force-dynamic";
