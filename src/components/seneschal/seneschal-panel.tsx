"use client";

import Link from "next/link";
import { useEffect, useRef, type RefObject } from "react";

import { cn } from "cn";
import { ArahanPanel, type PropsArahan } from "@/components/seneschal/arahan-panel";
import { KuotaPanel, type PropsKuota } from "@/components/seneschal/kuota-panel";
import { EmptyNote, LedgerSection, Pill, type Tone } from "@/components/ledger/ledger-bits";
import type { GalatApi } from "@/lib/seneschal/browser";
import type { StatusPwa, TugasPwa, VersiPwa } from "@/lib/seneschal/kontrak";
import {
  aksiTersedia,
  barisTugas,
  LABEL_TARGET,
  ringkasAktivitas,
  ringkasStatus,
  TARGET_URUT,
  jalankanFokus,
  lanjutkanFokus,
  targetFokus,
  type Alur,
  type TargetFokus,
  type Langkah,
  type Nada,
} from "@/lib/seneschal/tampilan";

/**
 * Tampilan /seneschal tanpa efek samping (diuji SSR): status daemon, tombol kendali dengan alur
 * konfirmasi, daftar tugas. Data sudah divalidasi kontrak; teks di-escape di tampilan.ts.
 */

const NADA: Record<Nada, Tone> = { ok: "ok", perhatian: "attention", bahaya: "danger", netral: "neutral" };

export interface PropsPanel {
  status: StatusPwa | null;
  galatStatus: GalatApi | null;
  tugas: TugasPwa[] | null;
  /** Versi kontrak daemon untuk daftar tugas (1 = daemon lama: tanpa putaran/kode/tautan PR). */
  versiTugas?: VersiPwa | null;
  galatTugas: GalatApi | null;
  memuat: boolean;
  sibuk: boolean;
  alur: Alur;
  pemberitahuan: { teks: string; nada: Nada } | null;
  onJeda: () => void;
  onLanjut: () => void;
  onLangkah: (l: Langkah) => void;
  /** Kotak "Arahan baru" (v3); tanpa = tidak ditampilkan. */
  arahan?: PropsArahan;
  /** Panel "Kuota mingguan" (v4); tanpa = tidak ditampilkan. */
  kuota?: PropsKuota;
}

/** h-11 = 44px: target sentuh minimum (sama dengan tombol keputusan di approval-card.tsx). */
const TOMBOL = "h-11 rounded-[10px] px-3.5 text-[13px] font-semibold disabled:opacity-50";

type RefFokus = Record<TargetFokus, RefObject<HTMLElement | null>>;

/** Tautan ke /ledger berbentuk tombol (44px): approval tetap hanya di sana (K4). */
function KeLedger({ teks }: { teks: string }) {
  return (
    <Link href="/ledger" data-testid="ke-ledger" className={cn(TOMBOL, "inline-flex items-center self-start bg-status-approval/20 text-text-primary")}>
      {teks}
    </Link>
  );
}

function Aktivitas({ status, tugas, versi }: { status: StatusPwa; tugas: TugasPwa[] | null; versi: VersiPwa | null | undefined }) {
  // Review #29 S1: batas 24 jam dihitung pada jam SERVER (`StatusPwa.waktu`), bukan jam HP yang bisa melenceng.
  const a = ringkasAktivitas(status, tugas, Date.parse(status.waktu) || Date.now());
  return (
    <div data-testid="aktivitas" className="flex flex-col gap-2 rounded-[12px] bg-surface-2/60 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={NADA[a.nada]} className="px-2.5 py-1 text-[13px]">
          {a.teks}
        </Pill>
        {a.rincian.map((r) => (
          <Pill key={r.status} tone={NADA[r.nada]}>
            {r.label} {r.n}
          </Pill>
        ))}
      </div>
      {a.pemilik > 0 && <KeLedger teks={`Buka /ledger — ${a.pemilik} task menunggu persetujuan`} />}
      {versi === 1 && (
        <p data-testid="daemon-v1" className="text-[12px] text-text-tertiary">
          Daemon masih kontrak v1: putaran, kode berhenti, dan tautan PR belum tersedia sampai daemon diperbarui.
        </p>
      )}
    </div>
  );
}

function BarisTugasItem({ t }: { t: TugasPwa }) {
  const b = barisTugas(t);
  return (
    <li data-testid={`tugas-${b.task}`} className="flex flex-col gap-1 rounded-[10px] bg-surface-2/60 px-3 py-2 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-[12px] text-text-primary">{b.task}</span>
        <Pill tone={NADA[b.nada]}>{b.status}</Pill>
        {b.putaran && <span className="text-[12px] text-text-secondary">{b.putaran}</span>}
        <span className="ml-auto text-[11px] text-text-tertiary">{b.diperbarui}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-text-secondary">
        {b.prUrl ? (
          <a
            href={b.prUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="tautan-pr"
            className="-my-2 inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-2"
          >
            PR {b.pr}
          </a>
        ) : (
          <span>PR {b.pr}</span>
        )}
        <span className="font-mono text-[11px] text-text-tertiary">{b.head}</span>
        {b.slot !== "—" && <span>slot {b.slot}</span>}
      </div>
      {b.kode && (
        <p data-testid="kode" className={cn("text-[12px]", t.status === "berhenti" ? "text-status-error" : "text-text-secondary")}>
          {b.kode.makna}: {b.kode.teks} <code className="font-mono text-[11px] break-all text-text-tertiary">{b.kode.kode}</code>
        </p>
      )}
      {b.keLedger && <KeLedger teks="Periksa kartu di /ledger" />}
    </li>
  );
}

function BelumAktif({ g }: { g: GalatApi }) {
  return (
    <div role="alert" data-testid="belum-aktif" className="flex flex-col gap-1 rounded-[12px] border border-status-approval/50 bg-status-approval/10 px-3.5 py-3">
      <p className="text-sm font-semibold text-text-primary">Seneschal belum aktif</p>
      <p className="text-[13px] text-text-secondary">{g.pesan}</p>
    </div>
  );
}

function GalatKotak({ judul, g }: { judul: string; g: GalatApi }) {
  return (
    <div role="alert" data-testid="galat" className="flex flex-col gap-1 rounded-[12px] border border-status-error/50 bg-status-error/10 px-3.5 py-3">
      <p className="text-sm font-semibold text-status-error">{judul}</p>
      <p className="text-[13px] break-words text-text-primary [overflow-wrap:anywhere]">{g.pesan}</p>
      <p className="font-mono text-[11px] text-text-tertiary">{g.galat}</p>
    </div>
  );
}

function Kendali({ refs, ...p }: PropsPanel & { refs: RefFokus }) {
  const a = aksiTersedia(p.status);
  const mati = p.sibuk || !p.status;
  if (p.alur.tahap === "konfirmasi-reset") {
    return (
      <div
        data-testid="konfirmasi-reset"
        ref={refs["panel-konfirmasi-reset"] as RefObject<HTMLDivElement>}
        tabIndex={-1}
        className="flex flex-col gap-2 rounded-[12px] border border-border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <p className="text-[13px] text-text-primary">Reset batas harian sekarang? Penjadwal boleh memulai sesi baru lagi hari ini.</p>
        <div className="flex gap-2">
          <button type="button" disabled={mati} onClick={() => p.onLangkah({ jenis: "setuju" })} className={cn(TOMBOL, "bg-primary text-on-accent")}>
            Ya, reset harian
          </button>
          <button type="button" onClick={() => p.onLangkah({ jenis: "batal" })} className={cn(TOMBOL, "bg-surface-3 text-text-primary")}>
            Batal
          </button>
        </div>
      </div>
    );
  }
  if (p.alur.tahap === "pilih-henti") {
    return (
      <div
        data-testid="pilih-henti"
        ref={refs["panel-pilih-henti"] as RefObject<HTMLDivElement>}
        tabIndex={-1}
        className="flex flex-col gap-2 rounded-[12px] border border-status-error/40 p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <p className="text-[13px] font-semibold text-status-error">Henti paksa — pilih target (langkah 1 dari 2)</p>
        <div className="flex flex-wrap gap-2">
          {TARGET_URUT.map((t) => (
            <button key={t} type="button" disabled={mati} onClick={() => p.onLangkah({ jenis: "pilih-target", target: t })} className={cn(TOMBOL, "bg-surface-3 text-text-primary")}>
              {LABEL_TARGET[t]}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => p.onLangkah({ jenis: "batal" })} className={cn(TOMBOL, "self-start bg-surface-3 text-text-primary")}>
          Batal
        </button>
      </div>
    );
  }
  if (p.alur.tahap === "konfirmasi-henti") {
    return (
      <div
        data-testid="konfirmasi-henti"
        role="alertdialog"
        aria-label="Konfirmasi henti paksa"
        ref={refs["panel-konfirmasi-henti"] as RefObject<HTMLDivElement>}
        tabIndex={-1}
        className="flex flex-col gap-2 rounded-[12px] border border-status-error/60 bg-status-error/10 p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <p className="text-[13px] font-semibold text-status-error">Konfirmasi henti paksa (langkah 2 dari 2)</p>
        <p className="text-[13px] text-text-primary">
          Hentikan {LABEL_TARGET[p.alur.target]}? Sesi yang berjalan dihentikan paksa; pekerjaan yang belum disimpan hilang.
        </p>
        <div className="flex gap-2">
          <button type="button" disabled={mati} onClick={() => p.onLangkah({ jenis: "setuju" })} className={cn(TOMBOL, "bg-status-error text-white")}>
            Ya, hentikan sekarang
          </button>
          <button type="button" onClick={() => p.onLangkah({ jenis: "batal" })} className={cn(TOMBOL, "bg-surface-3 text-text-primary")}>
            Batal
          </button>
        </div>
      </div>
    );
  }
  return (
    <div data-testid="kendali" className="flex flex-wrap gap-2">
      {a.jeda && (
        <button type="button" disabled={mati} onClick={p.onJeda} className={cn(TOMBOL, "bg-status-approval/20 text-text-primary")}>
          Jeda
        </button>
      )}
      {a.lanjut && (
        <button type="button" disabled={mati} onClick={p.onLanjut} className={cn(TOMBOL, "bg-primary text-on-accent")}>
          Lanjut
        </button>
      )}
      <button
        type="button"
        ref={refs["pemicu-reset"] as RefObject<HTMLButtonElement>}
        disabled={mati || !a.reset}
        onClick={() => p.onLangkah({ jenis: "minta-reset" })}
        className={cn(TOMBOL, "bg-surface-3 text-text-primary")}
      >
        Reset harian
      </button>
      <button
        type="button"
        ref={refs["pemicu-henti"] as RefObject<HTMLButtonElement>}
        disabled={mati || !a.henti}
        onClick={() => p.onLangkah({ jenis: "minta-henti" })}
        className={cn(TOMBOL, "bg-status-error/15 text-status-error")}
      >
        Henti paksa…
      </button>
    </div>
  );
}

/**
 * Pindahkan fokus saat alur kendali berubah (`targetFokus`). Kembali ke pemicu yang masih disabled
 * (kendali sedang dikirim) ditunda sampai `sibuk` selesai; bila pemicu tetap disabled, fokus ke wilayah
 * hasil (aria-live) agar tidak jatuh ke body.
 */
function useFokusAlur(tahap: Alur["tahap"], sibuk: boolean): { refs: RefFokus; hasil: RefObject<HTMLElement | null> } {
  const refs: RefFokus = {
    "panel-pilih-henti": useRef<HTMLElement | null>(null),
    "panel-konfirmasi-henti": useRef<HTMLElement | null>(null),
    "panel-konfirmasi-reset": useRef<HTMLElement | null>(null),
    "pemicu-henti": useRef<HTMLElement | null>(null),
    "pemicu-reset": useRef<HTMLElement | null>(null),
  };
  const hasil = useRef<HTMLElement | null>(null);
  const sebelum = useRef(tahap);
  const tertunda = useRef<TargetFokus | null>(null);
  useEffect(() => {
    const peta = () => ({
      ...Object.fromEntries(Object.entries(refs).map(([k, r]) => [k, r.current as HTMLButtonElement | null])),
      hasil: hasil.current,
    });
    const target = targetFokus(sebelum.current, tahap);
    sebelum.current = tahap;
    if (target) {
      tertunda.current = jalankanFokus(target, peta()) === "tunda" ? target : null;
    } else if (!sibuk && tertunda.current) {
      lanjutkanFokus(tertunda.current, peta());
      tertunda.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs stabil; bereaksi pada tahap dan sibuk
  }, [tahap, sibuk]);
  return { refs, hasil };
}

export function SeneschalPanel(p: PropsPanel) {
  const { refs, hasil } = useFokusAlur(p.alur.tahap, p.sibuk);
  const r = p.status ? ringkasStatus(p.status) : null;
  const belumAktif = p.galatStatus && (p.galatStatus.galat === "TIDAK_AKTIF" || p.galatStatus.galat === "AKSES_SOCKET");
  return (
    <div className="flex flex-col gap-6">
      {p.pemberitahuan && (
        <p role="status" data-testid="pemberitahuan" ref={hasil as RefObject<HTMLParagraphElement>} tabIndex={-1} className={cn("rounded-[12px] px-3.5 py-3 text-[13px]", p.pemberitahuan.nada === "ok" ? "bg-status-connected/10" : "bg-status-error/10")}>
          {p.pemberitahuan.teks}
        </p>
      )}
      {p.galatStatus && (belumAktif ? <BelumAktif g={p.galatStatus} /> : <GalatKotak judul="Status Seneschal gagal dimuat" g={p.galatStatus} />)}

      {p.status && (
        <LedgerSection id="seneschal-aktivitas" title="Aktivitas">
          <Aktivitas status={p.status} tugas={p.tugas} versi={p.versiTugas} />
        </LedgerSection>
      )}

      {p.kuota && (
        <LedgerSection id="seneschal-kuota" title="Kuota mingguan">
          <KuotaPanel {...p.kuota} />
        </LedgerSection>
      )}

      {p.arahan && (
        <LedgerSection id="seneschal-arahan" title="Arahan baru">
          <ArahanPanel {...p.arahan} />
        </LedgerSection>
      )}

      <LedgerSection id="seneschal-status" title="Status daemon">
        {r ? (
          <div data-testid="status" className="flex flex-col gap-2 rounded-[12px] bg-surface-2/60 p-3.5 text-[13px]">
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone={NADA[r.jeda.nada]}>{r.jeda.teks}</Pill>
              <Pill tone={NADA[r.harian.nada]}>{r.harian.teks}</Pill>
              {r.anomali && <Pill tone="danger">Anomali slot: penjadwal menunda semua</Pill>}
            </div>
            <ul className="grid grid-cols-2 gap-1.5">
              {r.slot.map((s) => (
                <li key={s.slot} data-testid={`slot-${s.slot}`} className="flex min-w-0 flex-col rounded-[8px] bg-surface-1 px-2.5 py-1.5">
                  <span className="text-[11px] text-text-tertiary">
                    {s.slot} · {s.jenis}
                  </span>
                  <span className={cn("truncate font-mono text-[12px]", s.terisi ? "text-text-primary" : "text-text-tertiary")}>{s.sesi}</span>
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-text-tertiary">Data daemon pukul {r.waktu}</p>
          </div>
        ) : (
          !p.galatStatus && <EmptyNote>{p.memuat ? "Memuat status…" : "Status belum tersedia."}</EmptyNote>
        )}
      </LedgerSection>

      <LedgerSection id="seneschal-kendali" title="Kendali">
        <Kendali {...p} refs={refs} />
      </LedgerSection>

      <LedgerSection id="seneschal-tugas" title="Tugas" count={p.tugas ? p.tugas.length : null}>
        {p.galatTugas && !belumAktif && <GalatKotak judul="Daftar tugas gagal dimuat" g={p.galatTugas} />}
        {p.tugas && p.tugas.length === 0 && <EmptyNote>Tidak ada tugas yang sedang ditangani.</EmptyNote>}
        {p.tugas && p.tugas.length > 0 && (
          <ul data-testid="tugas" className="flex flex-col gap-1">
            {p.tugas.map((t) => (
              <BarisTugasItem key={t.task} t={t} />
            ))}
          </ul>
        )}
      </LedgerSection>
      <p className="text-[12px] text-text-tertiary">Approval tetap di halaman Ledger.</p>
    </div>
  );
}
