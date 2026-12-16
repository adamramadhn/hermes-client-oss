import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { KuotaPanel, type PropsKuota } from "@/components/seneschal/kuota-panel";
import { SeneschalPanel, type PropsPanel } from "@/components/seneschal/seneschal-panel";
import type { KuotaPwa } from "@/lib/seneschal/kontrak";

const K: KuotaPwa = {
  terbaca: true,
  utilisasiPersen: 71.3,
  resetsAt: "2026-12-14T09:00:00.000Z",
  umurBacaanMs: 120_000,
  ambang: 60,
  ambangTersimpan: 60,
  plafon: 80,
  status: "normal",
  jedaManual: false,
  probeSisaHariIni: 20,
  probeMaksHarian: 24,
};
const T0 = 1_000_000;
const props = (k: Partial<KuotaPwa> = {}, o: Partial<PropsKuota> = {}): PropsKuota => ({
  dukung: true,
  keadaan: { kuota: { ...K, ...k }, diterimaPada: T0 },
  galat: null,
  mengirim: false,
  hasil: null,
  sekarang: T0,
  onAtur: () => {},
  ...o,
});
const html = (p: PropsKuota) => renderToStaticMarkup(createElement(KuotaPanel, p));
const teksDari = (h: string, id: string) => new RegExp(`data-testid="${id}"[^>]*>([\\s\\S]*?)</(?:dd|span|p)>`).exec(h)?.[1].replace(/<[^>]+>/g, "") ?? null;

describe("KuotaPanel: isi", () => {
  it("menampilkan pemakaian %, reset WIB, umur bacaan, ambang, plafon, probe", () => {
    const h = html(props());
    expect(teksDari(h, "kuota-utilisasi")).toBe("71,3%");
    expect(teksDari(h, "kuota-reset")).toBe("14 Des 2026 16:00 WIB");
    expect(teksDari(h, "kuota-umur")).toBe("2 mnt lalu");
    expect(teksDari(h, "kuota-ambang-aktif")).toBe("60%");
    expect(teksDari(h, "kuota-plafon")).toBe("80%");
    expect(teksDari(h, "kuota-probe")).toBe("sisa 20 dari 24");
    expect(h).toContain("Tidak ditahan oleh kuota");
  });

  it("umur bacaan bertambah mengikuti `sekarang` (dihitung dari waktu bacaan)", () => {
    expect(teksDari(html(props({}, { sekarang: T0 + 180_000 })), "kuota-umur")).toBe("5 mnt lalu");
  });

  it("ambang efektif ≠ tersimpan (plafon menurunkan) ditampilkan keduanya", () => {
    expect(teksDari(html(props({ ambang: 80, ambangTersimpan: 90, plafon: 80 })), "kuota-ambang-aktif")).toBe("80% (tersimpan 90%)");
  });
});

describe("KuotaPanel: status penahan", () => {
  it("manual", () => {
    const h = html(props({ jedaManual: true }));
    expect(h).toContain('data-testid="kuota-penahan-manual"');
    expect(h).toContain("Dijeda manual oleh pemilik");
    expect(h).not.toContain("kuota-penahan-ambang");
    expect(h).not.toContain("Tidak ditahan oleh kuota");
  });
  it("ambang", () => {
    const h = html(props({ status: "ambang", utilisasiPersen: 61 }));
    expect(h).toContain('data-testid="kuota-penahan-ambang"');
    expect(h).toContain("Ditahan: ambang 60% tercapai");
    expect(h).not.toContain("kuota-penahan-manual");
    expect(h).not.toContain("kuota-catatan-tak-terbaca");
  });
  it("tak terbaca dengan bacaan basi: menampilkan umur bacaan + penjelasan idle > 5 menit", () => {
    const h = html(props({ terbaca: false, status: "tak_terbaca", umurBacaanMs: 600_000 }));
    expect(h).toContain('data-testid="kuota-penahan-tak_terbaca"');
    expect(h).toContain("Ditahan: kuota tak terbaca");
    expect(teksDari(h, "kuota-umur")).toBe("10 mnt lalu");
    expect(h).toContain("lebih dari 5 menit");
    expect(h).toContain("Bacaan terakhir: 10 mnt lalu.");
  });
  it("tak terbaca tanpa bacaan sama sekali", () => {
    const h = html(props({ terbaca: false, status: "tak_terbaca", utilisasiPersen: null, resetsAt: null, umurBacaanMs: null }));
    expect(h).toContain("kuota-penahan-tak_terbaca");
    expect(teksDari(h, "kuota-utilisasi")).toBe("belum ada bacaan");
    expect(teksDari(h, "kuota-reset")).toBe("belum ada bacaan");
    expect(teksDari(h, "kuota-umur")).toBe("belum ada bacaan");
  });
  it("manual + ambang bersamaan ditampilkan keduanya", () => {
    const h = html(props({ jedaManual: true, status: "ambang" }));
    expect(h).toContain("kuota-penahan-manual");
    expect(h).toContain("kuota-penahan-ambang");
  });
});

describe("KuotaPanel: form ambang (aksesibel)", () => {
  it("label terhubung, input bilangan bulat bounded ke plafon, bantuan terhubung", () => {
    const h = html(props());
    expect(h).toContain(' for="kuota-ambang"');
    expect(h).toMatch(/id="kuota-ambang"[^>]*type="number"|type="number"[^>]*id="kuota-ambang"/);
    expect(h).toContain('min="1"');
    expect(h).toContain('max="80"');
    expect(h).toContain('step="1"');
    expect(h).toContain('aria-describedby="kuota-ambang-bantuan"');
    expect(h).toContain("Bilangan bulat 1 sampai 80");
    expect(h).not.toContain("kuota-konfirmasi");
    expect(h).toMatch(/data-testid="kuota-ubah"[^>]*disabled=""/);
  });
  it("isian di atas plafon: pesan galat, aria-invalid, tombol nonaktif", () => {
    const h = html(props({}, { awalForm: { nilai: "81", konfirmasi: false } }));
    expect(h).toContain("Ambang maksimal 80%");
    expect(h).toContain('aria-invalid="true"');
    expect(h).toMatch(/data-testid="kuota-ubah"[^>]*disabled=""/);
  });
  it("isian pecahan ditolak", () => {
    expect(html(props({}, { awalForm: { nilai: "60.5", konfirmasi: false } }))).toContain("bilangan bulat");
  });
  it("isian sah: tombol aktif; langkah konfirmasi menyebut nilai lama → baru + Ya/Batal", () => {
    const h1 = html(props({}, { awalForm: { nilai: "70", konfirmasi: false } }));
    expect(h1).not.toMatch(/data-testid="kuota-ubah"[^>]*disabled=""/);
    const h2 = html(props({}, { awalForm: { nilai: "70", konfirmasi: true } }));
    expect(h2).toContain('data-testid="kuota-konfirmasi"');
    expect(h2).toContain("Ubah ambang dari 60% menjadi 70%?");
    expect(h2).toContain("kuota-ya");
    expect(h2).toContain("kuota-batal");
  });
  it("hasil dalam wilayah aria-live; galat daemon (AMBANG_DI_ATAS_PLAFON) tampil di role=status", () => {
    const h = html(props({}, { hasil: { teks: "Ambang di atas plafon yang diizinkan daemon; ambang TIDAK diubah.", nada: "perhatian" } }));
    expect(h).toMatch(/aria-live="polite"[^>]*>[\s\S]*role="status"/);
    expect(h).toContain("Ambang di atas plafon");
  });
  it("galat muat → role=alert", () => {
    const h = html(props({}, { galat: { galat: "TIDAK_AKTIF", pesan: "Seneschal belum aktif." } }));
    expect(h).toContain('role="alert"');
    expect(h).toContain("Seneschal belum aktif.");
  });
});

describe("KuotaPanel: form tak terkunci & tata letak 320 px", () => {
  it("konfirmasi terbuka tetapi plafon turun hingga nilai tak sah: tanpa grup konfirmasi, input aktif, Ubah… tampil", () => {
    const h = html(props({ plafon: 60 }, { awalForm: { nilai: "70", konfirmasi: true } }));
    expect(h).not.toContain("kuota-konfirmasi");
    expect(h).toContain('data-testid="kuota-ubah"');
    expect(h).not.toMatch(/data-testid="kuota-ambang"[^>]*disabled=""|disabled=""[^>]*data-testid="kuota-ambang"/);
  });
  it("konfirmasi sah: grup dapat difokus (tabindex -1), input nonaktif, Ubah… tersembunyi", () => {
    const h = html(props({}, { awalForm: { nilai: "70", konfirmasi: true } }));
    expect(h).toMatch(/<div[^>]*tabindex="-1"[^>]*data-testid="kuota-konfirmasi"/);
    expect(h).not.toContain('data-testid="kuota-ubah"');
  });
  it("pill penahan boleh membungkus (tanpa whitespace-nowrap / shrink-0) dan tiap kolom dl min-w-0", () => {
    const h = html(props({ status: "tak_terbaca", jedaManual: true }));
    const pill = /<span class="([^"]*)"><span data-testid="kuota-penahan-tak_terbaca"/.exec(h)?.[1] ?? "";
    expect(pill).toContain("whitespace-normal");
    expect(pill).toContain("max-w-full");
    expect(pill).not.toMatch(/whitespace-nowrap|(^| )shrink-0/);
    expect(h).toContain("[&amp;&gt;div]:min-w-0");
  });
});

/** Tag pembuka elemen ber-data-testid tertentu (atribut SSR React: `disabled=""` bila nonaktif). */
const tag = (h: string, id: string) => new RegExp(`<(?:button|input)[^>]*data-testid="${id}"[^>]*>`).exec(h)?.[0] ?? null;
const nonaktif = (h: string, id: string) => {
  const t = tag(h, id);
  expect(t, `elemen ${id} harus ada`).not.toBeNull();
  return /\sdisabled=""/.test(t!);
};

describe("KuotaPanel: form sebagai cadangan fokus", () => {
  it("form tabindex -1, bernama (aria-labelledby ke label) dan punya cincin fokus", () => {
    const h = html(props());
    const f = /<form[^>]*>/.exec(h)?.[0] ?? "";
    expect(f).toContain('tabindex="-1"');
    expect(f).toContain('aria-labelledby="kuota-ambang-label"');
    expect(f).toContain("focus-visible:ring-2");
    expect(h).toMatch(/<label id="kuota-ambang-label" for="kuota-ambang"/);
  });
});

describe("KuotaPanel: atribut disabled", () => {
  it("kosong: input aktif, Ubah… nonaktif", () => {
    const h = html(props());
    expect(nonaktif(h, "kuota-ambang")).toBe(false);
    expect(nonaktif(h, "kuota-ubah")).toBe(true);
  });
  it("tak sah (di atas plafon / pecahan): Ubah… nonaktif, input tetap aktif", () => {
    for (const nilai of ["81", "60.5", "0"]) {
      const h = html(props({}, { awalForm: { nilai, konfirmasi: false } }));
      expect(nonaktif(h, "kuota-ubah"), nilai).toBe(true);
      expect(nonaktif(h, "kuota-ambang"), nilai).toBe(false);
    }
  });
  it("sah, tidak mengirim: input dan Ubah… aktif", () => {
    const h = html(props({}, { awalForm: { nilai: "70", konfirmasi: false } }));
    expect(nonaktif(h, "kuota-ambang")).toBe(false);
    expect(nonaktif(h, "kuota-ubah")).toBe(false);
  });
  it("sah tetapi sedang mengirim: input dan Ubah… nonaktif", () => {
    const h = html(props({}, { mengirim: true, awalForm: { nilai: "70", konfirmasi: false } }));
    expect(nonaktif(h, "kuota-ambang")).toBe(true);
    expect(nonaktif(h, "kuota-ubah")).toBe(true);
  });
  it("konfirmasi terbuka: input nonaktif; Ya dan Batal aktif", () => {
    const h = html(props({}, { awalForm: { nilai: "70", konfirmasi: true } }));
    expect(nonaktif(h, "kuota-ambang")).toBe(true);
    expect(nonaktif(h, "kuota-ya")).toBe(false);
    expect(nonaktif(h, "kuota-batal")).toBe(false);
    expect(h).toContain("Ya, ubah");
  });
  it("konfirmasi + mengirim: Ya dan Batal nonaktif, label Mengirim…", () => {
    const h = html(props({}, { mengirim: true, awalForm: { nilai: "70", konfirmasi: true } }));
    expect(nonaktif(h, "kuota-ya")).toBe(true);
    expect(nonaktif(h, "kuota-batal")).toBe(true);
    expect(nonaktif(h, "kuota-ambang")).toBe(true);
    expect(h).toContain("Mengirim…");
  });
});

describe("KuotaPanel: degradasi", () => {
  it("daemon belum mendukung v4: hanya catatan, tanpa form", () => {
    const h = html(props({}, { dukung: false, keadaan: null }));
    expect(h).toContain("belum didukung daemon");
    expect(h).not.toContain("kuota-form");
  });
  it("memuat / belum diketahui", () => {
    expect(html(props({}, { dukung: null, keadaan: null }))).toContain("Memuat kuota");
  });
});

describe("SeneschalPanel + kuota", () => {
  const dasar: PropsPanel = {
    status: null,
    galatStatus: null,
    tugas: null,
    galatTugas: null,
    memuat: false,
    sibuk: false,
    alur: { tahap: "diam" },
    pemberitahuan: null,
    onJeda: () => {},
    onLanjut: () => {},
    onLangkah: () => {},
  };
  it("tanpa prop kuota: section tidak dirender; dengan: dirender", () => {
    expect(renderToStaticMarkup(createElement(SeneschalPanel, dasar))).not.toContain("seneschal-kuota");
    const h = renderToStaticMarkup(createElement(SeneschalPanel, { ...dasar, kuota: props() }));
    expect(h).toContain("Kuota mingguan");
    expect(h).toContain("kuota-form");
  });
  it("daemon lama: bagian lain halaman tetap dirender", () => {
    const h = renderToStaticMarkup(createElement(SeneschalPanel, { ...dasar, kuota: props({}, { dukung: false, keadaan: null }) }));
    expect(h).toContain("belum didukung daemon");
    expect(h).toContain("Status daemon");
    expect(h).toContain("Kendali");
  });
});
