# Layar `/ledger` (Cairn)

Layar untuk ledger Cairn (proyek Seneschal, `packages/cairn`). Isinya:

1. **Menunggu keputusan**: kartu approval berformat tetap (Proyek + digest 2 kalimat,
   Keputusan, Konteks, Opsi, Dampak, Pending terkait). Tombol Setuju/Tolak membuka
   konfirmasi dengan catatan sebelum keputusan terkirim.
2. **Pending terbuka** per proyek, dengan penanda `blocking_for` dan waiver.
3. **Antrean PR** dengan status, rantai dependensi, dan tautan compare GitHub
   (hanya bila repo berbentuk `owner/nama`).
3a. **Task aktif** (belum merged/dibatalkan) dengan tombol **Tutup task**, dan daftar terlipat
   **Dibatalkan** berisi alasannya (lihat "Tutup task" di bawah). Butuh Cairn skema 4.
4. Chip **"Menunggu keputusan N"** di beranda, plus tautan **Ledger** di rail desktop.

## Arsitektur

```
browser ──► /api/ledger/[...path] ──► Cairn REST (CAIRN_URL)
             │ 1. Cf-Access-Jwt-Assertion (jose, RS256, JWKS tim) + email ∈ LEDGER_OWNER_EMAILS
             │ 2. allowlist: GET overview · GET summary · POST approvals/{APR-n}/decide
             │    · POST tasks/{T-n}/cancel
             │    + Origin (bila ada) harus sama dengan Host aplikasi, semua metode
             │ 3. POST: Sec-Fetch-Site, content-type JSON, Idempotency-Key wajib, body ≤ 16 KB
             └ 4. Authorization: Bearer $CAIRN_TOKEN_OWNER (hanya di server)
```

| File | Isi |
|---|---|
| `src/lib/ledger/cf-access.ts` | Validasi JWT Cloudflare Access |
| `src/lib/ledger/upstream.ts` | Klien Cairn khusus server (token, timeout, normalisasi error, penyaringan token) |
| `src/lib/ledger/overview.ts` | Agregasi overview, ringkasan, dan keputusan (idempoten) |
| `src/lib/ledger/handler.ts` | Inti route (diuji tanpa Next) |
| `src/lib/ledger/task-cancel.ts`, `cancel-flow.ts` | Tutup task: validasi alasan (sama dengan Cairn), proxy cancel, alur dialog |
| `src/lib/ledger/{card,view,state}.ts` | Logika murni UI: kartu, pending/antrean, state basi |
| `src/lib/ledger/{kartu-seneschal,escape}.ts` | Validasi ketat kartu Seneschal (spec/kontrak/sensitif, snapshot anak) + escape teks tak tepercaya |
| `src/lib/ledger/{versi,decision-flow}.ts` | Bentuk `versi` + alur kirim keputusan (versi ikut terkirim, konflik tanpa retry) |
| `src/lib/ledger/client.ts`, `src/hooks/use-ledger.ts` | Klien browser + polling (30 dtk saat terlihat, refetch saat resume) |
| `src/components/ledger/*` | UI |

### Aturan

- **Tanpa mock.** Cairn tak terjangkau, habis waktu, atau token ditolak ditampilkan sebagai
  error. "Tidak ada yang menunggu keputusan" hanya muncul setelah respons sukses dengan daftar
  kosong. Setelah gagal, data sukses terakhir tetap tampil (diredupkan, ditandai **basi**) dan
  tombol keputusan **dinonaktifkan**. Header menampilkan "Terakhir dimuat …".
- **Kegagalan sebagian tidak disembunyikan.** Bila daftar approval, project, atau task gagal,
  seluruh overview error. Bila pending atau antrean gagal, seksinya menampilkan error sendiri.
  Bila digest satu proyek gagal, kartunya tetap tampil dengan "digest tak tersedia".
- **Dua sumber di kartu dipisah.** Blok **"Dari Cairn"** memuat task (ID + judul dari daftar task),
  pending milik approval (ID + judul bila masih open), dan gerbang. Isi ini diambil dari field
  approval Cairn dan tidak bisa ditimpa lewat `kartu`. Blok ini juga memuat **pembuat** dari
  `approval.dibuat_peran` Cairn (MC2): "daemon Seneschal (system)", "agent", "owner", atau "pembuat tak
  diketahui" (null / Cairn lama). Isi `kartu` (keputusan, konteks, opsi, dampak, serta digest bila
  dari kartu) diberi penanda penulis yang sama ("ditulis daemon" / "ditulis agent" / …), karena Cairn
  tidak memverifikasi isinya.
- **Kartu Seneschal (milestone ML).** Kunci terstruktur seneschal `docs/kartu-approval.md`
  dirender per jenis di [`kartu-terstruktur.tsx`](../src/components/ledger/kartu-terstruktur.tsx):
  - **spec**: kriteria penerimaan bernomor; `rencana` + `bukti_rencana` (judul, ringkasan, anak
    beserta kriteria, tanda sensitif, sesi/basis/brief).
  - **kontrak**: `cakupan` (glob + `maks_baris`, bawaan 400) dan **anak dari kolom snapshot Cairn
    `approval.anak`** (bukan dari kartu), masing-masing dengan cakupannya dan status warisan dari daftar
    task: mewarisi, merged (tidak mewarisi), warisan dicabut, task tak ditemukan, induk berbeda.
  - **sensitif**: PR, `head_sha`/`basis_sha` penuh, berkas sensitif pada SHA itu (status, path
    dikutip, mode lama → baru, `+/-`, kode `aneh`), diffstat (dilipat), bukti review dan CI, dan satu
    tautan compare.
- **Validasi ketat** ([`kartu-seneschal.ts`](../src/lib/ledger/kartu-seneschal.ts)). Kartu yang dibuat
  `system` **atau** memuat salah satu kunci terstruktur harus persis berbentuk keluaran
  `kartuSpec`/`kartuKontrak`/`kartuSensitif` untuk jenisnya: kunci tak dikenal, tipe/batas salah,
  SHA bukan 40 heks kecil, glob tidak sah, `rincian_sensitif` tidak sama dengan `berkas_sensitif`,
  `review.sha` ≠ `head_sha`, `tautan_diff` bukan persis `https://github.com/<owner>/<repo>/compare/<basis_sha>...<head_sha>`,
  anak di kartu ≠ snapshot, atau kartu menyebut anak tanpa snapshot → **"Kartu tidak dikenal"** +
  alasannya, dan **tombol Setuju tidak dirender** (dialog juga menolak mengirim Setuju). Tombol
  **Tolak tetap ada** (keputusan orkestrator, review #13 S2): menolak itu gagal-tertutup dan
  membiarkan pemilik membersihkan kartu rusak. Approval yang bentuk dasarnya rusak (ID, jenis, task, pending, gerbang, `dibuat_peran`) juga
  "tidak dikenal" dan tanpa tombol sama sekali bila ID-nya tidak sah. Kartu bebas lain (owner/agent,
  tanpa kunci terstruktur, mis. waiver) tetap diurai toleran seperti dulu. Kunci terstruktur buatan
  selain `system` tetap dirender, dengan peringatan bahwa gerbang Seneschal tidak memercayainya.
- **Teks tak tepercaya** ([`escape.ts`](../src/lib/ledger/escape.ts), salinan PERSIS `tampil`/
  `kutip`/`kutipPath` daemon seneschal (versi saat fixture dibuat), dijaga tes kesetaraan terhadap keluaran daemon +
  sapuan blok RTL + cek teks sumber): `tampil` menulis kontrol, bidi (U+202E), zero-width/ZWJ,
  U+2028/2029, default-ignorable, tanda kombinasi, private use, dan spasi non-ASCII sebagai `\u{XXXX}`.
  `kutip` (judul anak, judul rencana) memakai **daftar izin**: hanya ASCII cetak dan huruf/angka
  (`\p{Lu}\p{Ll}\p{Lt}\p{Lo}\p{N}`) tampil apa adanya, kecuali default-ignorable, huruf klik U+01C0–U+01C3,
  dan seluruh blok kanan-ke-kiri. Semua lainnya (kutip tiruan U+301D/301E/2033/3003, `\p{Lm}`, simbol)
  ditulis `\u{XXXX}`. Path berkas dan glob hanya ASCII cetak. Panjang teks kunci terstruktur dihitung
  per code point, sama dengan daemon. Berlaku untuk isi kartu, kunci terstruktur, serta judul task/pending/
  proyek, alasan pending/antrean, dan repo/branch dari Cairn. Teks paragraf (konteks, dampak, digest,
  alasan) mempertahankan `\n` dan dirender `whitespace-pre-line` + `overflow-wrap:anywhere`, jadi daftar
  "satu baris per berkas" daemon tidak dilebur dan baris panjang tidak melebar di HP. Semua dirender
  sebagai teks React, tidak pernah HTML.
- **Digest.** Diambil dari `kartu.digest`. Bila kosong, baris Tujuan + Kondisi dari digest live
  dipakai dan diberi label "ringkasan otomatis".
- **Catatan wajib** untuk Tolak dan untuk Setuju pada approval `tunda` (waiver). Aturan ini
  ditegakkan di UI dan di proxy.
- **Idempotensi.** Satu `Idempotency-Key` per niat keputusan (dibuat saat dialog dibuka). Cairn
  tidak memakai kunci itu pada `/decide`, jadi proxy membuat kirim ulang tetap aman: bila approval
  sudah diputuskan dengan keputusan dan catatan yang sama **oleh actor yang sama**
  (`diputuskan_oleh` Cairn = `owner:<email>` saat ini), hasilnya `replayed: true`. Selain itu
  (keputusan berbeda, actor lain, atau `diputuskan_oleh` kosong) hasilnya 409
  "`APR-n` sudah diputuskan oleh `<actor>` (`<keputusan>`)". Balapan dua keputusan bersamaan aman:
  Cairn memutus dalam satu transaksi SQLite, jadi hanya satu yang tercatat. Ada juga kunci sinkron di UI untuk mencegah ketukan ganda.
- **Versi approval (cegah keputusan atas kartu basi).** Setiap approval dari Cairn membawa `versi`
  (sidik 16 heks yang dihitung server dari status, keputusan, catatan, waktu/pemutus, dan
  `digantikan_oleh`) dan `digantikan_oleh` (ID approval lebih baru untuk task + jenis yang sama;
  pada waiver `tunda`: pending + gerbang yang sama). Alurnya:
  1. Kartu menyimpan `versi` dari data yang sedang tampil; dialog mengirimnya di body
     `POST /api/ledger/approvals/{APR-n}/decide` (`{keputusan, catatan?, versi?}`).
  2. Proxy hanya meneruskan `versi` bila berbentuk `^[0-9a-f]{16}$` (selain itu 422 sebelum
     Cairn dipanggil) dan tidak pernah meneruskan field lain dari body. Kartu tanpa `versi`
     (Cairn lama) → field `versi` **tidak dikirim**, jadi PWA ini tetap jalan di Cairn lama.
  3. Cairn membandingkan. 409 dengan `error.aturan` (diteruskan proxy, hanya nilai dikenal):
     `versi_basi` (approval berubah sejak dilihat), `digantikan` (sudah ada approval lebih baru),
     `bukan_waiting` (sudah diputuskan/dibatalkan; pesan menyebut pemutusnya). 422 `versi_wajib`
     bila server mewajibkan `versi` tetapi tidak ada — praktis berarti JS lama ter-cache di
     perangkat. Proxy mengganti pesannya dengan "Aplikasi perlu dimuat ulang: …" (bundle lama pun
     menampilkannya), dan dialog bundle baru menampilkan tombol **Muat ulang aplikasi** (update
     service worker lalu reload). Tidak ada retry otomatis.
  4. Untuk semua 409 di atas UI **menutup dialog**, menampilkan banner "Data berubah — dimuat
     ulang. …" (tetap tampil sampai ditutup), dan mengambil ulang daftar. **Tidak ada retry
     otomatis**: pemutus harus meninjau kartu segar, lalu memutuskan lagi dengan `versi` baru.
  5. Kartu yang `digantikan_oleh`-nya terisi diberi label "Digantikan oleh APR-n", diredupkan, dan
     tombol Setuju/Tolak **dinonaktifkan** walau data segar.
  6. Kirim ulang keputusan identik oleh actor yang sama tetap `replayed: true` walau `versi`-nya
     sudah lama (ketukan ganda tidak berubah jadi 409).

  **Urutan pengaktifan.** Cairn sudah mengirim `versi` dan menerimanya secara opsional. Setelah
  PR ini ter-deploy di hermes-client **dan** kartu di halaman terbuka memuat `versi` (muat ulang
  /ledger sekali di perangkat), `CAIRN_DECIDE_WAJIB_VERSI=1` boleh dinyalakan di Cairn
  (restart Cairn). Sebelum PR ini ter-deploy, jangan menyalakannya: PWA lama tidak mengirim
  `versi`, jadi semua keputusan dari /ledger akan ditolak 422 `versi_wajib`. Klien lain dengan
  token owner (MCP, skrip seperti `scripts/cairn-seed.sh`) juga harus mengirim `versi`; seed sudah
  diperbarui. Rollback: matikan flag di Cairn (tidak perlu rollback PWA).
- **Dua lapis akses, keduanya wajib lolos:** policy aplikasi Cloudflare Access (di dashboard
  Cloudflare) **dan** allowlist `LEDGER_OWNER_EMAILS` di server. Lolos policy Cloudflare saja tidak
  cukup untuk mendapat hak owner atas ledger.
- **Email hanya dari klaim `email` JWT yang sudah lolos verifikasi** tanda tangan, `iss`, dan `aud`.
  Header lain, misalnya `Cf-Access-Authenticated-User-Email`, tidak pernah dibaca. Token tanpa
  klaim `email` (service token Cloudflare) **selalu ditolak**, karena keputusan approval hanya
  boleh datang dari manusia.
- **Klaim `email` dicek MENTAH.** Nilainya harus lolos regex ASCII
  (`^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$`) **tanpa trim**, baru di-lowercase. Spasi,
  tab, newline, BOM, NBSP, zero-width, dan karakter Unicode apa pun → 403. Ini menutup lipatan
  Unicode ke ASCII, misalnya `"\u212A".toLowerCase() === "k"` (simbol Kelvin), yang dulu membuat
  `\u212Aowner@…` cocok dengan `kowner@…` di allowlist.
- **`email_verified` hanya diterima bila bernilai `true`, `"true"`, atau klaimnya tidak ada.**
  Nilai lain → 403, termasuk `"FALSE"`, `"False"`, `"TRUE"`, `0`, `1`, `"no"`, `""`, `null`, array,
  dan objek. Klaim yang tidak ada tetap diterima karena JWT Cloudflare Access biasanya tidak
  membawanya.
- **Allowlist hanya sekuat ikatan email di IdP.** Server ini mencocokkan email yang dilaporkan
  Cloudflare, bukan membuktikan kepemilikan kotak surat. Policy aplikasi Access hanya boleh
  menerima IdP yang **memverifikasi email dan tidak membolehkan pengguna mengganti email
  sendiri**: Google (akun Google / Workspace), GitHub (email primer terverifikasi), atau
  One-time PIN Cloudflare (PIN dikirim ke alamat itu). **Jangan** memakai OIDC/SAML generik atau
  direktori tempat atribut email bisa diisi bebas oleh pengguna atau admin tenant lain (mis. Entra
  ID multi-tenant dengan klaim `email` yang dapat diubah). Di IdP seperti itu penyerang cukup
  menulis email pemilik persis, dan tidak ada pemeriksaan di server ini yang bisa membedakannya.
- **`X-Cairn-Actor`** = `owner:<email>` (huruf kecil; karakter di luar `[A-Za-z0-9._@+-]` diganti
  `_`). Di dev nilainya `hermes-client-dev`.

### Tutup task (status akhir `dibatalkan`)

Task yang tidak akan dikerjakan (duplikat, terbengkalai) ditutup dari seksi **Task aktif**:
tombol **Tutup task** → dialog konfirmasi dengan **alasan wajib** (≤ 500 karakter, satu baris,
tanpa karakter kontrol/bidi; aturan sama dengan Cairn, dicek di dialog dan lagi di proxy) →
`POST /api/ledger/tasks/{T-n}/cancel` `{alasan}` → Cairn `POST /ledger/tasks/{T-n}/cancel` dengan
token owner. Pola auth/CSRF sama dengan decide (Access + allowlist + Origin + Sec-Fetch-Site +
JSON + Idempotency-Key wajib, satu kunci per niat). Proxy membaca task dulu: sudah dibatalkan
dengan alasan sama → `replayed` tanpa POST; alasan lain → 409 `task_dibatalkan`; merged → 409
`sudah_merged`. 409 Cairn `anak_aktif` / `dependen_aktif` / `antrean_ci` diteruskan dengan pesan
Cairn (memuat ID task penghalang); UI menutup dialog, menampilkan banner, memuat ulang. Cairn lama
(tanpa rute) → 404 "perlu Cairn skema 4". Dibatalkan = status akhir (tidak bisa dibuka lagi);
approval yang masih menunggu untuk task itu ikut dibatalkan Cairn, dan daemon Seneschal tidak
pernah mengerjakannya. Pending `task:X` untuk X dibatalkan ditandai "tidak menahan".

Klien lama terhadap Cairn baru: daftar task tidak divalidasi per status, jadi task `dibatalkan`
hanya tampil dengan status mentah (mis. di rantai antrean); tidak crash.

### Status HTTP proxy

| Kasus | Status | `error.kind` |
|---|---|---|
| JWT tidak ada / tidak valid, atau POST lintas situs | 401 | `access` |
| Header `Origin` ada tetapi host-nya beda dengan `Host` aplikasi (termasuk `null`) | 403 | `access` |
| JWT valid tetapi email di luar `LEDGER_OWNER_EMAILS`, tanpa klaim email (service token), email gagal regex ASCII mentah, atau `email_verified` selain `true` / `"true"` | 403 | `access` |
| `CF_ACCESS_*` / `LEDGER_OWNER_EMAILS` kosong atau tidak valid, JWKS tak terjangkau / timeout / HTTP bukan 200 / isi bukan JWKS sah | 503 | `access-config` |
| `CAIRN_TOKEN_OWNER` / `CAIRN_URL` kosong atau tidak valid | 503 | `config` |
| Bypass dev diminta tetapi `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` / `LEDGER_OWNER_EMAILS` ter-set, atau `CAIRN_URL` berport 7420, kosong, atau tidak valid | 503 | `access-config` |
| Cairn mati / habis waktu | 502 / 504 | `unreachable` / `timeout` |
| Cairn 401 (token owner salah) / 403 | 502 | `auth` / `forbidden` |
| Approval tak ada / sudah diputuskan beda / input salah (termasuk `versi` berbentuk salah) | 404 / 409 / 422 | `notfound` / `conflict` / `validation` |
| Keputusan atas kartu basi: `versi` lama, sudah digantikan, atau bukan waiting | 409 | `conflict` + `error.aturan` = `versi_basi` / `digantikan` / `bukan_waiting` |
| Cairn mewajibkan `versi` tetapi tidak terkirim (hanya bila klien tak mengirimnya) | 422 | `validation` + `error.aturan` = `versi_wajib` |

Pesan error ke browser tidak memuat host/IP/port/URL Cairn: `unreachable` / `timeout` memakai pesan
tetap ("Cairn tidak terjangkau"), dan teks dari Cairn disaring dari URL, IP, `localhost`, serta
`host:port` (`scrubInternal` di `src/lib/scrub-internal.ts`, dipakai `upstream.ts` dan `handler.ts`;
proxy gateway `/api/gw/*` memakai penyaring yang sama lewat `src/lib/gateway/safe-reason.ts`).
String versi `a.b.c.d` tanpa port yang diawali `versi`/`version`/`ver`/`rev`/`v` dan deret bertitik
yang bukan IPv4 sah tidak ikut disensor. Detail rinci hanya ada di log server.
| Body POST > 16 KB (dari `Content-Length` atau saat stream dibaca) | 413 | `too-large` |

## Environment (server saja)

| Variabel | Keterangan |
|---|---|
| `CAIRN_URL` | **Wajib**, tanpa default. Kosong → semua `/api/ledger/*` menjawab 503 `config` dan Cairn tidak dipanggil |
| `CAIRN_TOKEN_OWNER` | Token peran owner Cairn. Tidak pernah dikirim ke browser, log, atau pesan error |
| `CF_ACCESS_TEAM_DOMAIN` | Contoh `tim.cloudflareaccess.com` (JWKS: `https://<tim>/cdn-cgi/access/certs`) |
| `CF_ACCESS_AUD` | AUD tag aplikasi Access. Ter-set (walau kosong) → bypass dev ditolak |
| `LEDGER_DEV_BYPASS` | Hanya untuk dev lokal. Lihat "Bypass dev" di bawah. Jangan pernah di-set di server |
| `LEDGER_OWNER_EMAILS` | Allowlist email pemilik, dipisah koma, contoh `owner@contoh.id,cadangan@contoh.id`. Dicocokkan persis tanpa membedakan huruf besar-kecil ASCII; klaim `email` JWT harus ASCII tanpa spasi (lihat Aturan). Wildcard atau domain saja tidak diterima. Ter-set (walau kosong) → bypass dev ditolak |

**Bypass dev** (validasi JWT dan allowlist dilewati, actor `hermes-client-dev`) aktif **hanya bila
kedua syarat terpenuhi persis**: `LEDGER_DEV_BYPASS=1` **dan** `NODE_ENV=development` (`next dev`).
Kombinasi lain (flag tanpa `NODE_ENV=development`, `NODE_ENV=development` tanpa flag, nilai
`true`/`yes`/` 1`, `NODE_ENV` kosong/`test`/`staging`/`Development`) memakai aturan production penuh.

Walau kedua syarat terpenuhi, bypass **ditolak (503)** bila:

1. `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, **atau** `LEDGER_OWNER_EMAILS` ter-set di env,
   dengan nilai apa pun termasuk string kosong. Ketiganya dicek mentah dari env, tanpa trim.
   Keberadaan salah satunya berarti konfigurasi production, jadi bypass tidak pernah lolos di
   sana.
2. `CAIRN_URL` kosong, tidak valid, atau berport **7420** (termasuk penulisan `:07420`).

**`next start` BISA bypass** bila env prosesnya memuat `NODE_ENV=development` dan
`LEDGER_DEV_BYPASS=1`: Next 15 hanya mengisi `NODE_ENV=production` bila variabel itu kosong, dan
cuma mencetak peringatan "non-standard NODE_ENV". Karena itu `NODE_ENV` bukan pengaman, dan
penolakan karena `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` / `LEDGER_OWNER_EMAILS` (poin 1) adalah penjaga untuk env
produksi yang salah set. Di produksi jangan pernah set `NODE_ENV` maupun `LEDGER_DEV_BYPASS`.

**Blokir port 7420 hanya heuristik**, bukan batas keamanan. Ia cuma menangkap salah ketik yang
paling umum (`CAIRN_URL` dev menunjuk langsung ke Cairn produksi). Proxy, tunnel, atau port lain
yang meneruskan ke Cairn produksi tetap lolos. Batas yang sebenarnya:

- **Loopback:** Cairn produksi hanya listen di `127.0.0.1:7420` dan tidak diekspos lewat proxy
  atau tunnel. Jangan menambah jalur lain ke sana.
- **Pemisahan token:** `CAIRN_TOKEN_OWNER` produksi hanya ada di env service produksi (lihat
  "Deploy"), tidak pernah di shell, `.env*`, atau salinan dev. Cairn dev memakai token acak
  sendiri, jadi walau URL-nya salah, permintaan dev ke Cairn produksi ditolak 401.

**Fail closed:** bila salah satu dari `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, atau
`LEDGER_OWNER_EMAILS` kosong, hanya berisi spasi atau koma, atau memuat **satu saja** entri yang
tidak valid, semua `/api/ledger/*` menjawab 503 dan Cairn tidak dipanggil. Toleransi jam 30 detik,
timeout JWKS 5 detik.

> Sejak MG, validasi yang sama (modul dan env ini) juga dijalankan `src/middleware.ts` untuk
> seluruh aplikasi, termasuk `/api/gw/*`, dengan default-deny. Konfigurasi kosong/tidak valid kini
> membuat **seluruh** PWA menjawab 503, bukan hanya `/api/ledger/*`. Lihat [`auth-rute.md`](auth-rute.md).

## Deploy

Langkah deploy, rollback, dan pemasangan unit ada di [`deploy-rutin.md`](deploy-rutin.md) (desain dan
pengerasan unit: [`t5-non-root.md`](t5-non-root.md)). Aturan yang berlaku untuk modul ledger:

- **`CAIRN_TOKEN_OWNER` diisi lewat environment service** (mis. `EnvironmentFile=` systemd yang
  menunjuk file milik root dengan mode `0600`). **JANGAN taruh di `.env.local`** atau `.env*` lain di
  direktori aplikasi: file itu ikut dibaca `next dev`, ikut tersalin saat direktori di-rsync, dan
  mudah ter-commit atau terbaca proses lain.
- Variabel lain yang wajib di env service: `CAIRN_URL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`,
  `LEDGER_OWNER_EMAILS`. **`LEDGER_DEV_BYPASS` tidak boleh ada** di env produksi.
- Pemantau push approval memakai token peran agent terpisah (`CAIRN_TOKEN_WATCH`, lihat
  "Push approval" di bawah); jangan mencetak isi berkas env.
- **`npm run dev` tidak boleh dijalankan di direktori live.** Script itu menjalankan `next dev` tanpa
  `-H`, jadi listen di semua interface, dan memuat `.env*` direktori itu. Untuk dev, pakai salinan
  terpisah dengan Cairn lokal (lihat bagian berikut).
- Dependensi `jose` dan `web-push` dipin eksak; `npm ci` dijalankan di salinan build, tidak pernah di
  direktori live.

## Menjalankan dengan Cairn lokal

Jangan memakai Cairn produksi (:7420) atau token produksinya. Jalankan instans sendiri dengan
DB dan token acak:

```sh
# 1. Cairn lokal (repo seneschal)
cd /path/ke/seneschal && pnpm install
export CAIRN_DB=$PWD/tmp-cairn-lokal.db CAIRN_HOST=127.0.0.1 CAIRN_PORT=7421
export CAIRN_TOKEN_OWNER=$(openssl rand -hex 32) \
       CAIRN_TOKEN_SYSTEM=$(openssl rand -hex 32) \
       CAIRN_TOKEN_AGENT=$(openssl rand -hex 32)
pnpm --filter @seneschal/cairn dev:server &

# 2. Data contoh (shell yang sama, butuh jq; DB harus kosong; menolak :7420)
CAIRN_URL=http://127.0.0.1:7421 /path/ke/hermes-client/scripts/cairn-seed.sh

# 3. hermes-client dev (shell yang sama, agar CAIRN_TOKEN_OWNER ikut)
cd /path/ke/hermes-client
LEDGER_DEV_BYPASS=1 CAIRN_URL=http://127.0.0.1:7421 npx next dev --turbopack -H 127.0.0.1 -p 3901
# buka http://127.0.0.1:3901/ledger
```

Seed membuat 2 proyek, 4 approval menunggu (kartu lengkap, waiver `tunda`, kartu string, kartu
tanpa digest), 5 pending (rilis, `task:`, `none`, rilis yang sudah di-waive), dan antrean dengan
item ready, halted, halted turunan, serta repo tanpa tautan compare.

Mencoba error state: matikan Cairn (layar menampilkan "Tidak terjangkau" dan data basi), atau
jalankan Cairn dengan `CAIRN_TOKEN_OWNER` lain (layar menampilkan "Autentikasi ke Cairn gagal").

Mencoba validasi JWT secara lokal: `npm run build && CF_ACCESS_TEAM_DOMAIN=tim.cloudflareaccess.com
CF_ACCESS_AUD=x LEDGER_OWNER_EMAILS=owner@contoh.id npx next start -H 127.0.0.1 -p 3902`. Setelah
itu `curl :3902/api/ledger/summary` harus menjawab 401, dan 503 bila salah satu env itu kosong.

## Push approval (Web Push)

Pemantau di server (`src/lib/ledger-push/*`, dinyalakan dari `instrumentation.ts` hanya di
runtime Node dan tidak saat `next build`) membaca `GET /ledger/approvals?status=waiting` setiap
`CAIRN_PUSH_POLL_SECONDS` dengan **token peran agent** (`CAIRN_TOKEN_WATCH`), lalu mengirim push
lewat jalur Web Push yang sudah ada (`src/lib/push/send.ts`, subscription yang sama).

- **Isi push hanya ID**: judul `Approval baru · APR-n`, isi `PRJ-n`; ringkasan `Approval baru · N
  menunggu`; pengingat `Pengingat · N approval menunggu` dengan ID + umur. Tanpa nama proyek,
  kartu, task, atau catatan. Setiap payload dicek terhadap templat persis sebelum dikirim. Klik
  membuka `/ledger`.
- **Satu approval = satu push**: state di `<HERMES_HOME>/vault/ledger-push-state.json` (kunci
  `id` + `dibuat`). Niat kirim disimpan sebelum mengirim; bila proses mati di tengah, kirim ulang
  memakai tag dan header `Topic` yang sama sehingga notifikasi di perangkat tertimpa, tidak tampil
  dua. Jalan pertama (atau state rusak) = satu ringkasan.
- **Service worker lama di cache.** `public/sw.js` memakai `tag` dari payload (satu notifikasi per
  APR). Sampai PWA di HP memuat versi baru (biasanya saat dibuka berikutnya), SW lama masih
  memakai `url` sebagai tag. Semua push approval ber-url `/ledger`, jadi untuk sementara beberapa
  approval bisa saling menimpa menjadi **satu** notifikasi (yang terakhir). `/ledger` tetap
  menampilkan semuanya. Buka PWA sekali setelah deploy agar SW baru aktif.
- **Batas laju**: maksimal `CAIRN_PUSH_RATE_MAX` push per `CAIRN_PUSH_RATE_WINDOW_MINUTES`;
  kelebihan ditunda, tidak dibuang. Lebih dari `CAIRN_PUSH_BATCH_MAX` approval baru sekaligus →
  satu ringkasan.
- **Pengingat**: tiap `CAIRN_PUSH_REMINDER_HOURS` (0 = mati), maksimal `CAIRN_PUSH_REMINDER_MAX`,
  berhenti begitu approval diputuskan/dibatalkan. Jam senyap `CAIRN_PUSH_QUIET_HOURS` (WIB) hanya
  menunda pengingat; approval baru tetap dikirim kapan saja.
- **Proses tunggal**: lock `<HERMES_HOME>/vault/ledger-push.lock.<n>` (yang berlaku hanya generasi
  tertinggi). Lock basi (dilepas, PID mati, PID dipakai ulang proses lain, atau isi rusak) diambil
  alih dengan membuat generasi berikutnya. Generasi baru ditulis ke file sementara lalu dipasang
  dengan `link()`, jadi pembuatannya eksklusif **dan** atomik dan file lock tidak pernah terlihat
  kosong. Dua invarian mencegah ABA (proses yang macet di antara "baca lock basi" dan "buat
  generasi berikutnya" lalu menang belakangan):
  1. Generasi tertinggi **tidak pernah dihapus**. Melepas lock = memasang tombstone
     `{"dilepas":true}` di generasi berikutnya, jadi nomor generasi hanya naik. Setelah dipakai,
     direktori vault selalu berisi satu `ledger-push.lock.<n>` (lock atau tombstone); itu normal.
  2. Setelah `link()` berhasil, pemenang memeriksa ulang bahwa generasinya yang tertinggi; bila
     ada yang lebih tinggi, filenya dihapus dan ia mundur.

  Hasilnya tidak pernah ada dua pemegang, dan pemegang yang masih hidup tidak pernah kehilangan
  lock. Pemilik juga memeriksa ulang kepemilikannya (`holds()`) tepat sebelum setiap aksi berefek:
  simpan niat, setiap kirim, simpan hasil. Bila lock lepas di tengah siklus, ia berhenti tanpa
  menulis apa pun lagi; pemegang baru mengirim ulang niat yang tersimpan dengan tag yang sama.
- **`/proc` tidak terbaca (gagal aman).** Lock bergantung pada waktu mulai proses
  (`/proc/<pid>/stat` kolom 22) untuk mengenali PID yang dipakai ulang.
  - `/proc` proses **sendiri** tak terbaca (bukan Linux, `/proc` tidak di-mount, container
    terbatas): pemantau **tidak dinyalakan**. Status `/ledger` dan `/api/gw/health` = down,
    dengan alasan "nonaktif: /proc/<pid>/stat tidak terbaca; proses tunggal tidak bisa dijamin".
  - `/proc` **pemegang lock** tak terbaca padahal PID-nya hidup (user lain, `hidepid`): lock
    **tidak** diambil alih, agar tidak ada dua pemantau. Bila pemegang itu ternyata tidak
    berfungsi, detaknya basi dan status down menyebut "lock dipegang PID n yang tidak bisa
    diverifikasi lewat /proc". Perbaikannya manual: hentikan proses itu atau hapus
    `ledger-push.lock.*` setelah memastikan tidak ada hermes-client lain yang berjalan.
  - Lock tanpa waktu mulai dianggap rusak lalu diambil alih (versi ini tidak pernah menulisnya).
  - Jalankan hermes-client sebagai **satu user yang sama** untuk semua proses.
- **Status**: `/ledger` menampilkan "Push approval aktif" atau peringatan merah dengan alasannya
  (`GET /api/ledger/push-status`, lewat akses yang sama dengan rute ledger lain).
  `/api/gw/health` hanya memuat `ledgerPush: "ok" | "down"`. Status dinilai dari detak di
  `<HERMES_HOME>/vault/ledger-push-status.json`, jadi pemantau yang macet atau mati terbaca
  `down` setelah 3× interval poll (minimal 2 menit).
  - **Detak di masa depan.** Detak yang `cek` atau `sukses`-nya lebih dari 60 dtk di depan jam
    terbaca `down`. Saat start, `sukses` dari detak seperti itu **dibuang** (bukan dibawa ke
    detak baru): tanpa itu, setelah jam mundur dan restart dengan Cairn mati, `sukses` lama
    terbaca segar begitu jam menyusulnya.
  - **Detak rusak saat start** (kosong, terpotong, JSON/isi tidak valid, atau tak terbaca selain
    "tidak ada"): riwayat kegagalan push tidak diketahui, jadi pemulihannya konservatif. Status
    tetap `down` ("detak status rusak saat start; menunggu satu push sukses ke perangkat") sampai
    **satu push benar-benar diterima perangkat**; siklus poll yang sukses saja tidak cukup. Tanda
    ini ikut tersimpan di detak (`menungguPushSukses`), jadi restart tidak menghapusnya. Bila
    tidak ada approval baru, status tetap down sampai ada; untuk memastikan lebih cepat, buat
    approval uji di Cairn. File detak yang **tidak ada** = jalan pertama, bukan rusak.
  - Di `/ledger`, jam layar diperbarui segera saat app kembali terlihat atau fokus, jadi status
    yang basi setelah HP bangun tidak sempat tampil "aktif".

| Variabel | Bawaan | Keterangan |
|---|---|---|
| `CAIRN_TOKEN_WATCH` | (wajib) | Token peran **agent** Cairn yang sudah ada. Kosong, bukan ASCII ≥ 32, atau sama dengan token owner → pemantau nonaktif (status down) |
| `CAIRN_URL` | (wajib) | Sama dengan proxy, tetapi pemantau hanya menerima loopback (`127.0.0.1`, `localhost`, `[::1]`) |
| `CAIRN_PUSH_POLL_SECONDS` | 30 | 10–600 |
| `CAIRN_PUSH_REMINDER_HOURS` | 4 | 0–168, 0 = pengingat mati |
| `CAIRN_PUSH_REMINDER_MAX` | 3 | 0–20 |
| `CAIRN_PUSH_QUIET_HOURS` | `22:00-07:00` | WIB, `HH:MM-HH:MM` atau `off` |
| `CAIRN_PUSH_RATE_MAX` / `CAIRN_PUSH_RATE_WINDOW_MINUTES` | 6 / 15 | |
| `CAIRN_PUSH_BATCH_MAX` | 3 | |

Nilai yang salah ketik membuat pemantau nonaktif (fail-closed), tidak diganti bawaan diam-diam.

## Uji

```sh
npx vitest run src/lib/ledger src/components/ledger src/lib/ledger-push src/lib/push
# Skrip deploy terhadap repo dummy + server Next palsu di :3940–3949 (HC_TEST_PORT_BASE untuk
# geser; shim systemctl/journalctl/mv/git/curl di PATH; tidak menyentuh systemd atau port
# produksi): jalur normal, SIGKILL di setiap titik + recover, kegagalan tiap langkah, slot rusak,
# lock, cgroup, laporan tak tertulis/disk penuh, build-dir dibangun ulang/dihapus sebelum recover,
# git ENOSPC saat pengembalian, journal rusak, recover --forward; sapuan SIGKILL di jendela tukar ×
# build-dir dihapus/.next/node_modules dibangun ulang (setiap kegagalan wajib mencetak JALAN PULIH
# yang lalu diikuti sampai live valid, termasuk menjalankan langkah manual C yang tercetak), sidik
# node_modules "-", index.lock + proses git di repo lain/di repo live, slot dan journal v=2 format
# produksi. Jangan jalankan sebagai root; TMPDIR di disk (bukan tmpfs), mis.:
#   TMPDIR=/var/tmp/hc-uji HC_TEST_PORT_BASE=4160 setpriv --reuid=65534 --regid=65534 --clear-groups \
#     node node_modules/vitest/vitest.mjs run scripts/__tests__/   # dari salinan milik nobody
TMPDIR=/var/tmp/hc-uji npx vitest run scripts/__tests__/deploy-swap.test.ts
# Uji beban lock dengan proses sungguhan (lambat dengan beban penuh):
# termasuk reproduksi ABA (proses macet antara baca dan buat generasi; varian release dan kill)
LOCK_STRESS_REPEATS=300 npx vitest run src/lib/ledger-push/__tests__/lock.test.ts -t "proses Node sungguhan|ABA"
# E2E ke Cairn LOKAL (bukan :7420), lihat kepala file cairn-e2e.test.ts dan push-e2e.test.ts
# E2E versi approval (MENULIS data: hanya untuk Cairn lokal hasil cairn-seed.sh; tambahkan
# CAIRN_E2E_WAJIB_VERSI=1 bila Cairn dijalankan dengan CAIRN_DECIDE_WAJIB_VERSI=1):
CAIRN_E2E_URL=http://127.0.0.1:7421 CAIRN_E2E_TOKEN_OWNER=$CAIRN_TOKEN_OWNER \
  CAIRN_E2E_TOKEN_AGENT=$CAIRN_TOKEN_AGENT \
  npx vitest run src/lib/ledger/__tests__/cairn-versi-e2e.test.ts
```

**Versi Node.** CI menjalankan lint, typecheck, dan tes di **Node 22 dan 26** (matrix di
`.github/workflows/ci.yml`), sesuai VPS: salinan build (`npm ci`, `npm test`, `npm run build`)
memakai Node 22 (minimal **22.12**, syarat vitest 5 / vite 8; `hc-build` menjalankan `npm test` di host build), sedangkan service produksi berjalan di Node 26. Node 20 tidak lagi
dipakai di mana pun. Bila salah satu versi produksi berganti, ganti matrix-nya juga. Tes lock dengan
proses sungguhan tetap mengompilasi `lock.ts` ke JavaScript biasa dengan esbuild (devDependency
eksplisit; vite 8 / vitest 5 tidak lagi membawanya), bukan `--experimental-strip-types`, supaya tidak bergantung pada perilaku TypeScript
bawaan Node yang berbeda antarversi. Memeriksa versi lain secara lokal:
`npx -p node@26 -- node node_modules/vitest/vitest.mjs run`.

Uji mencakup kartu, JWT (valid, kedaluwarsa, toleransi, aud/iss/kid salah, `none`/HS256, timeout
dan tak terjangkaunya JWKS), allowlist email (kosong atau tidak valid → 503, di luar daftar → 403,
service token → 403, header email palsu diabaikan, email mentah dengan simbol Kelvin, BOM, NBSP,
spasi, newline, zero-width, İ/ı, fullwidth, Kiril, combining → 403, `email_verified` selain `true` / `"true"` / tidak ada → 403),
header JWT ganda dan prefix `Bearer` → 401, bypass dev (matriks `NODE_ENV` ×
`LEDGER_DEV_BYPASS` × `CAIRN_URL`, termasuk :7420 dan :07420, plus penolakan bila
`CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` / `LEDGER_OWNER_EMAILS` ter-set, termasuk nilai kosong,
dengan `CAIRN_URL` :7421 dan `[::1]:7421`), `CAIRN_URL` wajib, route (allowlist, 401/403/503, kegagalan sebagian, timeout,
keputusan termasuk replay hanya untuk actor yang sama/409 dengan nama pemutus/catatan wajib/anti-CSRF),
Origin asing → 403, batas body 16 KB (header dan stream), ID project tidak valid, state basi,
pending/antrean, kartu (blok Cairn vs "ditulis agent"), `versi` (diteruskan, validasi bentuk,
field lain dibuang, kartu tanpa `versi` tidak mengirim field, 409 `versi_basi` / `digantikan` /
`bukan_waiting` tanpa retry dan memuat ulang, replay dengan versi lama, label + tombol nonaktif
untuk kartu yang digantikan), kartu Seneschal (fixture = keluaran asli `kartuSpec`/`kartuKontrak`/
`kartuSensitif` daemon: render per jenis, snapshot anak + status warisan, mutasi bentuk → "tidak
dikenal" tanpa Setuju, tautan compare palsu, kunci jenis lain, `dibuat_peran`), escape (bidi U+202E,
ZWJ, ZWSP, U+2028/2029, `\n`, judul sangat panjang) di kartu, pending, dan antrean, kebocoran host/URL internal, pengaman URL `scripts/cairn-seed.sh`
(`:07420`, userinfo, dsb.), dan kebocoran token (respons, header, log, serta impor modul server dari
kode client).
