import { Badge } from "@/components/ui/badge";
import { cn } from "cn";
import type { SessionStatus } from "@/lib/mock";

const STATUS_LABEL: Record<Exclude<SessionStatus, "idle">, string> = {
  working: "Working",
  approval: "Approval",
  error: "Error",
};

const STATUS_STYLE: Record<Exclude<SessionStatus, "idle">, string> = {
  working: "bg-status-working/10 text-status-working",
  approval: "bg-status-approval/10 text-status-approval",
  error: "bg-status-error/10 text-status-error",
};

export function StatusBadge({
  status,
  label,
  className,
}: {
  status: SessionStatus;
  label?: string;
  className?: string;
}) {
  if (status === "idle") return null;
  return (
    <Badge
      className={cn(
        "h-5 shrink-0 gap-1.5 rounded-[5px] border-0 px-[7px] text-[11px] font-semibold",
        STATUS_STYLE[status],
        className
      )}
    >
      <span aria-hidden className="size-[5px] rounded-full bg-current" />
      {label ?? STATUS_LABEL[status]}
    </Badge>
  );
}
