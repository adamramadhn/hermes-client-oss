"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  TriangleAlert,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { fetchProxyModelInfo, fetchProxyModelOptions, setProxyModel } from "@/lib/gateway/client";
import type {
  GatewayModelInfo,
  GatewayModelOptionsPayload,
  GatewayModelProviderRow,
} from "@/lib/gateway/types";
import { formatContextLength } from "@/lib/format-context";
import { cn } from "cn";

type LoadState =
  | { phase: "loading" }
  | { phase: "error"; reason: string }
  | { phase: "ready"; options: GatewayModelOptionsPayload; info: GatewayModelInfo | null };

interface PendingChoice {
  provider: string;
  providerName: string;
  model: string;
}

/** Which panel the confirm dialog shows; the busy flag spans both. */
type ConfirmPanel = "normal" | "expensive" | "error";

interface ModelPickerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Success/notice toasts — rendered by the chat view that owns the Toast. */
  onToast: (message: string) => void;
}

function providerLimitNote(row: GatewayModelProviderRow): string | null {
  if (!row.limit) return null;
  if (typeof row.limit === "string") return row.limit;
  return row.limit.message ?? null;
}

/**
 * /model picker: `GET /api/gw/model/options` grouped per provider, inline
 * search, current model marked from `GET /api/gw/model/info`. Picking a model
 * opens a confirm dialog; the gateway may answer with `confirm_required`
 * (expensive model) — that message is shown and re-posted with
 * confirm_expensive_model:true. Success only writes gateway config: it applies
 * to NEW sessions, never the running one.
 */
export function ModelPickerSheet({ open, onOpenChange, onToast }: ModelPickerSheetProps) {
  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<PendingChoice | null>(null);
  const [confirmPanel, setConfirmPanel] = useState<ConfirmPanel>("normal");
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmMessage, setConfirmMessage] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const requestId = useRef(0);

  const load = useCallback(() => {
    const id = ++requestId.current;
    setState({ phase: "loading" });
    void Promise.all([fetchProxyModelOptions(), fetchProxyModelInfo()]).then(([options, info]) => {
      if (id !== requestId.current) return;
      if (!options.ok) {
        setState({ phase: "error", reason: options.reason });
        return;
      }
      setState({ phase: "ready", options: options.data, info: info.ok ? info.data : null });
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setPending(null);
    setConfirmPanel("normal");
    setConfirmBusy(false);
    setConfirmError("");
    load();
  }, [open, load]);

  const options = state.phase === "ready" ? state.options : null;
  const info = state.phase === "ready" ? state.info : null;
  const currentProvider = (options?.provider ?? info?.provider ?? "").toLowerCase();
  const currentModel = options?.model ?? info?.model ?? "";

  const groups = useMemo(() => {
    if (!options) return [];
    const q = query.trim().toLowerCase();
    const matches = (row: GatewayModelProviderRow) =>
      !q ||
      row.name.toLowerCase().includes(q) ||
      row.slug.toLowerCase().includes(q) ||
      row.models.some((model) => model.toLowerCase().includes(q));
    return options.providers
      .filter((row) => row.models.length > 0 && matches(row))
      .map((row) => ({
        row,
        models: row.models.filter(
          (model) =>
            !q ||
            model.toLowerCase().includes(q) ||
            row.name.toLowerCase().includes(q) ||
            row.slug.toLowerCase().includes(q)
        ),
      }))
      .filter((group) => group.models.length > 0);
  }, [options, query]);

  const choose = (row: GatewayModelProviderRow, model: string) => {
    setPending({ provider: row.slug, providerName: row.name, model });
    setConfirmPanel("normal");
    setConfirmBusy(false);
    setConfirmError("");
  };

  const submit = useCallback(
    async (choice: PendingChoice, confirmExpensive: boolean) => {
      setConfirmBusy(true);
      const result = await setProxyModel(choice.provider, choice.model, confirmExpensive);
      if (result.kind === "ok") {
        setPending(null);
        setConfirmBusy(false);
        onOpenChange(false);
        onToast(`Model diganti ke ${choice.model} — berlaku untuk sesi baru`);
        return;
      }
      if (result.kind === "confirm_required") {
        setConfirmPanel("expensive");
        setConfirmMessage(result.message);
        setConfirmBusy(false);
        return;
      }
      setConfirmPanel("error");
      setConfirmError(result.reason);
      setConfirmBusy(false);
    },
    [onOpenChange, onToast]
  );

  const closeDialog = () => {
    if (confirmBusy) return;
    setPending(null);
    setConfirmPanel("normal");
    setConfirmError("");
  };

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          showCloseButton={false}
          className="flex w-full max-w-none flex-col gap-0 border-border bg-surface-1 pt-[env(safe-area-inset-top)] data-[side=right]:w-full sm:max-w-[400px] data-[side=right]:sm:max-w-[400px]"
        >
          <SheetHeader className="border-b border-border py-2.5 pr-2 pl-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <SheetTitle className="truncate text-[15px] font-semibold text-text-primary">
                  Ganti model
                </SheetTitle>
                <SheetDescription className="mt-0.5 text-[12px] text-text-tertiary">
                  Berlaku untuk sesi baru — sesi berjalan tidak berubah
                </SheetDescription>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Tutup pemilih model"
                onClick={() => onOpenChange(false)}
                className="shrink-0"
              >
                <X className="text-text-secondary" aria-hidden />
              </Button>
            </div>
          </SheetHeader>

          {/* Current selection strip */}
          <div className="border-b border-border px-4 py-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
              Model aktif
            </p>
            <p className="mt-1 truncate text-[13px] text-text-primary">
              {currentModel ? (
                <>
                  <code className="font-medium">{currentModel}</code>
                  {currentProvider && (
                    <span className="text-text-tertiary"> · {currentProvider}</span>
                  )}
                </>
              ) : (
                <span className="text-text-tertiary">—</span>
              )}
            </p>
            {info && (
              <p className="mt-0.5 text-[12px] text-text-tertiary">
                Konteks efektif: {formatContextLength(info.effective_context_length)}
              </p>
            )}
          </div>

          {/* Inline filter */}
          <div className="px-4 pt-3">
            <div className="flex items-center gap-2 rounded-[10px] border border-border bg-surface-2 px-3">
              <Search className="size-4 shrink-0 text-text-tertiary" aria-hidden />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Cari model atau provider…"
                aria-label="Cari model"
                type="search"
                className="h-11 min-w-0 flex-1 bg-transparent text-[14px] text-text-primary outline-none placeholder:text-text-tertiary [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Hapus pencarian"
                  onClick={() => setQuery("")}
                  className="-mr-1 flex size-8 shrink-0 items-center justify-center rounded-[8px] text-text-tertiary hover:bg-surface-3"
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-[calc(env(safe-area-inset-bottom)+12px)]">
            {state.phase === "loading" && (
              <div className="flex flex-col gap-2 p-2" aria-hidden>
                {[0, 1, 2, 3, 4].map((row) => (
                  <div key={row} className="flex items-center gap-3 rounded-[10px] px-2 py-2.5">
                    <div className="size-6 animate-pulse rounded-[7px] bg-surface-3" />
                    <div className="flex-1 space-y-1.5">
                      <div className="h-3 w-2/3 animate-pulse rounded bg-surface-3" />
                      <div className="h-2.5 w-1/3 animate-pulse rounded bg-surface-3/70" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {state.phase === "error" && (
              <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                <TriangleAlert className="size-5 text-status-error" aria-hidden />
                <div>
                  <p className="text-[14px] font-medium text-text-primary">Gagal memuat model</p>
                  <p className="mt-1 text-[12px] text-text-tertiary">{state.reason}</p>
                </div>
                <Button variant="secondary" size="sm" onClick={load}>
                  <RefreshCw aria-hidden />
                  Coba lagi
                </Button>
              </div>
            )}

            {state.phase === "ready" && groups.length === 0 && (
              <p className="px-3 py-8 text-center text-[13px] text-text-tertiary">
                {query ? `Tidak ada model yang cocok dengan “${query}”.` : "Tidak ada model tersedia."}
              </p>
            )}

            {state.phase === "ready" &&
              groups.map(({ row, models }) => {
                const limitNote = providerLimitNote(row);
                return (
                  <section key={row.slug} className="mb-1">
                    <div className="flex items-baseline justify-between gap-2 px-3 pt-3 pb-1">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
                        {row.name}
                        <span className="ml-1.5 font-normal normal-case tracking-normal text-text-tertiary/80">
                          {row.total_models ?? row.models.length} model
                        </span>
                      </p>
                      {row.is_current && (
                        <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent-ink">
                          Aktif
                        </span>
                      )}
                    </div>
                    {limitNote && (
                      <p className="mx-3 mb-1 rounded-[8px] bg-status-approval/10 px-2 py-1.5 text-[11px] text-status-approval">
                        {limitNote}
                      </p>
                    )}
                    {row.warning && !row.authenticated && (
                      <p className="mx-3 mb-1 rounded-[8px] bg-surface-2 px-2 py-1.5 text-[11px] text-text-tertiary">
                        {row.warning}
                      </p>
                    )}
                    <ul>
                      {models.map((model) => {
                        const isCurrent =
                          model === currentModel &&
                          (row.is_current || row.slug.toLowerCase() === currentProvider);
                        return (
                          <li key={model}>
                            <button
                              type="button"
                              onClick={() => choose(row, model)}
                              className={cn(
                                "flex min-h-11 w-full items-center gap-3 rounded-[10px] px-3 text-left outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring/50",
                                isCurrent && "bg-surface-2/60"
                              )}
                            >
                              <span
                                className={cn(
                                  "flex size-6 shrink-0 items-center justify-center rounded-[7px] border",
                                  isCurrent
                                    ? "border-primary/40 bg-primary/15 text-accent-ink"
                                    : "border-border bg-surface-2 text-text-tertiary"
                                )}
                              >
                                {isCurrent ? (
                                  <Check className="size-3.5" aria-hidden />
                                ) : (
                                  <Sparkles className="size-3" aria-hidden />
                                )}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span
                                  className={cn(
                                    "block truncate text-[14px]",
                                    isCurrent ? "font-medium text-text-primary" : "text-text-primary"
                                  )}
                                >
                                  {model}
                                </span>
                                {isCurrent && (
                                  <span className="block text-[11px] text-accent-ink">
                                    Dipakai sekarang — ganti berlaku untuk sesi baru
                                  </span>
                                )}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={pending !== null} onOpenChange={(next) => !next && closeDialog()}>
        <AlertDialogContent>
          {confirmPanel === "expensive" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Model mahal</AlertDialogTitle>
                <AlertDialogDescription className="whitespace-pre-line">
                  {confirmMessage}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={confirmBusy}>Batal</AlertDialogCancel>
                <AlertDialogAction
                  onClick={(event) => {
                    event.preventDefault();
                    if (pending) void submit(pending, true);
                  }}
                  disabled={confirmBusy}
                >
                  {confirmBusy && <Loader2 className="animate-spin" aria-hidden />}
                  Ya, tetap ganti
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Ganti model?</AlertDialogTitle>
                <AlertDialogDescription>
                  {pending && (
                    <>
                      <span className="text-text-primary">{pending.model}</span>
                      <span className="text-text-tertiary"> · {pending.providerName}</span>
                      <br />
                    </>
                  )}
                  Sesi baru akan memakai model ini. Sesi yang sedang berjalan tidak berubah.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {confirmPanel === "error" && (
                <p className="rounded-[10px] border border-status-error/30 bg-status-error/10 px-3 py-2 text-[12px] text-status-error">
                  {confirmError}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={confirmBusy}>Batal</AlertDialogCancel>
                <AlertDialogAction
                  onClick={(event) => {
                    event.preventDefault();
                    if (pending) void submit(pending, false);
                  }}
                  disabled={confirmBusy}
                >
                  {confirmBusy && <Loader2 className="animate-spin" aria-hidden />}
                  Ganti model
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
