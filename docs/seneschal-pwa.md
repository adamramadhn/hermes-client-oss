# Seneschal di PWA (milestone M6, lingkup minimal)

Pemilik memantau dan mengendalikan daemon Seneschal dari PWA. Kontrak: seneschal
`docs/api-pwa.md` (v2, dengan jatuh ke v1 untuk daemon lama; v3 hanya untuk op arahan). Tidak ada approval di sini
(tetap `/ledger`, K4) dan tidak ada chat perencana; arahan baru hanya membuat permintaan perencanaan yang hasilnya
(task + kartu spec/kontrak) disetujui di `/ledger`.

## Backend (`src/lib/seneschal/`)

- **Transport:** unix socket daemon, path dari env `SENESCHAL_PWA_SOCKET`, bawaan
  `/run/seneschal/pwa/pwa.sock` bila env tidak di-set/kosong. Env yang ter-set tetapi tidak absolut atau
  memuat NUL **tidak** jatuh ke bawaan: setiap permintaan gagal `KONFIGURASI` (503, pesan tetap tanpa
  path) dan server mencatat satu baris log (tanpa nilai path). Satu koneksi per permintaan, satu baris JSON keluar, tepat satu baris
  jawaban. Batas waktu klien 15 dtk (di atas `BATAS_WAKTU` daemon 10 dtk), jawaban ≤ 256 KiB.
- **Validasi jawaban** (`kontrak.ts`) = salinan aturan daemon (`statusSah`, `tugasSah`, `jawabanSah`):
  bentuk persis per versi, tanpa kunci tambahan, hanya id/enum/angka/SHA/waktu. `id` jawaban wajib sama
  dengan permintaan (`null` hanya untuk galat). Amplop sukses wajib `v` = versi yang diminta; amplop galat
  boleh `v: 1` (daemon memakai v1 bila versi belum terbaca). Kode galat di luar daftar tetap, `v` lain,
  bukan UTF-8, atau bukan JSON → `JAWABAN_TIDAK_VALID`. Kontrak v3 wajib memperbarui berkas ini.
- **Versi (v2):** entri `tugas` v2 = v1 + `repo` (`pemilik/nama`), `putaran` (0..3), `kode` (kode status
  tetap `^[A-Z0-9_:.-]{1,128}$`), semuanya wajib dan boleh `null`; v2 juga mewajibkan `slot` ≠ null ⇔
  `berjalan`. Klien selalu meminta v2. Daemon lama menjawab `VERSI_TIDAK_DIDUKUNG` (op **tidak** dijalankan,
  juga untuk kendali), jadi klien mengulang **sekali** dengan v1. Entri v1 divalidasi dengan aturan v1 lalu
  dinormalkan ke bentuk v2 (`repo`/`putaran`/`kode` = null). Galat lain tidak pernah diulang.
- **Versi (v3, arahan):** v3 = v2 + op `arahan` dan `arahan_daftar`; bentuk op lama identik, jadi op lama tetap
  diminta v2. Op arahan **hanya** v3 tanpa versi mundur: `VERSI_TIDAK_DIDUKUNG` = daemon belum mendukung arahan
  (op tidak dijalankan) → route 501, UI menyembunyikan kotak arahan ("Daemon belum mendukung arahan").
  Validator `teksArahan`, `hasilArahanSah`, `daftarArahanSah` = salinan aturan daemon persis: teks NFC, tak kosong,
  tanpa kontrol selain `\n`/`\t`, tanpa surrogate tunggal, ≤ 3000 byte UTF-8 **terkode JSON** (escape `\n` `\t`
  `"` `\` = 2 byte); `kunci` `[A-Za-z0-9_-]{16,64}`; daftar ≤ 50, id unik, `task` hanya bila `diterapkan`, tanpa teks.
- **Rute** (di belakang middleware MG: JWT Cloudflare Access + allowlist pemilik):

  | Rute | Op daemon |
  |---|---|
  | `GET /api/seneschal/status` | `status` |
  | `GET /api/seneschal/tugas` → `{ok, tugas, versi}` (`versi` 1 = daemon lama) | `tugas` |
  | `POST /api/seneschal/kendali` `{"aksi":"jeda"\|"lanjut"\|"reset_harian"}` | op itu |
  | `POST /api/seneschal/kendali` `{"aksi":"henti_paksa","slot":"p1"\|"p2"\|"rev"\|"plan"\|"semua","konfirmasi":"henti"}` | `henti_paksa` |
  | `GET /api/seneschal/arahan` → `{ok, arahan: [...]}` | `arahan_daftar` (v3) |
  | `POST /api/seneschal/arahan` `{"teks": "...", "kunci": "<16-64 [A-Za-z0-9_-]>"}` → `{ok, arahan: {permintaan, status}}` | `arahan` (v3) |

  GET baca (`status`, `tugas`) menolak `Sec-Fetch-Site` selain tidak ada / `same-origin` / `none`
  (403 `LINTAS_SITUS`): halaman lintas situs bisa menghabiskan kuota laju GLOBAL daemon (30 burst,
  120/menit) sehingga henti paksa pemilik sempat ditolak `LAJU_TERLAMPAUI`.
  JSON dari browser **tidak pernah diteruskan**: body diurai ke enum tervalidasi (kunci lain → 400) dan
  baris permintaan dibangun ulang dengan `id` dari server. POST wajib `Origin` = host aplikasi **dan**
  `Sec-Fetch-Site: same-origin` (R6; kuki CF Access ikut terkirim pada permintaan lintas situs), JSON,
  ≤ 1 KiB. Henti paksa wajib `konfirmasi: "henti"` (UI: konfirmasi ganda). POST arahan: syarat same-origin dan JSON
  yang sama, body ≤ 8 KiB, persis kunci `teks` + `kunci` (repo/project **tidak** dari klien: daemon memakai
  konfigurasinya), teks divalidasi + dinormalisasi NFC lalu baris dibangun ulang; log server tanpa teks.
- **Hasil kendali tidak pasti** (`BATAS_WAKTU`, `GAGAL_INTERNAL`, `JAWABAN_TIDAK_VALID`, atau klien
  timeout/putus): route membaca `status` lagi dan menjawab `{ok:false, galat, pasti:false, status}`;
  tidak pernah mengulang otomatis. `KENDALI_ANTRE_PENUH` = pasti tidak dijalankan.
- **Hasil arahan tidak pasti** (kode yang sama): route membaca `arahan_daftar` lagi dan menjawab
  `{ok:false, galat, pasti:false, arahan}`; tidak mengulang otomatis. Pengulangan manual memakai **kunci yang
  sama** (idempoten di daemon). `KUNCI_BENTROK` (409) dan `LAJU_TERLAMPAUI` = pasti tidak dibuat.
- **Galat → HTTP:** `KONFIGURASI`, `TIDAK_AKTIF` (socket tidak ada / ditolak: "Seneschal belum aktif"),
  `AKSES_SOCKET` (izin/grup socket), `PEER_DITOLAK`, `KENDALI_ANTRE_PENUH` → 503; `LAJU_TERLAMPAUI` →
  429; batas waktu → 504; `KUNCI_BENTROK` → 409; `VERSI_TIDAK_DIDUKUNG` → 501; lainnya 502. Body `{ok:false, galat, pesan}` dengan pesan tetap (tanpa teks
  dari daemon).

## Deploy

- User service PWA (`hermes-pwa`, T5) harus bisa `connect` ke socket: direktori
  `/run/seneschal/pwa` milik `seneschal:hermes-pwa` mode 2750, socket 0660 (seneschal fase-3 §10.3 A2,
  bagian deploy M5b). Selama daemon belum berjalan, halaman menampilkan "Seneschal belum aktif".
- Env opsional `SENESCHAL_PWA_SOCKET` hanya bila path berbeda dari bawaan.

## Halaman `/seneschal`

- **Tautan:** rail desktop ("Seneschal" di bawah Ledger), beranda mobile (kartu "Seneschal" di bawah
  kartu Ledger), dan tautan di bawah halaman `/ledger`.
- **Aktivitas** (paling atas, `ringkasAktivitas` di `tampilan.ts`): satu badge utama diturunkan dari status
  (sesi di slot, jeda, harian, anomali) dan daftar tugas, tanpa kunci kontrak tambahan. Prioritas:
  "Bekerja (n sesi)" → "Terjeda" → "Menunggu pemilik (n) di /ledger" → "Menunggu CI (n)" → "Menunggu review
  (n)" → "Di antrean merge (n)" → antre ("Menunggu slot", atau "Tertahan: batas harian/anomali slot") →
  "Menganggur". Di sampingnya hitungan per status (yang selesai tidak dihitung; `berhenti` hanya bila
  `diperbarui` ≤ 24 jam terakhir, `BATAS_BERHENTI_BARU_MS`, dan bukan `TASK_DIBATALKAN` yang ditutup
  pemilik sendiri; berhenti lama tetap tampil di daftar tugas). Daemon mengurutkan task
  aktif lebih dulu, jadi batas 200 entri hanya memotong task terminal lama. Ada task `menunggu_pemilik` →
  tombol "Buka /ledger" (44px). Daemon v1 → catatan bahwa putaran/kode/tautan PR belum tersedia.
- **Status** (diperbarui tiap 15 dtk saat terlihat dan saat kembali ke aplikasi):
  - jeda: berjalan, atau terjeda dengan sebabnya; `TAK_TERBACA`/`TAK_DIKENAL` tampil sebagai peringatan;
  - sisa harian dan alasannya;
  - empat slot dengan sesi pemegangnya (id dipendekkan);
  - anomali slot;
  - jam data daemon.
  - **Tidak ditampilkan:** batas laju dan "jeda sampai", karena belum ada di kontrak (v2 pun belum).
- **Kendali:**
  - **Jeda** saat berjalan dan **Lanjut** saat terjeda; idempoten, tanpa konfirmasi.
  - **Reset harian**: satu konfirmasi.
  - **Henti paksa**: konfirmasi ganda (pilih target `p1`/`p2`/`rev`/`plan`/`semua`, lalu "Ya, hentikan sekarang"). Server juga menolak tanpa `konfirmasi`.
  - Hanya satu kendali dikirim pada satu waktu, dan tidak pernah diulang otomatis.
  - Urutan status (`src/lib/seneschal/alir.ts`, diuji di `__tests__/alir.test.ts`):
    - Jawaban kendali selalu diterapkan dan mendapat nomor urut saat jawabannya **tiba**.
    - Polling (interval, resume, "Muat ulang") yang **dimulai selama kendali berjalan** tidak pernah
      diterapkan, kapan pun ia tiba. Daemon bisa menjawabnya dengan status sebelum aksi.
    - Polling yang dimulai sebelum kendali tetapi tiba sesudahnya juga diabaikan.
    - Antar-polling, jawaban yang lebih tua tidak menimpa yang lebih baru.
  - Tombol 44px (`h-11`). Saat panel pilih/konfirmasi henti (alertdialog) atau konfirmasi reset muncul,
    fokus pindah ke panel itu. Saat dibatalkan, fokus kembali ke tombol pemicunya. Setelah "Ya, …"
    pemicu masih disabled selama kendali berjalan, jadi fokus ditunda sampai kendali selesai. Lalu fokus
    ke pemicu bila sudah aktif, atau ke wilayah hasil (`role="status"`) bila tidak. Fokus tidak jatuh ke `body`.
  - Hasil tidak pasti → peringatan dan status terbaru.
- **Tugas** (satu kartu per task, mobile-first):
  - task, status (warna per status), putaran ("putaran pertama" / "perbaikan n/3"), waktu pembaruan;
  - PR sebagai tautan `https://github.com/<repo>/pull/<n>` (tab baru, `noopener noreferrer`, target sentuh
    44px). `repo` hanya dari kontrak (lolos `RE_REPO`), tidak pernah teks bebas; tanpa repo (daemon v1) PR
    tampil tanpa tautan. Head 12 heks, slot bila berjalan;
  - kode terakhir dengan penjelasan singkat (`PETA_KODE`/`PETA_AWALAN` di `tampilan.ts`, mis.
    `PUTARAN_HABIS`, `CI:<kode>`, `REVIEW:PERLU_PERBAIKAN`, `BASIS_GAGAL:*`, `KELUAR_NON_NOL`), diawali
    "Berhenti", "Putaran ulang", atau "Terakhir". Kode tak dikenal tampil apa adanya + "kode tak dikenal";
  - `menunggu_pemilik` → tombol "Periksa kartu di /ledger". Approval tetap hanya di `/ledger`.
  - Teks di-escape seperti ledger.
- **Arahan baru** (di bawah Aktivitas; logika `src/lib/seneschal/arahan.ts`, komponen `arahan-panel.tsx`):
  - textarea + penghitung `n/3000 byte · sisa m` (aturan ukuran daemon, sesudah NFC; CRLF → LF); tombol Kirim
    (44px) nonaktif saat kosong, kebesaran, karakter kontrol, atau sedang mengirim;
  - sukses → "P-n diterima — perencana akan menyusun task; setujui kartunya di /ledger.", draf dihapus;
  - draf (teks + kunci) disimpan di `localStorage` (`seneschal.arahan.draf.v1`, semua akses try/catch) tiap
    perubahan dan sebelum dikirim, agar tak hilang saat layar HP mati; dipulihkan sesudah mount;
  - kunci acak 128 bit melekat ke draf: kirim ulang teks yang sama = kunci sama; teks diubah sesudah percobaan =
    kunci baru; `KUNCI_BENTROK` = kunci baru;
  - hasil tidak pasti (juga `JARINGAN`/HTTP 5xx) → peringatan + daftar terbaru, tanpa ulang otomatis;
  - daftar ≤ 50 arahan terbaru (diperbarui bersama status): P-n · status ("Menunggu perencana", "Task disusun —
    setujui di /ledger", "Gagal", "Dibatalkan") · kode dengan penjelasan (kode perencana di `PETA_KODE`,
    `CAIRN_<http>`) · tautan "T-n: setujui kartu spec & kontrak di /ledger" bila task ada;
  - daemon lama → kotak disembunyikan, teks "Daemon belum mendukung arahan".
- **Kuota mingguan** (v4; di atas Arahan; logika `src/lib/seneschal/kuota.ts`, komponen `kuota-panel.tsx`):
  - op `kuota` (baca) dan `atur_ambang` (kendali, `{ambang: 1..100}`) **hanya** v4 tanpa versi mundur; rute
    `GET/POST /api/seneschal/kuota` (POST = perlindungan yang sama dengan kendali: CF Access, same-origin, JSON, ≤ 1 KiB,
    validasi sebelum socket). `VERSI_TIDAK_DIDUKUNG` → 501 dan UI menulis "Kuota mingguan belum didukung daemon";
    polling v4 berhenti (tanpa loop ulang), bagian halaman lain tidak terpengaruh;
  - tampil: pemakaian 7 hari (%), reset jendela dalam WIB (Asia/Jakarta, label "WIB"), umur bacaan ("2 mnt lalu", dihitung
    dari waktu bacaan terhadap jam sekarang), ambang aktif (efektif), plafon, anggaran probe; penahan dibedakan:
    jeda manual / ambang tercapai / kuota tak terbaca (bisa bersamaan: jeda manual independen). Saat daemon diam
    > 5 menit status wajar `tak_terbaca`; umur bacaan ditampilkan agar jelas;
  - form ambang: bilangan bulat 1..plafon, langkah konfirmasi (Ya/Batal), hasil di wilayah `aria-live`, galat daemon
    (`AMBANG_DI_ATAS_PLAFON` 409, `LAJU_TERLAMPAUI` 429, dst.) dengan pesan tetap, muat ulang sesudah sukses; hasil
    tidak pasti → kuota dibaca lagi, tidak diulang otomatis.
- **Galat:** `TIDAK_AKTIF`/`AKSES_SOCKET` → kotak "Seneschal belum aktif"; galat lain tampil dengan pesan dan kodenya. Jawaban server divalidasi ulang di browser dengan aturan kontrak yang sama.
