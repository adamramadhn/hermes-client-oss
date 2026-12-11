"use client";

import { useEffect, useId, useRef, useState } from "react";

import { cn } from "cn";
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
import { JENIS_LABEL, noteRequired, setujuDiizinkan, type ApprovalCard } from "@/lib/ledger/card";
import { newIdempotencyKey } from "@/lib/ledger/client";
import { submitDecision } from "@/lib/ledger/decision-flow";
import type { DecisionResult, Keputusan } from "@/lib/ledger/types";
import { reloadApp } from "@/lib/pwa/reload-app";

/**
 * Konfirmasi sebelum keputusan terkirim. Satu Idempotency-Key per niat
 * (dibuat saat dialog dibuka, dipakai ulang saat "coba lagi"); kunci sinkron
 * (ref) mencegah ketukan ganda mengirim dua kali.
 */
export function DecisionDialog({
  card,
  keputusan,
  onClose,
  onDone,
  onConflict,
  disabled,
}: {
  card: ApprovalCard;
  keputusan: Keputusan | null;
  onClose: () => void;
  onDone: (result: DecisionResult, keputusan: Keputusan) => void;
  /** Data basi (409: versi lama / sudah digantikan / sudah diputuskan): dialog ditutup, data dimuat ulang. Tidak ada retry otomatis. */
  onConflict: (pesan: string) => void;
  /** Data basi / error: kirim dinonaktifkan walau dialog terbuka. */
  disabled: boolean;
}) {
  const open = keputusan !== null;
  const [catatan, setCatatan] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 422 versi_wajib: JS lama — tawarkan muat ulang aplikasi, kirim dinonaktifkan. */
  const [appReload, setAppReload] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const lock = useRef(false);
  const keyRef = useRef<string | null>(null);
  const noteId = useId();

  useEffect(() => {
    if (open) {
      setCatatan("");
      setError(null);
      setAppReload(null);
      keyRef.current = newIdempotencyKey();
    }
  }, [open, keputusan]);

  if (!keputusan) return null;
  const wajib = noteRequired(card.jenis, keputusan);
  const trimmed = catatan.trim();
  // Pertahanan berlapis: kartu tak dikenal tidak pernah bisa disetujui walau dialog terbuka.
  const bentukSah = setujuDiizinkan(card, keputusan);
  const canSend = !sending && !disabled && !appReload && !card.digantikan && bentukSah && (!wajib || trimmed.length > 0);
  const setuju = keputusan === "setuju";

  async function send() {
    if (!keputusan || lock.current || !canSend) return;
    lock.current = true;
    setSending(true);
    setError(null);
    const outcome = await submitDecision(card, keputusan, trimmed, keyRef.current ?? newIdempotencyKey());
    lock.current = false;
    setSending(false);
    if (outcome.kind === "done") onDone(outcome.result, keputusan);
    else if (outcome.kind === "reload") onConflict(outcome.pesan);
    else if (outcome.kind === "app-reload") setAppReload(outcome.pesan);
    else setError(outcome.pesan);
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => !sending && !next && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-balance">
            {setuju ? "Setujui" : "Tolak"} {card.id}?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-pretty break-words [overflow-wrap:anywhere]">
            {card.proyek} · {JENIS_LABEL[card.jenis]}
            {card.task ? ` · ${card.task}` : ""}
            <br />
            <span className="text-text-primary">{card.keputusan ?? "(keputusan tidak diisi)"}</span>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={noteId} className="text-[13px] font-medium text-text-secondary">
            Catatan {wajib ? <span className="text-status-error">(wajib)</span> : "(opsional)"}
          </label>
          <textarea
            id={noteId}
            value={catatan}
            onChange={(e) => setCatatan(e.target.value)}
            maxLength={4000}
            rows={3}
            disabled={sending}
            aria-required={wajib}
            placeholder={wajib ? (setuju ? "Alasan waiver…" : "Alasan menolak…") : "Catatan untuk agent…"}
            className="min-h-[5rem] w-full resize-y rounded-[10px] border border-border-strong bg-canvas px-3 py-2 text-base text-text-primary outline-none placeholder:text-text-tertiary focus-visible:border-accent-brand/60 sm:text-sm"
          />
        </div>

        {disabled && (
          <p role="status" className="text-sm text-status-approval">
            Data sedang basi atau gagal dimuat — keputusan dinonaktifkan sampai data segar.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-status-error">
            {error}
          </p>
        )}
        {appReload && (
          <div role="alert" className="flex flex-col items-start gap-2 text-sm text-status-approval">
            <p className="text-pretty">{appReload}</p>
            <button
              type="button"
              disabled={reloading}
              onClick={() => {
                setReloading(true);
                void reloadApp();
              }}
              className="inline-flex items-center rounded-full border border-border-strong bg-surface-1 px-3 py-1.5 text-[13px] font-medium text-text-primary touch-manipulation hover:bg-surface-2 disabled:opacity-60"
            >
              {reloading ? "Memuat ulang…" : "Muat ulang aplikasi"}
            </button>
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={sending}>Batal</AlertDialogCancel>
          <AlertDialogAction
            variant={setuju ? "default" : "destructive"}
            disabled={!canSend}
            className={cn(setuju && "text-on-accent")}
            onClick={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            {sending ? "Mengirim…" : setuju ? "Kirim: Setuju" : "Kirim: Tolak"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
