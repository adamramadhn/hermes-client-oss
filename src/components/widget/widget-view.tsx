/**
 * /widget — compact single-column view (presentational, no fetching). The
 * container (widget-page.tsx) owns data, freshness and the control RPCs; this
 * file only renders, so it can be rendered in node tests.
 *
 * Copy is Bahasa Indonesia. Titles / commands / questions only — never a
 * message body.
 */
import type { Ref } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Coffee, Loader2, MessageCircleQuestion, RefreshCw, ShieldAlert, WifiOff, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { isDestructiveCommand } from "@/lib/chat-utils";
import type { WidgetAttentionItemInternal, WidgetSummaryInternal } from "@/lib/widget/summary";
import { cn } from "cn";

export type WidgetLoadState = "loading" | "ready" | "error" | "offline";

/** Per-approval UI state, keyed by request_id (prompt_id shape for lib/gateway/prompts helpers). */
export interface WidgetDecision {
  prompt_id: string;
  busy: boolean;
  error: string | null;
  /** "once" | "deny" once the gateway accepted it. */
  decision: string | null;
  /** Destructive command: first tap arms, second tap approves. */
  armed?: boolean;
}

export interface WidgetViewProps {
  state: WidgetLoadState;
  data: WidgetSummaryInternal | null;
  /** True while a background refresh runs over existing data. */
  refreshing?: boolean;
  errorReason?: string | null;
  decisions?: readonly WidgetDecision[];
  onRetry?: () => void;
  onDecide?: (item: WidgetAttentionItemInternal, choice: "once" | "deny") => void;
  attentionRef?: Ref<HTMLElement>;
}

const TIME_FMT = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hour12: false });

/** "Diperbarui 08:15" (viewer's local time). */
export function updatedLabel(iso: string | null | undefined): string {
  if (!iso) return "Memuat…";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "Memuat…";
  return `Diperbarui ${TIME_FMT.format(new Date(ms)).replace(".", ":")}`;
}

export function sessionHref(sessionId: string): string {
  return `/s/${encodeURIComponent(sessionId)}`;
}

const SECTION_LABEL = "px-1 text-[11px] font-semibold tracking-wide uppercase";
const CARD = "rounded-[12px] border border-border bg-surface-1";

export function WidgetView({
  state,
  data,
  refreshing = false,
  errorReason = null,
  decisions = [],
  onRetry,
  onDecide,
  attentionRef,
}: WidgetViewProps) {
  const decisionFor = (id: string | null) => (id ? decisions.find((d) => d.prompt_id === id) : undefined);

  return (
    <div className="min-h-dvh bg-canvas text-text-primary">
      <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 pt-safe pb-safe">
        {/* 1. Header */}
        <header className="flex min-h-14 items-center gap-2.5 pt-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- static 48px app icon */}
          <img src="/icons/icon-v2-48.png" alt="" width={28} height={28} className="size-7 shrink-0 rounded-[7px]" />
          <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold">Hermes</h1>
          <span className="shrink-0 text-[12px] text-text-tertiary tabular-nums" aria-live="polite">
            {refreshing ? "Memperbarui…" : updatedLabel(data?.generated_at)}
          </span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={refreshing || state === "loading"}
              aria-label="Perbarui sekarang"
              className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-full text-text-secondary outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
            >
              <RefreshCw className={cn("size-4", refreshing && "animate-spin")} aria-hidden />
            </button>
          )}
        </header>

        {state === "loading" && !data && <LoadingBlock />}
        {(state === "error" || state === "offline") && (
          <ProblemBlock offline={state === "offline"} reason={errorReason} stale={!!data} onRetry={onRetry} />
        )}

        {data && (
          <>
            {/* 2. Perlu perhatian */}
            <section
              id="perhatian"
              ref={attentionRef}
              aria-labelledby="widget-attention"
              className="flex scroll-mt-4 flex-col gap-2"
            >
              <h2 id="widget-attention" className={cn(SECTION_LABEL, "text-status-approval")}>
                Perlu perhatian
              </h2>
              {data.attention.length === 0 ? (
                <div className={cn(CARD, "flex items-center gap-3 px-4 py-4")} data-testid="widget-calm">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-status-connected/10 text-status-connected">
                    <Coffee className="size-[18px]" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium">Semua tenang</p>
                    <p className="text-[12px] text-text-tertiary">Tidak ada yang menunggu persetujuanmu.</p>
                  </div>
                </div>
              ) : (
                data.attention.map((item) =>
                  item.kind === "approval" ? (
                    <ApprovalItem
                      key={`a-${item.session_id}-${item.request_id}`}
                      item={item}
                      decision={decisionFor(item.request_id)}
                      onDecide={onDecide}
                    />
                  ) : (
                    <ClarifyItem key={`c-${item.session_id}-${item.description ?? ""}`} item={item} />
                  )
                )
              )}
            </section>

            {/* 3. Berjalan */}
            <section aria-labelledby="widget-running" className="flex flex-col gap-2">
              <h2 id="widget-running" className={cn(SECTION_LABEL, "text-text-tertiary")}>
                Berjalan
              </h2>
              {data.running.length === 0 ? (
                <p className={cn(CARD, "px-4 py-3.5 text-[13px] text-text-tertiary")}>Tidak ada sesi yang sedang bekerja.</p>
              ) : (
                <ul className={cn(CARD, "flex flex-col divide-y divide-border overflow-hidden")}>
                  {data.running.map((s) => (
                    <li key={s.session_id}>
                      <Link
                        href={sessionHref(s.session_id)}
                        className="flex min-h-12 items-center gap-3 px-4 py-2 outline-none hover:bg-surface-2 focus-visible:bg-surface-2"
                      >
                        <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-status-working" />
                        <span className="min-w-0 flex-1 truncate text-[14px]">{s.title}</span>
                        <ArrowUpRight className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}

        {/* 4. Footer */}
        <footer className="mt-auto pt-2">
          <Button
            asChild
            variant="outline"
            className="h-12 w-full gap-2 rounded-[12px] border-border-strong text-[15px] font-semibold"
            data-pixel="button"
          >
            <Link href="/">
              Buka aplikasi penuh
              <ArrowUpRight className="size-4" aria-hidden />
            </Link>
          </Button>
        </footer>
      </div>
    </div>
  );
}

function LoadingBlock() {
  return (
    <div role="status" className={cn(CARD, "flex items-center gap-3 px-4 py-4 text-[14px] text-text-secondary")}>
      <Loader2 className="size-4 animate-spin" aria-hidden />
      Memuat status Hermes…
    </div>
  );
}

function ProblemBlock({
  offline,
  reason,
  stale,
  onRetry,
}: {
  offline: boolean;
  reason: string | null;
  stale: boolean;
  onRetry?: () => void;
}) {
  const title = offline ? "Kamu sedang offline" : "Gateway tidak bisa dihubungi";
  const detail = offline
    ? "Periksa koneksi lalu coba lagi."
    : reason === "timeout"
      ? "Permintaan terlalu lama. Coba lagi sebentar."
      : "Hermes belum menjawab. Coba lagi sebentar.";
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-[12px] border border-status-error/35 bg-status-error/5 px-4 py-3.5">
      <div className="flex items-start gap-2.5">
        <WifiOff className="mt-0.5 size-4 shrink-0 text-status-error" aria-hidden />
        <div className="min-w-0">
          <p className="text-[14px] font-medium">{title}</p>
          <p className="text-[12px] text-text-secondary">
            {detail}
            {stale && " Data di bawah mungkin sudah lama."}
          </p>
        </div>
      </div>
      {onRetry && (
        <Button
          onClick={onRetry}
          variant="outline"
          className="h-11 w-full gap-2 rounded-[10px] text-[14px]"
          data-pixel="button"
        >
          <RefreshCw className="size-4" aria-hidden />
          Coba lagi
        </Button>
      )}
    </div>
  );
}

function ApprovalItem({
  item,
  decision,
  onDecide,
}: {
  item: WidgetAttentionItemInternal;
  decision?: WidgetDecision;
  onDecide?: WidgetViewProps["onDecide"];
}) {
  const busy = decision?.busy ?? false;
  const destructive = !!item.command && isDestructiveCommand(item.command);

  if (decision?.decision) {
    const approved = decision.decision !== "deny";
    return (
      <div role="status" className={cn(CARD, "flex min-h-12 items-center gap-2.5 px-4 py-2.5")}>
        <span
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded-full",
            approved ? "bg-status-connected/15 text-status-connected" : "bg-surface-3 text-text-tertiary"
          )}
        >
          {approved ? <Check className="size-3" aria-hidden /> : <X className="size-3" aria-hidden />}
        </span>
        <span className="text-[13px] font-medium">{approved ? "Disetujui" : "Ditolak"}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-text-tertiary">{item.title}</span>
      </div>
    );
  }

  return (
    <article
      data-pixel="frame"
      data-testid="widget-approval"
      className="flex flex-col gap-3 rounded-[12px] border border-status-approval/35 bg-status-approval/5 p-3.5"
    >
      <Link href={sessionHref(item.session_id)} className="flex min-h-6 items-center gap-2 outline-none focus-visible:underline">
        <ShieldAlert className="size-4 shrink-0 text-status-approval" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{item.title}</span>
      </Link>
      {item.command && (
        <code className="line-clamp-3 rounded-lg border border-border bg-code-bg px-3 py-2 font-mono text-[12px] leading-5 break-all whitespace-pre-wrap">
          {item.command}
        </code>
      )}
      {item.description && <p className="line-clamp-2 text-[13px] leading-5 text-text-secondary">{item.description}</p>}
      <div className="flex gap-2.5">
        <Button
          variant="outline"
          disabled={busy || !onDecide}
          onClick={() => onDecide?.(item, "deny")}
          data-pixel="button"
          className="h-11 flex-1 rounded-[10px] border-border-strong bg-transparent text-[15px] font-medium"
        >
          Tolak
        </Button>
        <Button
          disabled={busy || !onDecide}
          onClick={() => onDecide?.(item, "once")}
          data-pixel="button"
          aria-label={destructive && !decision?.armed ? "Setujui — perintah berbahaya, ketuk dua kali" : "Setujui"}
          className="h-11 flex-1 gap-1.5 rounded-[10px] bg-primary text-[15px] font-semibold text-on-accent hover:bg-accent-hover"
        >
          <Check className="size-4" aria-hidden />
          {busy ? "Mengirim…" : decision?.armed ? "Ketuk lagi" : "Setujui"}
        </Button>
      </div>
      {destructive && (
        <p className="text-[12px] text-status-approval">Perintah berbahaya — ketuk Setujui dua kali untuk konfirmasi.</p>
      )}
      {decision?.error && (
        <p className="flex items-center gap-1.5 text-[12px] text-status-error">
          <X className="size-3 shrink-0" aria-hidden />
          {decision.error === "timeout" ? "Gateway lambat — coba lagi" : `Gagal: ${decision.error}`}
        </p>
      )}
    </article>
  );
}

function ClarifyItem({ item }: { item: WidgetAttentionItemInternal }) {
  return (
    <article data-testid="widget-clarify" className={cn(CARD, "flex flex-col gap-2.5 p-3.5")}>
      <div className="flex items-center gap-2">
        <MessageCircleQuestion className="size-4 shrink-0 text-status-approval" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{item.title}</span>
      </div>
      {item.description && <p className="line-clamp-3 text-[13px] leading-5 text-text-secondary">{item.description}</p>}
      <Button asChild variant="outline" className="h-11 w-full gap-1.5 rounded-[10px] text-[14px]" data-pixel="button">
        <Link href={sessionHref(item.session_id)}>
          Jawab di aplikasi
          <ArrowUpRight className="size-4" aria-hidden />
        </Link>
      </Button>
    </article>
  );
}
