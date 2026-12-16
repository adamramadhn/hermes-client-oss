"use client";

import { useEffect, useRef, useState } from "react";

import { cn } from "cn";
import { EmptyNote, Pill, type Tone } from "@/components/ledger/ledger-bits";
import type { GalatApi } from "@/lib/seneschal/browser";
import {
  batasAmbang,
  CATATAN_TAK_TERBACA,
  cekAmbang,
  FOKUS_AWAL,
  langkahFokus,
  langkahForm,
  penahan,
  persenTeks,
  tujuanFokus,
  umurBacaan,
  waktuWib,
  type AksiForm,
  type KeadaanKuota,
  type TujuanFokus,
} from "@/lib/seneschal/kuota";
import type { Nada } from "@/lib/seneschal/tampilan";

/**
 * Panel "Kuota mingguan" (v4; tanpa efek samping selain state form lokal, diuji SSR). Data sudah divalidasi
 * kontrak (hanya angka/enum/waktu, tanpa teks bebas dari daemon).
 */

const NADA: Record<Nada, Tone> = { ok: "ok", perhatian: "attention", bahaya: "danger", netral: "neutral" };
/** Pill bawaan nowrap + shrink-0; di sini boleh membungkus supaya teks panjang tak melebihi lebar layar 320 px. */
const PILL = "min-w-0 max-w-full shrink items-start rounded-[12px] px-2.5 py-1 text-[13px] leading-snug break-words whitespace-normal";
const TOMBOL = "h-11 rounded-[10px] px-3.5 text-[13px] font-semibold disabled:opacity-50";

export interface PropsKuota {
  /** null = belum diketahui (memuat / daemon tak terjangkau); false = daemon belum mendukung v4. */
  dukung: boolean | null;
  keadaan: KeadaanKuota | null;
  galat: GalatApi | null;
  mengirim: boolean;
  hasil: { teks: string; nada: Nada } | null;
  /** Jam sekarang (ms epoch) untuk umur bacaan; diperbarui berkala oleh pemanggil. */
  sekarang: number;
  onAtur: (ambang: number) => void;
  /** Hanya untuk tes: keadaan awal form. */
  awalForm?: { nilai: string; konfirmasi: boolean };
}

function Baris({ label, children, id }: { label: string; children: React.ReactNode; id: string }) {
  return (
    <div className="flex min-w-0 flex-col rounded-[8px] bg-surface-1 px-2.5 py-1.5">
      <dt className="text-[11px] text-text-tertiary">{label}</dt>
      <dd data-testid={id} className="text-[13px] break-words text-text-primary">
        {children}
      </dd>
    </div>
  );
}

function FormAmbang({ plafon, ambang, mengirim, onAtur, awal }: { plafon: number; ambang: number; mengirim: boolean; onAtur: (n: number) => void; awal?: PropsKuota["awalForm"] }) {
  const [form, setForm] = useState({ nilai: awal?.nilai ?? "", konfirmasi: awal?.konfirmasi ?? false });
  const { nilai } = form;
  const cek = cekAmbang(nilai, plafon);
  const salah = nilai.trim() !== "" && !cek.sah ? cek.alasan : null;
  // Konfirmasi hanya tampil bila nilainya masih sah (plafon bisa turun saat polling): form tak pernah terkunci.
  const konfirmasi = form.konfirmasi && cek.sah;
  const tujuan = useRef<TujuanFokus>("input");
  const jalankan = (a: AksiForm) => {
    const { form: berikut, kirim } = langkahForm(form, a, { plafon, mengirim });
    tujuan.current = tujuanFokus(kirim);
    setForm(berikut);
    if (kirim !== null) onAtur(kirim);
  };
  useEffect(() => {
    if (form.konfirmasi && !cek.sah) tujuan.current = "input";
    if (form.konfirmasi && !cek.sah) setForm((f) => langkahForm(f, { tipe: "selaras" }, { plafon, mengirim: false }).form);
  }, [form.konfirmasi, cek.sah, plafon]);
  // Fokus (urutan di `langkahFokus`, diuji): ke grup konfirmasi saat muncul; setelah ditutup kembali ke input
  // (Batal / otomatis) atau ke tombol "Ubah…" (sesudah "Ya, ubah": input angka akan memunculkan keyboard layar).
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const grupRef = useRef<HTMLDivElement>(null);
  const tombolRef = useRef<HTMLButtonElement>(null);
  const fokus = useRef(FOKUS_AWAL);
  useEffect(() => {
    const langkah = langkahFokus(fokus.current, { konfirmasi, mengirim });
    fokus.current = langkah.keadaan;
    if (langkah.fokus === "grup") grupRef.current?.focus();
    if (langkah.fokus === "pulih") {
      const a = document.activeElement;
      if (!a || a === document.body || formRef.current?.contains(a)) {
        // Tombol nonaktif tak bisa difokus: jatuh ke form (tabIndex -1), tetap tanpa keyboard layar.
        const tombol = tombolRef.current && !tombolRef.current.disabled ? tombolRef.current : formRef.current;
        (tujuan.current === "tombol" ? tombol : inputRef.current)?.focus();
      }
    }
  }, [konfirmasi, mengirim]);
  return (
    <form
      ref={formRef}
      tabIndex={-1}
      aria-labelledby="kuota-ambang-label"
      data-testid="kuota-form"
      className="flex flex-col gap-2 rounded-[12px] bg-surface-2/60 p-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onSubmit={(e) => {
        e.preventDefault();
        jalankan({ tipe: "ajukan" });
      }}
    >
      <label id="kuota-ambang-label" htmlFor="kuota-ambang" className="text-[13px] font-semibold text-text-primary">
        Ubah ambang kuota (%)
      </label>
      <div className="flex flex-wrap items-start gap-2">
        <input
          ref={inputRef}
          id="kuota-ambang"
          data-testid="kuota-ambang"
          type="number"
          inputMode="numeric"
          min={1}
          max={plafon}
          step={1}
          value={nilai}
          disabled={mengirim || konfirmasi}
          placeholder={String(ambang)}
          aria-describedby="kuota-ambang-bantuan"
          aria-invalid={salah ? true : undefined}
          onChange={(e) => jalankan({ tipe: "ketik", nilai: e.target.value })}
          className="h-11 w-28 rounded-[10px] border border-border bg-surface-1 px-3 text-[15px] text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        />
        {!konfirmasi && (
          <button ref={tombolRef} type="submit" data-testid="kuota-ubah" disabled={!cek.sah || mengirim} className={cn(TOMBOL, "bg-primary text-on-accent")}>
            Ubah…
          </button>
        )}
      </div>
      <p id="kuota-ambang-bantuan" data-testid="kuota-bantuan" className={cn("text-[12px]", salah ? "text-status-error" : "text-text-tertiary")}>
        {salah ?? `Bilangan bulat 1 sampai ${plafon} (tidak boleh di atas plafon).`}
      </p>
      {konfirmasi && cek.sah && (
        <div
          ref={grupRef}
          tabIndex={-1}
          role="group"
          aria-label="Konfirmasi ubah ambang"
          data-testid="kuota-konfirmasi"
          className="flex flex-col gap-2 rounded-[10px] bg-status-approval/10 p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <p className="text-[13px] break-words text-text-primary">
            Ubah ambang dari {ambang}% menjadi {cek.nilai}%? Sesi baru ditahan saat pemakaian kuota 7 hari mencapai ambang.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="kuota-ya"
              disabled={mengirim}
              onClick={() => jalankan({ tipe: "ya" })}
              className={cn(TOMBOL, "bg-primary text-on-accent")}
            >
              {mengirim ? "Mengirim…" : "Ya, ubah"}
            </button>
            <button type="button" data-testid="kuota-batal" disabled={mengirim} onClick={() => jalankan({ tipe: "batal" })} className={cn(TOMBOL, "bg-surface-1 text-text-primary")}>
              Batal
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

export function KuotaPanel(p: PropsKuota) {
  if (p.dukung === false) {
    return (
      <p data-testid="kuota-tak-didukung" className="text-[13px] text-text-tertiary">
        Kuota mingguan belum didukung daemon (perlu daemon kontrak v4).
      </p>
    );
  }
  if (p.dukung === null || !p.keadaan) {
    return p.galat ? (
      <p role="alert" data-testid="kuota-galat" className="text-[12px] break-words text-status-error">
        Kuota gagal dimuat: {p.galat.pesan}
      </p>
    ) : (
      <EmptyNote>Memuat kuota…</EmptyNote>
    );
  }
  const k = p.keadaan.kuota;
  const umur = umurBacaan(k, p.keadaan.diterimaPada, p.sekarang);
  const tahan = penahan(k);
  return (
    <div className="flex flex-col gap-3">
      <div data-testid="kuota" className="flex flex-col gap-2 rounded-[12px] bg-surface-2/60 p-3.5 text-[13px]">
        <div data-testid="kuota-penahan" className="flex flex-wrap items-center gap-2">
          {tahan.length === 0 ? (
            <Pill tone="ok" className={PILL}>
              Tidak ditahan oleh kuota
            </Pill>
          ) : (
            tahan.map((t) => (
              <Pill key={t.kunci} tone={NADA[t.nada]} className={PILL}>
                <span data-testid={`kuota-penahan-${t.kunci}`}>{t.teks}</span>
              </Pill>
            ))
          )}
        </div>
        <dl className="grid grid-cols-2 gap-1.5 [&>div]:min-w-0">
          <Baris id="kuota-utilisasi" label="Pemakaian 7 hari">
            {k.utilisasiPersen === null ? "belum ada bacaan" : persenTeks(k.utilisasiPersen)}
          </Baris>
          <Baris id="kuota-reset" label="Reset jendela">
            {k.resetsAt === null ? "belum ada bacaan" : waktuWib(k.resetsAt)}
          </Baris>
          <Baris id="kuota-umur" label="Umur bacaan">
            {umur ?? "belum ada bacaan"}
          </Baris>
          <Baris id="kuota-ambang-aktif" label="Ambang aktif">
            {k.ambang}%{k.ambangTersimpan !== k.ambang ? ` (tersimpan ${k.ambangTersimpan}%)` : ""}
          </Baris>
          <Baris id="kuota-plafon" label="Plafon">
            {k.plafon}%
          </Baris>
          <Baris id="kuota-probe" label="Probe hari ini">
            sisa {k.probeSisaHariIni} dari {k.probeMaksHarian}
          </Baris>
        </dl>
        {k.status === "tak_terbaca" && (
          <p data-testid="kuota-catatan-tak-terbaca" className="text-[12px] break-words text-text-secondary">
            {CATATAN_TAK_TERBACA}
            {umur ? ` Bacaan terakhir: ${umur}.` : ""}
          </p>
        )}
      </div>
      <FormAmbang plafon={batasAmbang(k)} ambang={k.ambang} mengirim={p.mengirim} onAtur={p.onAtur} awal={p.awalForm} />
      <div aria-live="polite" data-testid="kuota-hasil-wadah">
        {p.hasil && (
          <p
            role="status"
            data-testid="kuota-hasil"
            className={cn("rounded-[12px] px-3.5 py-3 text-[13px] break-words", p.hasil.nada === "ok" ? "bg-status-connected/10" : p.hasil.nada === "perhatian" ? "bg-status-approval/10" : "bg-status-error/10")}
          >
            {p.hasil.teks}
          </p>
        )}
      </div>
      {p.galat && (
        <p role="alert" data-testid="kuota-galat" className="text-[12px] text-status-error">
          Kuota gagal dimuat: {p.galat.pesan}
        </p>
      )}
    </div>
  );
}
