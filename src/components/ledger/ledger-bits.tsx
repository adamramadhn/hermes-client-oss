"use client";

import type { ReactNode } from "react";

import { cn } from "cn";
import type { LedgerError } from "@/lib/ledger/types";
import { errorTitle, type PushStatusView } from "@/lib/ledger/state";

export type Tone = "neutral" | "attention" | "danger" | "ok" | "info";

const TONE: Record<Tone, string> = {
  neutral: "bg-surface-3 text-text-secondary",
  attention: "bg-status-approval/15 text-status-approval",
  danger: "bg-status-error/15 text-status-error",
  ok: "bg-status-connected/15 text-status-connected",
  info: "bg-status-working/15 text-status-working",
};

export function Pill({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[11px] leading-none font-medium whitespace-nowrap",
        TONE[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export function LedgerSection({
  title,
  count,
  children,
  id,
}: {
  title: string;
  count?: number | null;
  children: ReactNode;
  id: string;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2
        id={id}
        data-pixel="label"
        className="flex items-center gap-2 text-[11px] font-semibold tracking-wide text-text-tertiary uppercase"
      >
        {title}
        {typeof count === "number" && <span className="tabular-nums text-text-secondary">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

/** Error satu seksi (mis. antrean gagal dimuat). Tidak pernah diganti teks "kosong". */
export function InlineError({ error, what }: { error: LedgerError; what: string }) {
  return (
    <p role="alert" className="rounded-[10px] border border-status-error/40 bg-status-error/10 px-3 py-2.5 text-[13px] text-status-error">
      {what} gagal dimuat — {errorTitle(error)}: {error.pesan}
    </p>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="px-3 py-2 text-[13px] text-text-tertiary">{children}</p>;
}

/** Baris daftar bergaya SessionRow (padding, radius, hover). */
export const ROW_CLASS =
  "relative flex w-full flex-col items-start gap-1 rounded-[10px] px-3 py-2.5 text-left outline-none transition-colors";

/**
 * Baris status pemantau push approval di /ledger. "down" dan "tak diketahui" adalah
 * peringatan (role=alert): pemantau yang mati diam-diam berarti approval terlewat.
 */
export function PushStatusLine({ view }: { view: PushStatusView }) {
  return (
    <p
      role={view.tone === "ok" ? "status" : "alert"}
      data-push-status={view.tone}
      className={cn(
        "flex items-start gap-2 text-[13px] leading-snug",
        view.tone === "ok" && "text-text-tertiary",
        view.tone === "down" && "rounded-[12px] border border-status-error/50 bg-status-error/10 px-3.5 py-3 font-medium text-status-error",
        view.tone === "unknown" && "rounded-[12px] border border-border px-3.5 py-3 text-text-secondary"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "mt-[5px] size-2 shrink-0 rounded-full",
          view.tone === "ok" ? "bg-status-connected" : view.tone === "down" ? "bg-status-error" : "bg-text-tertiary"
        )}
      />
      <span>{view.text}</span>
    </p>
  );
}
