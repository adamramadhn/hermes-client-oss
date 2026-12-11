"use client";

import Link from "next/link";

import { cn } from "cn";
import { EmptyNote, Pill, type Tone } from "@/components/ledger/ledger-bits";
import type { GalatApi } from "@/lib/seneschal/browser";
import { barisArahan, type HitungArahan } from "@/lib/seneschal/arahan";
import { MAKS_BYTE_ARAHAN, type ArahanPwa } from "@/lib/seneschal/kontrak";
import type { Nada } from "@/lib/seneschal/tampilan";

/**
 * Kotak "Arahan baru" + daftar arahan terbaru (tanpa efek samping, diuji SSR). Teks arahan hanya
 * dikirim ke daemon; daftar dari daemon tak pernah memuat teks (kontrak v3). Approval tetap di /ledger.
 */

const NADA: Record<Nada, Tone> = { ok: "ok", perhatian: "attention", bahaya: "danger", netral: "neutral" };
const TOMBOL = "h-11 rounded-[10px] px-3.5 text-[13px] font-semibold disabled:opacity-50";

export interface PropsArahan {
  /** null = belum diketahui (memuat / daemon tak terjangkau); false = daemon belum mendukung v3. */
  dukung: boolean | null;
  teks: string;
  hitung: HitungArahan;
  mengirim: boolean;
  hasil: { teks: string; nada: Nada } | null;
  daftar: ArahanPwa[] | null;
  galatDaftar: GalatApi | null;
  onUbah: (teks: string) => void;
  onKirim: () => void;
}

const ALASAN: Record<NonNullable<HitungArahan["alasan"]>, string> = {
  kosong: "",
  kebesaran: "Terlalu panjang — persingkat arahan.",
  karakter: "Ada karakter kontrol yang tidak diizinkan.",
};

function BarisItem({ a }: { a: ArahanPwa }) {
  const b = barisArahan(a);
  return (
    <li data-testid={`arahan-${b.id}`} className="flex flex-col gap-1 rounded-[10px] bg-surface-2/60 px-3 py-2 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-[12px] text-text-primary">{b.id}</span>
        <Pill tone={NADA[b.nada]}>{b.status}</Pill>
        <span className="ml-auto text-[11px] text-text-tertiary">{b.dibuat}</span>
      </div>
      {b.kode && (
        <p data-testid="kode-arahan" className={cn("text-[12px]", a.status === "gagal" ? "text-status-error" : "text-text-secondary")}>
          {b.kode.teks} <code className="font-mono text-[11px] break-all text-text-tertiary">{b.kode.kode}</code>
        </p>
      )}
      {b.task && (
        <Link
          href="/ledger"
          data-testid="arahan-ke-ledger"
          className="-my-1 inline-flex min-h-11 items-center self-start font-medium text-primary underline underline-offset-2"
        >
          {b.task}: setujui kartu spec & kontrak di /ledger
        </Link>
      )}
    </li>
  );
}

export function ArahanPanel(p: PropsArahan) {
  if (p.dukung === false) {
    return (
      <p data-testid="arahan-tak-didukung" className="text-[13px] text-text-tertiary">
        Daemon belum mendukung arahan (perlu daemon kontrak v3).
      </p>
    );
  }
  if (p.dukung === null) {
    // Review #30 S3: muat pertama gagal (daemon mati, 429) → tampilkan galatnya, jangan kosong.
    return p.galatDaftar ? (
      <p role="alert" data-testid="arahan-galat" className="text-[12px] text-status-error">
        Dukungan arahan belum diketahui — daftar arahan gagal dimuat: {p.galatDaftar.pesan}
      </p>
    ) : (
      <EmptyNote>Memeriksa dukungan arahan…</EmptyNote>
    );
  }
  const h = p.hitung;
  const bolehKirim = h.sah && !p.mengirim;
  return (
    <div className="flex flex-col gap-3">
      <form
        data-testid="arahan-baru"
        className="flex flex-col gap-2 rounded-[12px] bg-surface-2/60 p-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (bolehKirim) p.onKirim();
        }}
      >
        <label htmlFor="arahan-teks" className="text-[13px] font-semibold text-text-primary">
          Arahan baru untuk perencana
        </label>
        <textarea
          id="arahan-teks"
          data-testid="arahan-teks"
          value={p.teks}
          onChange={(e) => p.onUbah(e.target.value)}
          rows={5}
          maxLength={20_000}
          disabled={p.mengirim}
          placeholder="Mis. tambahkan batas ukuran body di /api/x beserta tesnya"
          aria-describedby="arahan-hitung"
          className="min-h-28 w-full resize-y rounded-[10px] border border-border bg-surface-1 px-3 py-2 text-[15px] text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        />
        <div className="flex flex-wrap items-center gap-2">
          <p
            id="arahan-hitung"
            data-testid="arahan-hitung"
            aria-live="polite"
            className={cn("text-[12px]", h.sisa < 0 || h.alasan === "karakter" ? "text-status-error" : "text-text-tertiary")}
          >
            {h.ukuran}/{MAKS_BYTE_ARAHAN} byte · sisa {h.sisa}
            {h.alasan && ALASAN[h.alasan] ? ` · ${ALASAN[h.alasan]}` : ""}
          </p>
          <button type="submit" data-testid="arahan-kirim" disabled={!bolehKirim} className={cn(TOMBOL, "ml-auto bg-primary text-on-accent")}>
            {p.mengirim ? "Mengirim…" : "Kirim"}
          </button>
        </div>
        <p className="text-[12px] text-text-tertiary">
          Perencana menyusun task + kartu spec/kontrak; tidak ada yang dikerjakan sebelum kartunya Anda setujui di /ledger.
        </p>
      </form>
      {p.hasil && (
        <p
          role="status"
          data-testid="arahan-hasil"
          className={cn("rounded-[12px] px-3.5 py-3 text-[13px]", p.hasil.nada === "ok" ? "bg-status-connected/10" : p.hasil.nada === "perhatian" ? "bg-status-approval/10" : "bg-status-error/10")}
        >
          {p.hasil.teks}
        </p>
      )}
      {p.galatDaftar && (
        <p role="alert" data-testid="arahan-galat" className="text-[12px] text-status-error">
          Daftar arahan gagal dimuat: {p.galatDaftar.pesan}
        </p>
      )}
      {p.daftar && p.daftar.length === 0 && <EmptyNote>Belum ada arahan.</EmptyNote>}
      {p.daftar && p.daftar.length > 0 && (
        <ul data-testid="arahan-daftar" className="flex flex-col gap-1">
          {p.daftar.map((a) => (
            <BarisItem key={a.id} a={a} />
          ))}
        </ul>
      )}
    </div>
  );
}
