"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, RefreshCw } from "lucide-react";

import { cn } from "cn";
import { Toast } from "@/components/chat/toast";
import { ApprovalCard } from "@/components/ledger/approval-card";
import { CancelTaskDialog } from "@/components/ledger/cancel-task-dialog";
import { DecisionDialog } from "@/components/ledger/decision-dialog";
import { EmptyNote, LedgerSection, PushStatusLine } from "@/components/ledger/ledger-bits";
import { PendingSection } from "@/components/ledger/pending-section";
import { QueueSection } from "@/components/ledger/queue-section";
import { TaskSection } from "@/components/ledger/task-section";
import { useLedgerOverview, useLedgerPushStatus } from "@/hooks/use-ledger";
import { useNow } from "@/hooks/use-now";
import { toApprovalCard, type ApprovalCard as Card } from "@/lib/ledger/card";
import { announceLedgerChanged } from "@/lib/ledger/client";
import { canDecide, errorTitle, formatLastOk, isStale, pushStatusView, showNothingWaiting } from "@/lib/ledger/state";
import type { CairnTask, Keputusan } from "@/lib/ledger/types";
import { rapikanOverview } from "@/lib/ledger/view";

/**
 * Layar /ledger: menunggu keputusan, pending terbuka per proyek, antrean PR, task aktif (tutup task) +
 * task dibatalkan.
 * Tanpa mock: gagal → banner error; data sukses terakhir tetap tampil
 * diredupkan + basi dengan tombol keputusan nonaktif.
 */
export function LedgerView() {
  const { state, refresh } = useLedgerOverview();
  const { state: pushState } = useLedgerPushStatus();
  const now = useNow();
  const push = pushStatusView(pushState, now);
  const [intent, setIntent] = useState<{ card: Card; keputusan: Keputusan } | null>(null);
  const [tutup, setTutup] = useState<{ task: CairnTask; proyek: string } | null>(null);
  const [decided, setDecided] = useState<Record<string, Keputusan>>({});
  const [toast, setToast] = useState<string | null>(null);
  /** Pesan konflik (data basi) yang tetap tampil sampai ditutup; toast terlalu singkat untuk ini. */
  const [notice, setNotice] = useState<string | null>(null);

  // Entri null / rusak dari Cairn dibuang sebelum dipakai (Map, urutan, render).
  const data = useMemo(() => (state.data ? rapikanOverview(state.data) : null), [state.data]);
  const stale = isStale(state);
  const decidable = canDecide(state);
  const lastOk = formatLastOk(state.lastOkAt, now);

  // Data baru dari server menggantikan tanda "baru diputuskan" lokal.
  useEffect(() => setDecided({}), [data]);

  const cards = useMemo(() => {
    if (!data) return [];
    const names = new Map(data.projects.map((p) => [p.id, p.nama]));
    const tasks = new Map(data.tasks.map((t) => [t.id, t]));
    const openPending = data.pending.ok ? data.pending.data : [];
    return data.approvals.map((a, indeks) =>
      toApprovalCard(a, {
        projectName: names.get(a?.project),
        taskTitle: a?.task ? tasks.get(a.task)?.judul : undefined,
        digest: a ? data.digests[a.project] : undefined,
        openPending,
        tasks,
        indeks,
      })
    );
  }, [data]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header data-pixel="bar" className="pt-safe flex min-h-14 shrink-0 items-center gap-2 border-b border-border px-4 lg:h-14 lg:px-6 lg:pt-0">
        <Link href="/" aria-label="Kembali ke beranda" className="touch-hit -ml-1.5 shrink-0 rounded-md p-1 lg:hidden">
          <ChevronLeft className="size-[22px] text-text-secondary" aria-hidden />
        </Link>
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 data-pixel="title" className="truncate text-base leading-tight font-semibold text-text-primary">
            Ledger
          </h1>
          <p className="truncate text-xs leading-tight text-text-tertiary" aria-live="polite">
            {lastOk ? `Terakhir dimuat ${lastOk}` : state.loading ? "Memuat…" : "Belum pernah berhasil dimuat"}
          </p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={state.loading}
          aria-label="Muat ulang"
          className="touch-hit -mr-1.5 flex size-10 items-center justify-center rounded-[10px] text-text-secondary hover:bg-surface-2 disabled:opacity-60"
        >
          <RefreshCw className={cn("size-[18px]", state.loading && "animate-spin")} aria-hidden />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-6 px-4 pt-4 pb-safe lg:px-6 lg:pt-6">
          <PushStatusLine view={push} />
          {notice && (
            <div role="alert" className="flex items-start gap-2 rounded-[12px] border border-status-approval/50 bg-status-approval/10 px-3.5 py-3">
              <p className="min-w-0 flex-1 text-[13px] leading-snug text-pretty text-text-primary">{notice}</p>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="shrink-0 rounded-[8px] bg-surface-3 px-2.5 py-1 text-[12px] font-medium text-text-primary hover:bg-surface-2"
              >
                Tutup
              </button>
            </div>
          )}
          {state.error && (
            <div role="alert" className="flex flex-col gap-1 rounded-[12px] border border-status-error/50 bg-status-error/10 px-3.5 py-3">
              <p className="text-sm font-semibold text-status-error">Ledger gagal dimuat — {errorTitle(state.error)}</p>
              <p className="text-[13px] text-text-primary">{state.error.pesan}</p>
              <p className="text-[12px] text-text-secondary">
                {stale
                  ? `Menampilkan data terakhir yang berhasil dimuat${lastOk ? ` (${lastOk})` : ""}. Data ini basi; keputusan dinonaktifkan.`
                  : "Belum ada data yang berhasil dimuat."}
              </p>
              <button
                type="button"
                onClick={refresh}
                disabled={state.loading}
                className="mt-1 self-start rounded-[8px] bg-surface-3 px-3 py-1.5 text-[13px] font-medium text-text-primary hover:bg-surface-2 disabled:opacity-60"
              >
                {state.loading ? "Mencoba…" : "Coba lagi"}
              </button>
            </div>
          )}

          {!data && !state.error && (
            <div className="flex flex-col gap-3" aria-hidden>
              {[0, 1].map((i) => (
                <div key={i} className="flex flex-col gap-2 rounded-[12px] bg-surface-2/50 p-3.5">
                  <div className="h-4 w-1/2 animate-pulse rounded bg-surface-3" />
                  <div className="h-3 w-full animate-pulse rounded bg-surface-3/70" />
                  <div className="h-3 w-3/4 animate-pulse rounded bg-surface-3/70" />
                </div>
              ))}
            </div>
          )}

          {data && (
            <div className={cn("flex flex-col gap-6 transition-opacity", stale && "opacity-55")} aria-busy={state.loading}>
              {stale && (
                <p className="-mb-3 text-[11px] font-semibold tracking-wide text-status-approval uppercase">Basi</p>
              )}
              <LedgerSection id="ledger-waiting" title="Menunggu keputusan" count={data.approvals.length}>
                {showNothingWaiting(state) ? (
                  <EmptyNote>Tidak ada yang menunggu keputusan.</EmptyNote>
                ) : (
                  cards.map((card) => (
                    <ApprovalCard
                      key={card.id}
                      card={card}
                      canDecide={decidable}
                      decided={decided[card.id] ?? null}
                      onDecide={(keputusan) => {
                        setNotice(null);
                        setIntent({ card, keputusan });
                      }}
                    />
                  ))
                )}
              </LedgerSection>
              <PendingSection pending={data.pending} projects={data.projects} tasks={data.tasks} />
              <QueueSection queue={data.queue} tasks={data.tasks} />
              <TaskSection
                tasks={data.tasks}
                projects={data.projects}
                canClose={decidable}
                onClose={(row) => {
                  setNotice(null);
                  setTutup(row);
                }}
              />
              <Link href="/seneschal" className="self-start text-[13px] text-accent-ink underline-offset-2 hover:underline">
                Seneschal: status &amp; kendali daemon →
              </Link>
            </div>
          )}
        </div>
      </div>

      {intent && (
        <DecisionDialog
          card={intent.card}
          keputusan={intent.keputusan}
          disabled={!decidable}
          onClose={() => setIntent(null)}
          onConflict={(pesan) => {
            // Kartu yang dilihat sudah basi: tutup dialog (jangan kirim ulang dengan versi lama),
            // tampilkan pesan, ambil ulang daftar. Pemutus meninjau kartu segar lebih dulu.
            setIntent(null);
            setNotice(pesan);
            announceLedgerChanged();
          }}
          onDone={(result, keputusan) => {
            setIntent(null);
            setDecided((d) => ({ ...d, [intent.card.id]: keputusan }));
            setToast(
              `${intent.card.id} ${keputusan === "setuju" ? "disetujui" : "ditolak"}${result.replayed ? " (sudah tercatat)" : ""}`
            );
            announceLedgerChanged();
          }}
        />
      )}
      <CancelTaskDialog
        target={tutup}
        disabled={!decidable}
        onClose={() => setTutup(null)}
        onConflict={(pesan) => {
          setTutup(null);
          setNotice(pesan);
          announceLedgerChanged();
        }}
        onDone={(result) => {
          setTutup(null);
          setToast(`${result.task.id} ditutup (dibatalkan)${result.replayed ? " — sudah tercatat" : ""}`);
          announceLedgerChanged();
        }}
      />
      <Toast message={toast} onDone={() => setToast(null)} />
    </div>
  );
}
