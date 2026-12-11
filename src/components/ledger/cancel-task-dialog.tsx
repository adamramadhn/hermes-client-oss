"use client";

import { useEffect, useId, useRef, useState } from "react";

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
import { submitCancel } from "@/lib/ledger/cancel-flow";
import { newIdempotencyKey } from "@/lib/ledger/client";
import { teksAman } from "@/lib/ledger/escape";
import { MAKS_ALASAN_BATAL, validasiAlasan } from "@/lib/ledger/task-cancel";
import type { CairnTask, CancelResult } from "@/lib/ledger/types";

/**
 * Konfirmasi "Tutup task" (status akhir `dibatalkan`, tidak bisa dibuka lagi). Alasan wajib. Satu
 * Idempotency-Key per niat (dibuat saat dialog dibuka); kunci sinkron mencegah ketukan ganda.
 */
export function CancelTaskDialog({
  target,
  disabled,
  onClose,
  onDone,
  onConflict,
}: {
  target: { task: CairnTask; proyek: string } | null;
  disabled: boolean;
  onClose: () => void;
  onDone: (result: CancelResult) => void;
  /** 409 (data basi, anak/dependen aktif, antrean ci): dialog ditutup, data dimuat ulang. */
  onConflict: (pesan: string) => void;
}) {
  const open = target !== null;
  const [alasan, setAlasan] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const keyRef = useRef<string | null>(null);
  const inputId = useId();

  useEffect(() => {
    if (open) {
      setAlasan("");
      setError(null);
      keyRef.current = newIdempotencyKey();
    }
  }, [open, target?.task.id]);

  if (!target) return null;
  const v = validasiAlasan(alasan);
  const canSend = !sending && !disabled && v.ok;

  async function send() {
    if (!target || lock.current || !canSend) return;
    lock.current = true;
    setSending(true);
    setError(null);
    const outcome = await submitCancel(target.task.id, alasan, keyRef.current ?? newIdempotencyKey());
    lock.current = false;
    setSending(false);
    if (outcome.kind === "done") onDone(outcome.result);
    else if (outcome.kind === "reload") onConflict(outcome.pesan);
    else setError(outcome.pesan);
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => !sending && !next && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-balance">Tutup {target.task.id}?</AlertDialogTitle>
          <AlertDialogDescription className="text-pretty break-words [overflow-wrap:anywhere]">
            {teksAman(target.proyek)} · <span className="text-text-primary">{teksAman(target.task.judul)}</span>
            <br />
            Task ditandai <strong>dibatalkan</strong> dan tidak akan dikerjakan Seneschal. Ini status akhir: tidak bisa dibuka lagi
            (buat task baru bila perlu). Approval yang masih menunggu untuk task ini ikut dibatalkan.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className="text-[13px] font-medium text-text-secondary">
            Alasan <span className="text-status-error">(wajib)</span>
          </label>
          <input
            id={inputId}
            type="text"
            value={alasan}
            onChange={(e) => setAlasan(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void send();
              }
            }}
            maxLength={MAKS_ALASAN_BATAL}
            disabled={sending}
            aria-required
            aria-invalid={alasan.trim().length > 0 && !v.ok}
            placeholder="mis. Duplikat; sudah selesai lewat T-4"
            className="h-11 w-full rounded-[10px] border border-border-strong bg-canvas px-3 text-base text-text-primary outline-none placeholder:text-text-tertiary focus-visible:border-accent-brand/60 sm:text-sm"
          />
          {alasan.trim().length > 0 && !v.ok && <p className="text-[12px] text-status-error">{v.pesan}</p>}
        </div>

        {disabled && (
          <p role="status" className="text-sm text-status-approval">
            Data sedang basi atau gagal dimuat — penutupan dinonaktifkan sampai data segar.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-status-error">
            {error}
          </p>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={sending}>Batal</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!canSend}
            onClick={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            {sending ? "Mengirim…" : "Tutup task"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
