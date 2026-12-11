"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Server, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fetchProxyHealth, fetchProxyModelInfo } from "@/lib/gateway/client";
import type { GatewayModelInfo } from "@/lib/gateway/types";
import { formatContextLength } from "@/lib/format-context";

interface HealthSnapshot {
  ok: boolean;
  reason?: string;
  version?: string | null;
}

type State =
  | { phase: "loading" }
  | { phase: "ready"; info: GatewayModelInfo | null; infoReason?: string; health: HealthSnapshot };

interface StatusDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * /status — a non-persistent card: active model + effective context length
 * (`GET /api/gw/model/info`) and gateway reachability (`GET /api/gw/health`).
 * Nothing here is written to the transcript.
 */
export function StatusDialog({ open, onOpenChange }: StatusDialogProps) {
  const [state, setState] = useState<State>({ phase: "loading" });

  const load = useCallback(() => {
    setState({ phase: "loading" });
    void Promise.all([fetchProxyModelInfo(), fetchProxyHealth()]).then(([info, health]) => {
      setState({
        phase: "ready",
        info: info.ok ? info.data : null,
        infoReason: info.ok ? undefined : info.reason,
        health: { ok: health.ok, reason: health.reason, version: health.version },
      });
    });
  }, []);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[calc(100vw-32px)] gap-3 sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-[15px]">Status</DialogTitle>
          <DialogDescription className="text-[12px]">
            Ringkasan sesaat — tidak dikirim ke percakapan.
          </DialogDescription>
        </DialogHeader>

        {state.phase === "loading" ? (
          <div className="flex items-center gap-2 py-4 text-[13px] text-text-tertiary">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Memuat status…
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {/* Model */}
            <div className="rounded-[10px] border border-border bg-surface-2/40 px-3 py-2.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
                Model aktif
              </p>
              {state.info ? (
                <>
                  <p className="mt-0.5 truncate text-[14px] font-medium text-text-primary">
                    {state.info.model || "—"}
                  </p>
                  <p className="text-[12px] text-text-tertiary">
                    {state.info.provider || "provider tidak diketahui"}
                  </p>
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
                    <dt className="text-text-tertiary">Konteks efektif</dt>
                    <dd className="text-right text-text-primary tabular-nums">
                      {formatContextLength(state.info.effective_context_length)}
                    </dd>
                    {state.info.config_context_length > 0 && (
                      <>
                        <dt className="text-text-tertiary">Override konfigurasi</dt>
                        <dd className="text-right text-text-primary tabular-nums">
                          {formatContextLength(state.info.config_context_length)}
                        </dd>
                      </>
                    )}
                    {state.info.config_context_length <= 0 && state.info.auto_context_length > 0 && (
                      <>
                        <dt className="text-text-tertiary">Terdeteksi otomatis</dt>
                        <dd className="text-right text-text-primary tabular-nums">
                          {formatContextLength(state.info.auto_context_length)}
                        </dd>
                      </>
                    )}
                  </dl>
                </>
              ) : (
                <p className="mt-1 flex items-start gap-1.5 text-[12px] text-status-error">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  <span>Gagal membaca model — {state.infoReason}</span>
                </p>
              )}
            </div>

            {/* Gateway */}
            <div className="flex items-center gap-2.5 rounded-[10px] border border-border bg-surface-2/40 px-3 py-2.5">
              <Server className="size-4 shrink-0 text-text-tertiary" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-text-primary">Gateway</p>
                <p className="truncate text-[11px] text-text-tertiary">
                  {state.health.ok
                    ? state.health.version
                      ? `Terhubung · v${state.health.version}`
                      : "Terhubung"
                    : state.health.reason || "Tidak terhubung"}
                </p>
              </div>
              <span
                className={`flex shrink-0 items-center gap-1.5 text-[12px] ${
                  state.health.ok ? "text-status-connected" : "text-status-error"
                }`}
              >
                <span
                  aria-hidden
                  className={`size-1.5 rounded-full ${
                    state.health.ok ? "bg-status-connected" : "bg-status-error"
                  }`}
                />
                {state.health.ok ? "Aktif" : "Offline"}
              </span>
            </div>

            <Button variant="ghost" size="sm" onClick={load} className="self-end">
              <RefreshCw aria-hidden />
              Muat ulang
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
