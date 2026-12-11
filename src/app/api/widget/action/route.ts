import { handleWidgetAction } from "@/lib/widget/handlers";
import { actionDeps } from "@/lib/widget/server";

/**
 * POST /api/widget/action — approve / deny / interrupt from the native widget
 * companion (bearer token). Delegates to the same control plumbing as
 * /api/gw/control (lib/gateway/control.ts).
 */
export async function POST(request: Request) {
  return handleWidgetAction(request, actionDeps());
}

export const dynamic = "force-dynamic";
