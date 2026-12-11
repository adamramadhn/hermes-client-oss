"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BookCheck, Bot, ChevronRight } from "lucide-react";

import { cn } from "cn";
import { useLedgerSummary } from "@/hooks/use-ledger";
import { summaryChip } from "@/lib/ledger/state";

const DOT: Record<string, string> = {
  attention: "bg-status-approval",
  zero: "bg-status-connected",
  error: "bg-status-error",
  loading: "bg-surface-3 animate-pulse",
};

/**
 * Satu angka "Menunggu keputusan N" untuk beranda. Angka hanya dari respons
 * sukses; gagal → "Ledger tak terjangkau", tidak pernah 0. `enabled=false`
 * saat varian ini tidak terlihat (mobile vs desktop) agar tidak polling ganda.
 */
export function LedgerHomeChip({ enabled, className }: { enabled: boolean; className?: string }) {
  const { state } = useLedgerSummary(enabled);
  const chip = summaryChip(state);
  return (
    <Link
      href="/ledger"
      data-pixel="card"
      aria-label={`${chip.text}. Buka ledger`}
      className={cn(
        "flex min-h-12 items-center gap-2.5 rounded-[12px] border bg-surface-1 px-3.5 py-2.5 outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring",
        chip.tone === "attention" ? "border-status-approval/45" : chip.tone === "error" ? "border-status-error/45" : "border-border",
        className
      )}
    >
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOT[chip.tone])} />
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[14px] font-semibold",
          chip.tone === "error" ? "text-status-error" : "text-text-primary"
        )}
      >
        {chip.tone === "attention" || chip.tone === "zero" ? (
          <>
            Menunggu keputusan <span className="tabular-nums">{chip.count}</span>
          </>
        ) : (
          chip.text
        )}
      </span>
      <ChevronRight className="size-4 shrink-0 text-text-tertiary" aria-hidden />
    </Link>
  );
}

/** Tautan "Seneschal" di beranda mobile (sejajar `SeneschalRailLink` di desktop). */
export function SeneschalHomeLink({ className }: { className?: string }) {
  return (
    <Link
      href="/seneschal"
      data-pixel="card"
      aria-label="Seneschal: status dan kendali daemon"
      className={cn(
        "flex min-h-12 items-center gap-2.5 rounded-[12px] border border-border bg-surface-1 px-3.5 py-2.5 outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
    >
      <Bot className="size-4 shrink-0 text-text-tertiary" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-text-primary">Seneschal</span>
      <ChevronRight className="size-4 shrink-0 text-text-tertiary" aria-hidden />
    </Link>
  );
}

/** Tautan "Seneschal" di rail kiri desktop (M6). */
export function SeneschalRailLink() {
  const pathname = usePathname();
  const active = pathname === "/seneschal";
  return (
    <Link
      href="/seneschal"
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-10 shrink-0 items-center gap-2.5 px-4 text-[13px] outline-none transition-colors hover:bg-surface-2/60 focus-visible:bg-surface-2",
        active ? "bg-surface-2 text-text-primary" : "text-text-secondary"
      )}
    >
      <Bot className="size-4 shrink-0 text-text-tertiary" aria-hidden />
      <span className="min-w-0 flex-1 truncate">Seneschal</span>
    </Link>
  );
}

/** Tautan "Ledger" di rail kiri desktop, dengan angka menunggu. */
export function LedgerRailLink({ enabled }: { enabled: boolean }) {
  const pathname = usePathname();
  const { state } = useLedgerSummary(enabled);
  const chip = summaryChip(state);
  const active = pathname === "/ledger";
  return (
    <Link
      href="/ledger"
      aria-current={active ? "page" : undefined}
      aria-label={`Ledger — ${chip.text}`}
      className={cn(
        "flex h-10 shrink-0 items-center gap-2.5 px-4 text-[13px] outline-none transition-colors hover:bg-surface-2/60 focus-visible:bg-surface-2",
        active ? "bg-surface-2 text-text-primary" : "text-text-secondary"
      )}
    >
      <BookCheck className="size-4 shrink-0 text-text-tertiary" aria-hidden />
      <span className="min-w-0 flex-1 truncate">Ledger</span>
      {chip.tone === "attention" && (
        <span className="rounded-full bg-status-approval/15 px-1.5 py-0.5 text-[11px] font-semibold text-status-approval tabular-nums">
          {chip.count}
        </span>
      )}
      {chip.tone === "error" && (
        <span className="text-[11px] font-medium text-status-error" title={chip.text}>
          galat
        </span>
      )}
    </Link>
  );
}
