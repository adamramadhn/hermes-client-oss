import { Inspector } from "@/components/shell/inspector";
import { GatewayStatusProvider } from "@/components/shell/gateway-status";
import { LayoutStateProvider } from "@/components/shell/layout-state";
import { SessionRail } from "@/components/shell/session-rail";

/**
 * App shell: desktop (>=lg) gets the persistent 3-column layout —
 * session rail (280px) | chat center (flexible) | inspector (340px).
 * Both rails are collapsible (persisted in localStorage, `[` / `]`
 * shortcuts); on mobile (<lg) they are hidden and pages render
 * full-screen instead.
 */
export default function ShellLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <GatewayStatusProvider>
      <LayoutStateProvider>
        <div className="flex h-dvh overflow-hidden bg-canvas">
          <SessionRail />
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
          <Inspector />
        </div>
      </LayoutStateProvider>
    </GatewayStatusProvider>
  );
}
