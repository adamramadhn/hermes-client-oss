import { TriangleAlert } from "lucide-react";
import { AppIcon } from "@/components/theme/app-icon";
import { cn } from "cn";

/**
 * Shown when the list fell back to the built-in demo sessions (gateway
 * unreachable/unauthenticated) — otherwise demo rows pass for real ones.
 */
export function DemoDataNotice({ className, lang = "en" }: { className?: string; lang?: "en" | "id" }) {
  return (
    <div
      role="status"
      className={cn(
        "mx-1 mb-2 flex items-start gap-2.5 rounded-[10px] border border-status-approval/30 bg-status-approval/5 px-3 py-2.5",
        className
      )}
    >
      <AppIcon icon={TriangleAlert} pixel="alert" className="mt-0.5 size-4 shrink-0 text-status-approval" />
      <p className="min-w-0 text-[13px] leading-5 text-pretty text-text-secondary">
        <span className="font-medium text-text-primary">
          {lang === "id" ? "Gateway tak terjangkau." : "Gateway unreachable."}
        </span>{" "}
        {lang === "id" ? "Menampilkan sesi demo sampai tersambung lagi." : "Showing demo sessions until it reconnects."}
      </p>
    </div>
  );
}

