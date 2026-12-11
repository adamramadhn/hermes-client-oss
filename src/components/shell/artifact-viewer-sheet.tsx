"use client";

import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, Loader2, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SimpleCodeBlock } from "@/components/chat/simple-code-block";
import { copyPlain } from "@/lib/tap-copy";
import { artifactCodeLang } from "@/lib/artifact/classify";
import type { ArtifactRow } from "@/lib/inspector/types";
import { cn } from "cn";

/**
 * Preview artifact dari tab Artifacts Inspector: fetch /api/artifact?path=
 * (file dibaca langsung dari disk host), lalu render per kind — html di
 * iframe sandbox, image via data URL, teks via SimpleCodeBlock. Konvensi
 * sheet mengikuti settings-sheet / chat-top-bar (satu ✕ eksplisit).
 */

interface ArtifactData {
  ok: true;
  path: string;
  name: string;
  dir: string;
  size: number;
  mtimeMs: number;
  kind: "image" | "html" | "text";
  mime: string;
  content?: string;
  dataUrl?: string;
}

type ViewerState =
  | { phase: "loading" }
  | { phase: "error"; reason: string }
  | { phase: "ok"; data: ArtifactData };

const FETCH_TIMEOUT_MS = 15_000;

/** Warna badge A/M/D sama dengan daftar artifact di inspector. */
const CHANGE_STYLE: Record<ArtifactRow["change"], string> = {
  M: "text-status-approval",
  A: "text-status-connected",
  D: "text-status-error",
};

const CHANGE_LABEL: Record<ArtifactRow["change"], string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
};

function formatBytes(n: number): string {
  const fmt = (v: number) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 }).format(v);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${fmt(n / 1024)} kB`;
  return `${fmt(n / (1024 * 1024))} MB`;
}

function formatMtime(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

/** HTML dibuka di tab baru via blob URL; revoke 60 detik cukup untuk load. */
function openHtmlInNewTab(html: string): void {
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function ArtifactViewerSheet({
  artifact,
  open,
  onClose,
}: {
  artifact: ArtifactRow | null;
  open: boolean;
  onClose: () => void;
}) {
  const [state, setState] = useState<ViewerState>({ phase: "loading" });
  // Guard in-flight: fetch untuk path yang sama tidak dijalankan dobel.
  const inflightRef = useRef<string | null>(null);
  const path = artifact?.path ?? "";

  useEffect(() => {
    if (!open || !path) return;
    if (inflightRef.current === path) return;
    inflightRef.current = path;

    const controller = new AbortController();
    let cancelled = false;
    setState({ phase: "loading" });
    const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    void (async () => {
      try {
        const res = await fetch(`/api/artifact?path=${encodeURIComponent(path)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const json = (await res.json()) as ArtifactData | { ok: false; reason?: string };
        if (cancelled) return;
        if (!res.ok || !json.ok) {
          setState({
            phase: "error",
            reason:
              (!json.ok && json.reason) ||
              (res.ok ? "Gagal memuat artifact" : `Gagal memuat (HTTP ${res.status})`),
          });
          return;
        }
        setState({ phase: "ok", data: json });
      } catch (error) {
        if (cancelled) return;
        setState({
          phase: "error",
          reason:
            error instanceof DOMException && error.name === "AbortError"
              ? "Waktu tunggu habis (15 detik)"
              : "Gagal memuat artifact",
        });
      } finally {
        if (inflightRef.current === path) inflightRef.current = null;
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort(); // abort saat sheet close / ganti artifact
      if (inflightRef.current === path) inflightRef.current = null;
    };
  }, [open, path]);

  const data = state.phase === "ok" ? state.data : null;
  const meta = data
    ? `${data.dir} · ${formatBytes(data.size)} · ${formatMtime(data.mtimeMs)}`
    : (artifact?.dir ?? "");

  const toolbarButton =
    "h-8 rounded-[8px] border border-border bg-surface-2 px-2.5 text-[12px] font-medium text-text-secondary transition-colors hover:bg-surface-3 hover:text-text-primary";

  return (
    <Sheet open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="flex w-full max-w-none flex-col gap-0 border-border bg-surface-1 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] data-[side=right]:w-full sm:max-w-[640px] data-[side=right]:sm:max-w-[640px]"
      >
        <SheetHeader className="border-b border-border py-2.5 pr-2 pl-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <SheetTitle
                className="truncate font-mono text-[14px] font-semibold text-text-primary"
                title={artifact?.name ?? undefined}
              >
                {artifact?.name ?? "Artifact"}
              </SheetTitle>
              <div className="mt-0.5 flex min-w-0 items-center gap-2">
                <SheetDescription className="truncate text-[12px] text-text-tertiary">
                  {meta}
                </SheetDescription>
                {artifact && (
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-surface-2 font-mono text-[11px] font-semibold",
                      CHANGE_STYLE[artifact.change]
                    )}
                    aria-label={CHANGE_LABEL[artifact.change]}
                    title={CHANGE_LABEL[artifact.change]}
                  >
                    {artifact.change}
                  </span>
                )}
              </div>
            </div>
            {/* TEPAT SATU ✕ eksplisit (showCloseButton={false} di atas). */}
            <SheetClose asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Tutup" className="shrink-0">
                <X className="text-text-secondary" aria-hidden />
              </Button>
            </SheetClose>
          </div>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
          {state.phase === "loading" && (
            <div className="grid flex-1 place-items-center">
              <div className="flex flex-col items-center gap-2 text-text-tertiary">
                <Loader2 className="size-5 animate-spin" aria-hidden />
                <span className="text-[13px]">Memuat…</span>
              </div>
            </div>
          )}

          {state.phase === "error" && (
            <div className="grid flex-1 place-items-center">
              <div className="flex flex-col items-center gap-3 text-center">
                <TriangleAlert className="size-5 text-status-error" aria-hidden />
                <p className="max-w-[280px] text-[13px] text-text-secondary" role="alert">
                  {state.reason}
                </p>
                <Button variant="secondary" size="sm" onClick={onClose}>
                  Tutup
                </Button>
              </div>
            </div>
          )}

          {data !== null && data.kind === "html" && (
            <>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={toolbarButton}
                  onClick={() => openHtmlInNewTab(data.content ?? "")}
                >
                  <span className="flex items-center gap-1.5">
                    <ExternalLink className="size-3.5" aria-hidden />
                    Tab baru
                  </span>
                </button>
                <button
                  type="button"
                  className={toolbarButton}
                  onClick={() => void copyPlain(data.content ?? "")}
                >
                  <span className="flex items-center gap-1.5">
                    <Copy className="size-3.5" aria-hidden />
                    Salin
                  </span>
                </button>
              </div>
              <iframe
                sandbox="allow-scripts"
                srcDoc={data.content ?? ""}
                title={data.name}
                className="h-[40vh] w-full rounded-[10px] border border-border bg-white"
              />
            </>
          )}

          {data !== null && data.kind === "image" && (
            <>
              <div className="flex items-center gap-2">
                {/* href dataUrl + download: simpan/buka gambar langsung. */}
                <a href={data.dataUrl} download={data.name} className={toolbarButton}>
                  <span className="flex items-center gap-1.5">
                    <ExternalLink className="size-3.5" aria-hidden />
                    Tab baru
                  </span>
                </a>
              </div>
              <div className="grid flex-1 place-items-center">
                {/* eslint-disable-next-line @next/next/no-img-element -- data URL lokal, bukan konten remote */}
                <img
                  src={data.dataUrl}
                  alt={data.name}
                  className="max-h-[60vh] max-w-full rounded-[10px] border border-border object-contain"
                />
              </div>
            </>
          )}

          {data !== null && data.kind === "text" && (
            <SimpleCodeBlock code={data.content ?? ""} lang={artifactCodeLang(data.name)} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
