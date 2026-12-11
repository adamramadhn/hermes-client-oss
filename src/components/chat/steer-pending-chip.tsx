import { CornerDownRight } from "lucide-react";

/* Client-only hint under the running turn: a mid-turn steer reached the
   gateway but is injected only at the next step boundary (a running tool call
   is not cut). Pure render — never sent to the gateway, never a transcript row. */
export function SteerPendingChip() {
  return (
    <p
      role="status"
      className="inline-flex max-w-full items-center gap-1.5 self-start rounded-md bg-surface-2 px-2 py-1 text-[12px] leading-[1.4] text-text-secondary"
    >
      <CornerDownRight aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">Steer diterima — diterapkan setelah step ini</span>
    </p>
  );
}
