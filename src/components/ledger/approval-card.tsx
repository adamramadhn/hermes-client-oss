"use client";

import { Check, X } from "lucide-react";

import { cn } from "cn";
import { Pill } from "@/components/ledger/ledger-bits";
import { Button } from "@/components/ui/button";
import { ATTENTION_FRAME } from "@/components/home/home-hero";
import { KartuTerstruktur } from "@/components/ledger/kartu-terstruktur";
import { bolehSetuju, GERBANG_LABEL, idSah, JENIS_LABEL, peranLabel, type ApprovalCard as Card } from "@/lib/ledger/card";
import type { Keputusan, PeranPembuat } from "@/lib/ledger/types";

const KOSONG = <span className="text-text-tertiary italic">tidak diisi</span>;

/**
 * Teks kartu: `\n` dipertahankan (daftar "satu baris per berkas" daemon) dan baris
 * panjang tanpa spasi (path, SHA, judul raksasa) dipatahkan di mana saja agar
 * tidak melebar di HP. Isi selalu teks React yang sudah di-escape (card.ts).
 */
export const TEKS_KARTU = "whitespace-pre-line break-words [overflow-wrap:anywhere]";

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[11px] font-semibold tracking-wide text-text-tertiary uppercase">{label}</dt>
      <dd className={cn("min-w-0 text-[14px] leading-snug text-pretty text-text-primary", TEKS_KARTU)}>{children}</dd>
    </div>
  );
}

/** Penanda penulis isi kartu, dari `dibuat_peran` Cairn (bukan dari isi kartu). */
function PenulisPill({ peran }: { peran: PeranPembuat }) {
  const tone = peran === "system" ? "ok" : peran === "owner" ? "neutral" : "attention";
  const label = peran === "system" ? "ditulis daemon" : peran === "owner" ? "ditulis owner" : peran === "agent" ? "ditulis agent" : "penulis tak diketahui";
  return (
    <Pill tone={tone} className="align-middle">
      {label}
    </Pill>
  );
}

const TAK_ADA_JUDUL = <span className="text-text-tertiary italic">judul tak tersedia</span>;

/**
 * Kartu approval berformat tetap: Proyek + digest 2 kalimat, Keputusan,
 * Konteks, Opsi, Dampak, Pending terkait. Tombol nonaktif bila data basi.
 *
 * Dua sumber dipisah jelas: blok "Dari Cairn" (task, pending, gerbang: data
 * ledger, otoritatif) dan blok "Ditulis agent" (isi `kartu`, tidak
 * diverifikasi). Blok Cairn menunjukkan apa yang sebenarnya disetujui.
 */
export function ApprovalCard({
  card,
  canDecide,
  decided,
  onDecide,
}: {
  card: Card;
  canDecide: boolean;
  /** Keputusan yang baru saja terkirim dari perangkat ini (sampai data dimuat ulang). */
  decided: Keputusan | null;
  onDecide: (keputusan: Keputusan) => void;
}) {
  // Approval yang sudah digantikan tidak boleh diputuskan, apa pun keadaan data.
  const canAct = canDecide && !card.digantikan && idSah(card);
  // Kartu yang gagal validasi: tombol Setuju TIDAK ditampilkan (Tolak tetap ada).
  const setujuTampil = bolehSetuju(card);
  const takDikenal = card.struktur.kind === "tak-dikenal" ? card.struktur : null;
  return (
    <article
      aria-labelledby={`${card.id}-title`}
      data-pixel="card"
      data-digantikan={card.digantikan ? "true" : undefined}
      className={cn(
        "pixel-frame flex flex-col gap-3 rounded-[12px] border border-status-approval/35 bg-surface-1 p-3.5",
        ATTENTION_FRAME,
        card.digantikan && "opacity-75"
      )}
    >
      <header className="flex flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <h3 id={`${card.id}-title`} className="min-w-0 flex-1 truncate text-[15px] font-semibold text-text-primary">
            {card.proyek}
          </h3>
          <Pill tone={card.jenis === "tunda" ? "attention" : card.jenis === "sensitif" ? "danger" : "neutral"}>
            {JENIS_LABEL[card.jenis]}
          </Pill>
          <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{card.id}</span>
        </div>
        {card.digantikan && (
          <p role="status" data-testid="digantikan" className="flex flex-wrap items-center gap-1.5 text-[13px] text-text-secondary">
            <Pill tone="danger">{card.digantikanOleh ? `Digantikan oleh ${card.digantikanOleh}` : "Digantikan approval lebih baru"}</Pill>
            Tidak berlaku lagi; putuskan approval terbaru.
          </p>
        )}
        {takDikenal && (
          <p role="alert" data-testid="kartu-tak-dikenal" className={cn("rounded-[8px] bg-status-error/10 px-2.5 py-2 text-[13px] text-status-error", TEKS_KARTU)}>
            <strong>Kartu tidak dikenal</strong>: {takDikenal.alasan}. Bentuk kartu tidak lolos validasi, jadi tombol Setuju
            disembunyikan. Tolak tetap bisa.
          </p>
        )}
        {card.digest.teks ? (
          <p className={cn("text-[13px] leading-snug text-text-secondary", TEKS_KARTU)}>
            {card.digest.teks}
            {card.digest.sumber === "otomatis" && (
              <Pill className="ml-1.5 align-middle" tone="info">
                ringkasan otomatis
              </Pill>
            )}
            {card.digest.sumber === "kartu" && (
              <span className="ml-1.5">
                <PenulisPill peran={card.peran} />
              </span>
            )}
          </p>
        ) : (
          <p className="text-[13px] text-text-tertiary italic">digest tak tersedia</p>
        )}
      </header>

      <section aria-label="Data dari Cairn" data-testid="dari-cairn" className="rounded-[8px] bg-surface-2 px-2.5 py-2">
        <p className="mb-1 text-[11px] font-semibold tracking-wide text-text-tertiary uppercase">Dari Cairn</p>
        <dl className="flex flex-col gap-1 text-[13px] leading-snug text-text-primary">
          <div className="flex gap-1.5">
            <dt className="shrink-0 text-text-tertiary">Task</dt>
            <dd className={cn("min-w-0", TEKS_KARTU)}>
              {card.task ? (
                <>
                  <span className="font-mono text-[12px]">{card.task}</span> · {card.taskJudul ?? TAK_ADA_JUDUL}
                </>
              ) : (
                <span className="text-text-tertiary">tanpa task</span>
              )}
            </dd>
          </div>
          {card.pending && (
            <div className="flex gap-1.5">
              <dt className="shrink-0 text-text-tertiary">Pending</dt>
              <dd className={cn("min-w-0", TEKS_KARTU)}>
                <span className="font-mono text-[12px]">{card.pending.id}</span> · {card.pending.judul ?? TAK_ADA_JUDUL}
              </dd>
            </div>
          )}
          {card.gerbang && (
            <div className="flex gap-1.5">
              <dt className="shrink-0 text-text-tertiary">Gerbang</dt>
              <dd>{GERBANG_LABEL[card.gerbang]}</dd>
            </div>
          )}
          <div className="flex gap-1.5">
            <dt className="shrink-0 text-text-tertiary">Dibuat</dt>
            <dd data-testid="dibuat-peran" className="min-w-0">
              {peranLabel(card.peran)}
            </dd>
          </div>
        </dl>
      </section>

      <KartuTerstruktur card={card} />

      <section
        aria-label={`Isi kartu, ditulis ${peranLabel(card.peran)}`}
        data-testid="ditulis-agent"
        className="flex min-w-0 flex-col gap-2 border-l-2 border-status-approval/40 pl-2.5"
      >
        <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-text-tertiary">
          <PenulisPill peran={card.peran} />
          {card.peran === "system"
            ? "isi di bawah ditulis kode daemon; data agent di dalamnya sudah di-escape"
            : "isi di bawah tidak diverifikasi Cairn"}
        </p>
        <dl className="flex flex-col gap-2.5">
          <Field label="Keputusan">{card.keputusan ?? KOSONG}</Field>
          <Field label="Konteks">{card.konteks ?? KOSONG}</Field>
          <Field label="Opsi">
            {card.opsi.length === 0 ? (
              KOSONG
            ) : card.opsi.length === 1 ? (
              card.opsi[0]
            ) : (
              <ul className="flex list-disc flex-col gap-0.5 pl-4">
                {card.opsi.map((o, i) => (
                  <li key={i}>{o}</li>
                ))}
              </ul>
            )}
          </Field>
          <Field label="Dampak">{card.dampak ?? KOSONG}</Field>
        </dl>
      </section>

      <dl>
        <Field label="Pending terkait">
          {card.pendingTerkait.length === 0 ? (
            <span className="text-text-tertiary">tidak ada</span>
          ) : (
            <span className="flex flex-wrap gap-1">
              {card.pendingTerkait.map((id) => (
                <a key={id} href={`#${id}`} className="font-mono text-[12px] text-accent-ink underline-offset-2 hover:underline">
                  {id}
                </a>
              ))}
            </span>
          )}
        </Field>
      </dl>

      {decided ? (
        <p role="status" className={cn("text-sm font-medium", decided === "setuju" ? "text-status-connected" : "text-status-error")}>
          {decided === "setuju" ? "Disetujui" : "Ditolak"} — menunggu data terbaru…
        </p>
      ) : (
        <div className="flex gap-2">
          {setujuTampil && (
            <Button
              disabled={!canAct}
              onClick={() => onDecide("setuju")}
              className="h-11 flex-1 gap-1.5 rounded-[10px] text-[14px] font-semibold text-on-accent hover:bg-accent-hover"
              data-pixel="button"
            >
              <Check className="size-4" aria-hidden /> Setuju
            </Button>
          )}
          <Button
            variant="destructive"
            disabled={!canAct}
            onClick={() => onDecide("tolak")}
            className="h-11 flex-1 gap-1.5 rounded-[10px] text-[14px] font-semibold"
            data-pixel="button"
          >
            <X className="size-4" aria-hidden /> Tolak
          </Button>
        </div>
      )}
    </article>
  );
}
