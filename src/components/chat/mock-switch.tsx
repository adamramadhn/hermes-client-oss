"use client";

import { cn } from "cn";

/**
 * Small mock switch used for the "simulate offline" toggle.
 */
export function MockSwitch({
  checked,
  onChange,
  label,
  className,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex h-8 items-center gap-2.5 rounded-lg px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        className
      )}
    >
      <span className="text-[13px] text-text-secondary">{label}</span>
      <span
        aria-hidden
        className={cn(
          "ml-auto flex h-[18px] w-[30px] items-center rounded-full bg-surface-3 p-[2px] transition-colors",
          checked && "bg-accent-muted"
        )}
      >
        <span
          className={cn(
            "size-[14px] rounded-full bg-text-tertiary transition-transform",
            checked && "translate-x-3 bg-primary"
          )}
        />
      </span>
    </button>
  );
}

/** Non-interactive switch visual, for use inside dropdown items. */
export function SwitchVisual({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "ml-auto flex h-[18px] w-[30px] items-center rounded-full bg-surface-3 p-[2px] transition-colors",
        checked && "bg-accent-muted"
      )}
    >
      <span
        className={cn(
          "size-[14px] rounded-full bg-text-tertiary transition-transform",
          checked && "translate-x-3 bg-primary"
        )}
      />
    </span>
  );
}
