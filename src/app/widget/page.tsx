import type { Metadata } from "next";
import { Suspense } from "react";

import { WidgetPage } from "@/components/widget/widget-page";

/**
 * /widget — compact status page (approvals + running sessions) for a
 * homescreen shortcut / small window. Outside the (shell) group: no rails.
 * Auth is the normal app path (Cloudflare Access) — no bypass here.
 */
export const metadata: Metadata = {
  title: "Widget",
};

export default function WidgetRoute() {
  return (
    <Suspense fallback={null}>
      <WidgetPage />
    </Suspense>
  );
}
