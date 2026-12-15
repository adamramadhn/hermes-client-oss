"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, RefreshCw } from "lucide-react";

import { cn } from "cn";
import { SeneschalPanel } from "@/components/seneschal/seneschal-panel";
import { useOnResume, useVisibleInterval } from "@/hooks/use-resume";
import { ambilArahan, ambilKuota, ambilStatus, ambilTugas, kirimAmbang, kirimArahan, kirimKendali, type DaftarTugas, type GalatApi } from "@/lib/seneschal/browser";
import type { ArahanPwa, OpKendali, StatusPwa, TargetHenti } from "@/lib/seneschal/kontrak";
import { AlirSeneschal } from "@/lib/seneschal/alir";
import { AlirArahan, hitungArahan, type Penyimpanan } from "@/lib/seneschal/arahan";
import { AlirKuota, aturDariView, type KeadaanKuota } from "@/lib/seneschal/kuota";
import { langkahAlur, type Alur, type Langkah, type Nada } from "@/lib/seneschal/tampilan";

/** /seneschal — pantau & kendalikan daemon Seneschal (M6 minimal). Status tiap 15 dtk saat terlihat. */
export function SeneschalView() {
  const [status, setStatus] = useState<StatusPwa | null>(null);
  const [galatStatus, setGalatStatus] = useState<GalatApi | null>(null);
  const [tugas, setTugas] = useState<DaftarTugas | null>(null);
  const [galatTugas, setGalatTugas] = useState<GalatApi | null>(null);
  const [memuat, setMemuat] = useState(false);
  const [sibuk, setSibuk] = useState(false);
  const [alur, setAlur] = useState<Alur>({ tahap: "diam" });
  const [pemberitahuan, setPemberitahuan] = useState<{ teks: string; nada: Nada } | null>(null);
  // Aliran data + aturan urutan (lib/seneschal/alir.ts): polling yang dimulai selama kendali dan
  // polling lama yang tiba sesudah jawaban kendali tidak pernah menimpa status hasil kendali.
  const alirRef = useRef<AlirSeneschal | null>(null);
  if (alirRef.current === null) {
    alirRef.current = new AlirSeneschal(
      { ambilStatus, ambilTugas, kirimKendali },
      {
        status: setStatus,
        galatStatus: setGalatStatus,
        tugas: setTugas,
        galatTugas: setGalatTugas,
        memuat: setMemuat,
        sibuk: setSibuk,
        pemberitahuan: setPemberitahuan,
      }
    );
  }
  const alirSeneschal = alirRef.current;

  // Arahan baru (v3): draf di localStorage (akses dibungkus try/catch di arahan.ts).
  const [dukungArahan, setDukungArahan] = useState<boolean | null>(null);
  const [daftarArahan, setDaftarArahan] = useState<ArahanPwa[] | null>(null);
  const [galatArahan, setGalatArahan] = useState<GalatApi | null>(null);
  const [mengirimArahan, setMengirimArahan] = useState(false);
  const [hasilArahan, setHasilArahan] = useState<{ teks: string; nada: Nada } | null>(null);
  const [teksArahan, setTeksArahan] = useState("");
  const arahanRef = useRef<AlirArahan | null>(null);
  if (arahanRef.current === null) {
    let simpan: Penyimpanan | null = null;
    try {
      simpan = typeof window === "undefined" ? null : window.localStorage;
    } catch {
      simpan = null;
    }
    arahanRef.current = new AlirArahan(
      { ambilArahan, kirimArahan },
      {
        dukung: setDukungArahan,
        daftar: setDaftarArahan,
        galatDaftar: setGalatArahan,
        draf: (d) => setTeksArahan(d.teks),
        mengirim: setMengirimArahan,
        hasil: setHasilArahan,
      },
      simpan
    );
  }
  const alirArahan = arahanRef.current;
  // Draf tersimpan dipulihkan sesudah mount (hindari beda markup SSR ↔ klien).
  useEffect(() => setTeksArahan(alirArahan.draf.teks), [alirArahan]);
  const hitung = useMemo(() => hitungArahan(teksArahan), [teksArahan]);

  // Kuota mingguan (v4): daemon lama → "belum didukung", polling v4 berhenti (tanpa loop ulang).
  const [dukungKuota, setDukungKuota] = useState<boolean | null>(null);
  const [keadaanKuota, setKeadaanKuota] = useState<KeadaanKuota | null>(null);
  const [galatKuota, setGalatKuota] = useState<GalatApi | null>(null);
  const [mengirimKuota, setMengirimKuota] = useState(false);
  const [hasilKuota, setHasilKuota] = useState<{ teks: string; nada: Nada } | null>(null);
  const [sekarang, setSekarang] = useState(() => Date.now());
  const kuotaRef = useRef<AlirKuota | null>(null);
  if (kuotaRef.current === null) {
    kuotaRef.current = new AlirKuota(
      { ambilKuota, kirimAmbang },
      {
        dukung: setDukungKuota,
        // Jam layar tak boleh tertinggal dari saat jawaban diterima (umur bacaan tak "?" sampai interval berikutnya).
        kuota: (k) => {
          setSekarang(Math.max(Date.now(), k.diterimaPada));
          setKeadaanKuota(k);
        },
        galat: setGalatKuota,
        mengirim: setMengirimKuota,
        hasil: setHasilKuota,
      }
    );
  }
  const alirKuota = kuotaRef.current;
  // Umur bacaan bertambah di layar tanpa menunggu muat ulang.
  useVisibleInterval(() => setSekarang(Date.now()), 15_000);

  const muat = useCallback(
    () => Promise.all([alirSeneschal.muat(), alirArahan.muat(), alirKuota.muat()]).then(() => setSekarang(Date.now())),
    [alirSeneschal, alirArahan, alirKuota]
  );

  useEffect(() => {
    void muat();
  }, [muat]);
  useOnResume(() => void muat());
  useVisibleInterval(() => void muat(), 15_000);

  const kirim = useCallback((aksi: OpKendali, slot?: TargetHenti) => alirSeneschal.kirim(aksi, slot), [alirSeneschal]);

  const onLangkah = useCallback(
    (l: Langkah) => {
      const { alur: berikut, kirim: k } = langkahAlur(alur, l);
      setAlur(berikut);
      if (k) void kirim(k.aksi, k.slot);
    },
    [alur, kirim]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header data-pixel="bar" className="pt-safe flex min-h-14 shrink-0 items-center gap-2 border-b border-border px-4 lg:h-14 lg:px-6 lg:pt-0">
        <Link href="/" aria-label="Kembali ke beranda" className="touch-hit -ml-1.5 shrink-0 rounded-md p-1 lg:hidden">
          <ChevronLeft className="size-[22px] text-text-secondary" aria-hidden />
        </Link>
        <h1 data-pixel="title" className="min-w-0 flex-1 truncate text-base leading-tight font-semibold text-text-primary">
          Seneschal
        </h1>
        <button
          type="button"
          onClick={() => void muat()}
          disabled={memuat}
          aria-label="Muat ulang"
          className="touch-hit -mr-1.5 flex size-10 items-center justify-center rounded-[10px] text-text-secondary hover:bg-surface-2 disabled:opacity-60"
        >
          <RefreshCw className={cn("size-[18px]", memuat && "animate-spin")} aria-hidden />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-[44rem] px-4 pt-4 pb-safe lg:px-6 lg:pt-6">
          <SeneschalPanel
            status={status}
            galatStatus={galatStatus}
            tugas={tugas?.tugas ?? null}
            versiTugas={tugas?.versi ?? null}
            galatTugas={galatTugas}
            memuat={memuat}
            sibuk={sibuk}
            alur={alur}
            pemberitahuan={pemberitahuan}
            onJeda={() => void kirim("jeda")}
            onLanjut={() => void kirim("lanjut")}
            onLangkah={onLangkah}
            kuota={{
              dukung: dukungKuota,
              keadaan: keadaanKuota,
              galat: galatKuota,
              mengirim: mengirimKuota,
              hasil: hasilKuota,
              sekarang,
              onAtur: (a) => void aturDariView(alirKuota, keadaanKuota, a),
            }}
            arahan={{
              dukung: dukungArahan,
              teks: teksArahan,
              hitung,
              mengirim: mengirimArahan,
              hasil: hasilArahan,
              daftar: daftarArahan,
              galatDaftar: galatArahan,
              onUbah: (t) => alirArahan.ubah(t),
              onKirim: () => void alirArahan.kirim(),
            }}
          />
        </div>
      </div>
    </div>
  );
}
