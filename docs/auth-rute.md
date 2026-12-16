# Autentikasi per rute (milestone MG)

Sebelum MG, `/api/gw/*` hanya dilindungi di edge (Cloudflare Access + nginx `auth_request`).
PWA listen di `127.0.0.1:3900` dan berjalan sebagai root, jadi user lokal mana pun di host bisa
memanggil `/api/gw/*` langsung dan memerintah Hermes (seneschal `docs/fase-3-orkestrator.md`
§10.3 B4, T5). MG memindahkan verifikasi ke **aplikasi**.

## Mekanisme

- [`src/middleware.ts`](../src/middleware.ts) berjalan untuk **setiap** path (tanpa `matcher`,
  runtime Node.js) dan memanggil [`src/lib/access/guard.ts`](../src/lib/access/guard.ts).
- Kebijakan path ada di [`src/lib/access/policy.ts`](../src/lib/access/policy.ts). **Default-deny:**
  path yang tidak ada di daftar pengecualian wajib **CF Access**. Pengecualian dicocokkan
  **persis**; variasi (`/api/gw/health/`, huruf besar, `..`, `%2e`, sub-path) jatuh ke CF Access.
- **CF Access** = `verifyCfAccess` dari [`src/lib/ledger/cf-access.ts`](../src/lib/ledger/cf-access.ts)
  (modul dan env yang sama dengan `/api/ledger`, lihat [`ledger.md`](ledger.md)): header
  `Cf-Access-Jwt-Assertion`, RS256 saja, JWKS `https://<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`,
  `iss`, `aud` = `CF_ACCESS_AUD`, `exp`/`iat` wajib (toleransi 30 dtk), klaim `email` ∈
  `LEDGER_OWNER_EMAILS`.
- Asal permintaan tidak dipercaya: loopback, `X-Forwarded-For`, `Cf-Access-Authenticated-User-Email`
  tidak berpengaruh. Hanya JWT yang terverifikasi.
- Guard hanya membaca header. SSE (`/api/gw/stream`, `/api/gw/stream/speak/[id]`)
  diverifikasi di awal permintaan lalu diteruskan apa adanya.
- Next menyalin body POST untuk middleware; di atas `experimental.proxyClientMaxBodySize`
  body terpotong. Batasnya dinaikkan ke 32 MB di `next.config.ts` (upload terbesar
  `/api/gw/attach` ≤ 25 MB).
- **Setelah guard lolos**, middleware membaca salinan body sampai habis
  (`src/lib/access/body-middleware.ts`). Next 15.5.29 memanggil `finalize()` body tanpa `await`
  (Next 16.x meng-`await`-nya, jadi balapan itu hilang; di Next 16 langkah ini hanya berguna untuk
  pemeriksaan 413/400 di bawah, bukan untuk menyelamatkan upload); di 15.5 tanpa langkah ini, body yang belum selesai diunggah saat middleware kembali membuat handler
  gagal **500** `TypeError: Response body object should not be disturbed or locked` (upload
  gambar/audio dari HP; soal waktu, bukan ukuran). Permintaan yang ditolak guard tidak dibaca body-nya
  oleh kode kita; di Next 15 ditolak seketika, tetapi **di Next 16 jawaban 401/403/503/413 baru
  dikirim setelah klien selesai mengirim seluruh body** (`finalize()` di-await; terukur: 401 setelah
  1 MB penuh, 503 setelah 40 MB penuh pada server hasil build). Di produksi ini ditahan di nginx
  (**syarat yang harus diverifikasi manual**: `proxy_request_buffering` aktif/bawaan, tidak `off`, dan
  batas `client_max_body_size`; `scripts/nginx-pwa.py` hanya memeriksa `client_max_body_size`, bukan
  `proxy_request_buffering`); yang terpapar hanya loopback `:3900`
  (user lokal host). Body > 32 MB → 413 dari middleware (Content-Length, atau salinan mendekati batas bila
  chunked); Content-Length ≠ body yang diterima → 400. GET/HEAD tidak terpengaruh.

| Hasil | Status | Body `/api/*` |
|---|---|---|
| Header hilang, token tidak valid (aud/iss salah, kedaluwarsa, `alg` none/HS256, `kid` tak dikenal, tanda tangan salah) | 401 | `{ ok: false, reason, error: { kind: "access", pesan } }` |
| JWT sah, email di luar allowlist atau tanpa email (service token) | 403 | sama, `kind: "access"` |
| `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` / `LEDGER_OWNER_EMAILS` kosong/tidak valid, JWKS tak terjangkau | 503 | sama, `kind: "access-config"` |

Path selain `/api/*` mendapat status yang sama dengan body `text/plain`; service worker menyajikan
halaman "Sesi login habis — muat ulang untuk masuk lagi" untuk navigasi 401 (tidak pernah dari cache
dan tidak disimpan). Klien ([`src/lib/auth/sesi-akses.ts`](../src/lib/auth/sesi-akses.ts), dipakai
klien gateway, ledger, t3, dan `onerror` SSE) menganggap **sesi Access habis** hanya bila: redirect ke
`*.cloudflareaccess.com` / `opaqueredirect`, 401 polos edge, atau 401 JSON `error.kind: "access"`.
401 JSON kind lain, 403 (allowlist), dan 5xx tetap galat biasa. Bila `fetch`/EventSource gagal tanpa
status (redirect lintas-origin ke login gagal CORS, tampak seperti luring), satu probe
`redirect: "manual"` ke `/api/build-id` membedakan sesi habis dari benar-benar luring. Sesi habis →
overlay "Sesi login habis — muat ulang untuk masuk lagi" dengan tombol navigasi penuh ke `/` (edge
Access lalu menampilkan login), bukan "gateway unreachable" / sesi demo.

**Bypass dev** memakai aturan `/api/ledger` (`LEDGER_DEV_BYPASS=1` + `NODE_ENV=development`,
ditolak bila env CF/allowlist ter-set atau `CAIRN_URL` kosong/berport 7420), **ditambah** (MG-2 S1):
untuk path **selain `/api/ledger/`** bypass ditolak 503 bila `GATEWAY_TOKEN` ter-set (nilai apa pun,
termasuk kosong) atau proses berjalan sebagai **root**. Alasannya, penjaga `CAIRN_URL` hanya melindungi
Cairn, sedangkan `/api/gw/*` dan halaman SSR memerintah/membaca Hermes dan `/api/artifact`/`/api/vault`
membaca/menulis berkas host. Dev server di VPS dengan bypass + token gateway produksi tidak boleh
membuka jalan bagi user lokal (seneschal B4).

Akibatnya:
- `next dev` tanpa bypass menjawab 503 untuk semua halaman dan API.
- Dev lokal dengan data mock: `LEDGER_DEV_BYPASS=1`, `NODE_ENV=development`, `CAIRN_URL` ke Cairn dev,
  **tanpa** `GATEWAY_TOKEN`, bukan root.
- Dev yang butuh gateway sungguhan: pakai JWT Access (lihat `scripts/smoke-m3.sh`, `CF_JWT`), bukan
  bypass.

`scripts/smoke-m3.sh` membaca JWT dari env `CF_JWT` (nilai cookie `CF_Authorization`, atau
`cloudflared access token -app=<url PWA>`). Isi dengan `read -rs CF_JWT; export CF_JWT`, **jangan**
`CF_JWT=<jwt> scripts/smoke-m3.sh` (JWT masuk riwayat shell). JWT dikirim sebagai
`Cf-Access-Jwt-Assertion` (plus cookie `CF_Authorization` untuk base https lewat edge) lewat berkas
header mode 600, tidak lewat argv. base-url `http://` hanya diterima ke loopback (127.0.0.1,
localhost, [::1]); selain itu wajib `https://`. Skrip tidak membaca `.env.local` dan tidak butuh
`GATEWAY_TOKEN`. `--akses` hanya membuktikan autentikasi (health + `GET /api/gw/sessions` = 200)
tanpa membuat sesi atau mengirim pesan. Tanpa `CF_JWT` skrip berhenti dengan petunjuk saat
`/api/gw/sessions` menjawab 401/403/503.

## Tabel rute `src/app/api`

Kategori: **CF Access** (JWT + allowlist di middleware), **Bearer widget** dan **Bearer link T3**
(masing-masing token sendiri di handler, middleware tidak memeriksa JWT), **Publik** (tanpa autentikasi aplikasi). Tabel ini diuji
[`src/lib/access/__tests__/guard.test.ts`](../src/lib/access/__tests__/guard.test.ts): rute baru
tanpa baris di tes dan di sini membuat tes gagal (di runtime tetap jatuh ke CF Access).

| Rute | Akses | Alasan |
|---|---|---|
| `/api/artifact` | CF Access | Membaca berkas dari disk host sebagai root |
| `/api/build-id` | CF Access | Dipakai PWA (cek versi baru) lewat edge yang selalu membawa JWT; tidak perlu pengecualian |
| `/api/gw/attach` | CF Access | Upload gambar ke sesi Hermes |
| `/api/gw/audio/speak` | CF Access | TTS lewat gateway Hermes |
| `/api/gw/audio/speak-stream` | CF Access | Membuka relay TTS streaming |
| `/api/gw/audio/speak-stream/[id]/done` | CF Access | Kendali relay TTS |
| `/api/gw/audio/speak-stream/[id]/stop` | CF Access | Kendali relay TTS |
| `/api/gw/audio/speak-stream/[id]/text` | CF Access | Mengirim teks ke relay TTS |
| `/api/gw/audio/summarize` | CF Access | Memanggil LLM ringkasan |
| `/api/gw/audio/transcribe` | CF Access | STT lewat gateway Hermes |
| `/api/gw/audio/transcribe-local` | CF Access | STT lokal |
| `/api/gw/chat` | CF Access | Perintah ke Hermes (inti B4) |
| `/api/gw/control` | CF Access | Approval/kendali sesi Hermes |
| `/api/gw/health` | Publik | Probe `scripts/deploy-swap.sh` dari loopback tanpa JWT (`restart_verify`, ekor laporan `ledgerPush`, juga saat rollback/recover ke build lama). Hanya GET baca: `ok`, `hasToken`, `version`, `reason`, `ledgerPush` ok/down; tidak ada perintah atau data sesi |
| `/api/gw/media` | CF Access | Membaca berkas media dari disk |
| `/api/gw/model/info` | CF Access | Data gateway |
| `/api/gw/model/options` | CF Access | Data gateway |
| `/api/gw/model/set` | CF Access | Mengubah model Hermes |
| `/api/gw/push/subscribe` | CF Access | Menyimpan langganan Web Push (dipanggil PWA, bukan push service) |
| `/api/gw/push/unsubscribe` | CF Access | Menghapus langganan Web Push |
| `/api/gw/push/vapid` | CF Access | Dipanggil PWA lewat edge; pengiriman push berjalan keluar dari server dan tidak memakai rute masuk |
| `/api/gw/search` | CF Access | Mencari isi sesi |
| `/api/gw/sessions` | CF Access | Daftar/buat sesi |
| `/api/gw/sessions/[id]` | CF Access | Ubah/hapus sesi |
| `/api/gw/sessions/[id]/messages` | CF Access | Transkrip sesi |
| `/api/gw/sessions/auto-title` | CF Access | Mengubah judul sesi |
| `/api/gw/stream` | CF Access | SSE event sesi (diverifikasi di awal, stream tidak disentuh) |
| `/api/gw/stream/speak/[id]` | CF Access | SSE relay TTS |
| `/api/gw/t3/status` | CF Access | Menjalankan `t3` (execFile) untuk status thread |
| `/api/gw/test-notify` | CF Access | Mengirim notifikasi uji |
| `/api/gw/widget` | CF Access | Data halaman `/widget` (bukan widget Android) |
| `/api/ledger/[...path]` | CF Access | Diverifikasi middleware **dan** handler ledger sendiri (modul sama, lihat `ledger.md`) |
| `/api/seneschal/arahan` | CF Access | Arahan baru ke perencana Seneschal: GET daftar (baca), POST `{teks, kunci}` wajib `Origin` = host + `Sec-Fetch-Site: same-origin` (R6). Lihat [`seneschal-pwa.md`](seneschal-pwa.md) |
| `/api/seneschal/kendali` | CF Access | Kendali daemon Seneschal (jeda/lanjut/reset harian/henti paksa); juga wajib `Origin` = host + `Sec-Fetch-Site: same-origin` (R6). Lihat [`seneschal-pwa.md`](seneschal-pwa.md) |
| `/api/seneschal/kuota` | CF Access | Kuota mingguan daemon Seneschal (v4): GET baca, POST `{ambang}` (atur ambang, kendali) wajib `Origin` = host + `Sec-Fetch-Site: same-origin` (R6) |
| `/api/seneschal/status` | CF Access | Status daemon Seneschal (baca) |
| `/api/seneschal/tugas` | CF Access | Daftar task/PR daemon Seneschal (baca) |
| `/api/t3/link` | Bearer link T3 | Dipanggil **agent Hermes dari loopback** setelah `t3 thread start`, dengan `Authorization: Bearer` yang dibandingkan konstan-waktu dengan berkas token 0600 **terpisah dari token widget** (`src/lib/t3/link-auth.ts`); bukan lewat Cloudflare Access. Diperiksa di handler **sebelum body dibaca**, gagal-tertutup (lihat bawah). Hanya menulis berkas link (`thread_id` divalidasi ketat, dibatasi `MAX_T3_LINKS` = 500 entri); tidak meneruskan perintah ke Hermes |
| `/api/vault` | CF Access | Menulis rahasia ke vault Hermes |
| `/api/widget/action` | Bearer widget | Widget Android, `Authorization: Bearer` dibandingkan konstan-waktu dengan berkas token 0600 (`src/lib/widget/auth.ts`); bukan lewat Cloudflare Access |
| `/api/widget/events` | Bearer widget | Sama (SSE) |
| `/api/widget/summary` | Bearer widget | Sama |

### Path non-API

| Path | Akses | Alasan |
|---|---|---|
| Halaman (`/`, `/s/[id]`, `/ledger`, `/widget`, dll.) | CF Access | `/s/[id]` me-render transkrip di server; default-deny |
| `/maintenance` | Publik | HTML statis tanpa data, di-precache SW untuk tampilan saat origin 5xx |
| `/manifest.webmanifest`, `/sw.js`, `/favicon.ico`, `/icons/<berkas>.png/.svg/.ico` | Publik | Aset statis `public/` untuk instal PWA dan service worker; tanpa data |
| `/_next/static/**` (nama aman, tanpa `..`/`%`) | Publik | Aset build berhash; juga probe deploy `_buildManifest.js` |
| Lainnya (`/_next/image`, path tak dikenal) | CF Access | Default-deny |

### `/api/t3/link`: bearer token

Melindunginya dengan CF Access mematahkan pendaftaran link T3 oleh agent Hermes (tidak punya JWT),
sedangkan membiarkannya publik membuat proses lokal mana pun yang menjangkau port loopback bisa
menulis/menimpa link sesi→thread. Karena itu rute ini memakai bearer token berkas sendiri.

- **Berkas token:** `<HERMES_HOME>/vault/t3-link-token` (di T5: `/var/lib/hermes-pwa/vault/t3-link-token`);
  `T3_LINK_TOKEN_FILE` menimpanya. Dibaca per permintaan, jadi rotasi = tulis ulang berkas, tanpa restart.
  **Bukan** `pwa-widget-token`: bocornya satu token tidak membuka rute lain.
- **Izin yang diharapkan:** mode `0600`, pemilik = user layanan PWA (yang menjalankan service dan membuat
  berkas), dibaca root/Hermes. Hermes (root) bisa membaca berkas 0600 milik user lain.
- **Gagal-tertutup, tanpa fallback ke publik:** berkas tidak ada, kosong, atau tak terbaca → `503`
  (`token_unavailable`); header `Authorization` tidak ada/bukan `Bearer`/tidak cocok → `401`.
  Token kosong tidak pernah lolos. Pemeriksaan terjadi sebelum body dibaca.
- **Membuat atau merotasi token** (oleh user layanan PWA). Tulis ke berkas sementara di direktori yang
  sama (0600, pemilik benar), lalu `mv` atomik; jangan `> berkas` langsung, karena itu sempat
  mengosongkan berkas dan permintaan yang masuk saat itu ditolak:

  ```sh
  umask 077
  d="$HERMES_HOME/vault"
  t=$(mktemp "$d/.t3-link-token.XXXXXX")        # 0600, direktori sama → mv tetap atomik
  head -c 32 /dev/urandom | base64 | tr -d '\n=' > "$t"
  mv -f -- "$t" "$d/t3-link-token"
  ```

- **Contoh pemanggilan** (skill Hermes, dari host). **Jangan** menaruh token di argumen perintah
  (`-H "Authorization: Bearer $(cat …)"`): argv proses terbaca user lokal lewat `ps` atau
  `/proc/<pid>/cmdline` (`/proc` di host tidak memakai `hidepid`). Beri curl header lewat stdin:

  ```sh
  printf 'header = "Authorization: Bearer %s"\n' "$(cat <berkas token>)" \
    | curl -s -K - -X POST -H 'content-type: application/json' \
        -d '{"session_id":"<id sesi>","thread_id":"<uuid thread T3>"}' \
        http://127.0.0.1:3900/api/t3/link
  ```

  `printf` di sini harus builtin shell (bash/dash/sh: ya; jangan `env printf` atau `/usr/bin/printf`,
  yang menjalankan biner terpisah dengan token di argv-nya): token hanya ada di pipe dan memori
  shell, tidak pernah menjadi argv proses mana pun. `cat <berkas token>` hanya memuat path berkas di
  argv, bukan isinya. `-K -` membuat curl membaca konfigurasi dari stdin, jadi body dikirim lewat `-d`
  (bukan stdin). Alternatif (curl ≥ 7.55): simpan baris `Authorization: Bearer <token>` ke berkas
  header 0600 milik root (dibuat dengan `umask 077` lewat pola berkas sementara + `mv` di atas),
  lalu `curl -H @<berkas header> …`.

**Urutan deploy:** (1) buat berkas token, (2) perbarui skill Hermes pemanggil agar mengirim header
tersebut, (3) baru deploy PWA. Tanpa token pendaftaran link gagal tertutup (401/503); link yang sudah
tersimpan tidak terpengaruh.

## Deploy dan operasi

Alur deploy rutin: [`deploy-rutin.md`](deploy-rutin.md). Ringkasan konfigurasi autentikasi:

**Env wajib** di env service PWA (`EnvironmentFile=` `hermes-pwa`; sama dengan ledger, lihat
[`ledger.md`](ledger.md) "Deploy"):

| Variabel | Isi |
|---|---|
| `CF_ACCESS_TEAM_DOMAIN` | Domain tim, mis. `tim.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | AUD tag aplikasi Access yang menaungi **seluruh** hostname PWA, bukan aplikasi per path (`/ledger` saja). JWT dari aplikasi lain → 401 di semua path |
| `LEDGER_OWNER_EMAILS` | Allowlist email pemilik (dipisah koma), kini berlaku untuk seluruh PWA |

**Jangan ada** `NODE_ENV` maupun `LEDGER_DEV_BYPASS` di env produksi (EnvironmentFile,
`Environment=` unit, `.env*` direktori live, env proses).

**Jaringan dan proxy:**
- Egress HTTPS dari host ke `https://<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs` (JWKS; timeout
  5 dtk, cache jose 10 menit, refetch saat `kid` tak dikenal).
- nginx meneruskan header `Cf-Access-Jwt-Assertion` ke `127.0.0.1:3900` di **semua** location PWA,
  termasuk location SSE tanpa buffering. Jangan `proxy_set_header Cf-Access-Jwt-Assertion …`
  (mengosongkan atau menimpanya) dan jangan `proxy_pass_request_headers off`. Keamanan tidak
  bergantung pada nginx menyaring header: aplikasi memverifikasi tanda tangan, `aud`, `iss`, dan
  `exp` JWT, jadi header palsu dari klien ditolak 401.
- Pemeriksa [`scripts/nginx-pwa.py`](../scripts/nginx-pwa.py) menilai kedua syarat ini dari
  `nginx -T` dengan `include`/`upstream` di-resolve dan semantik pewarisan nginx (jalankan sebelum deploy dan setelah mengubah nginx).
- nginx `client_max_body_size` 26–32m, ditulis eksplisit di blok server PWA. Middleware membuat
  Next membuffer body POST (batas `proxyClientMaxBodySize` 32 MB) **sebelum** autentikasi, jadi
  batas nginx adalah pembatas pertama untuk body besar dari luar.

**Pemantauan** (journal service `hermes-pwa`):
- `[akses] ditolak (503)`: konfigurasi CF/allowlist hilang, atau JWKS tidak tersedia. Kegagalan
  JWKS mana pun (tak terjangkau, timeout, HTTP bukan 200, isi bukan JWKS sah) dipetakan ke **503**,
  bukan 401 (`jwksTakTersedia` di `cf-access.ts`), sehingga PWA tidak menampilkan overlay login
  berulang dan alarm 503 menyala. Setelah cache kunci habis (± 10 menit) **seluruh PWA 503** kecuali
  path publik. Cek dari host:
  `curl -sI https://<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs` (harus `HTTP/2 200`).
- **Lonjakan `[akses] ditolak (401)`** untuk path yang biasa dipakai pemilik (`/`, `/api/gw/*`) dari
  edge: tanda AUD/tim salah, aplikasi Access berganti, atau nginx tidak meneruskan header. 401
  sesekali wajar (sesi Access kedaluwarsa, probe tanpa JWT dari host).
- `[akses] ditolak (403)`: JWT sah tetapi email di luar `LEDGER_OWNER_EMAILS`.

**Cek pasca-deploy** dari host (`<dir live>` = `/opt/hermes-client`):

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3900/api/gw/sessions    # 401 (503 = env CF salah → rollback)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3900/api/gw/health      # 200
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:3900/_next/static/$(cat /opt/hermes-client/.next/BUILD_ID)/_buildManifest.js"   # 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3900/api/widget/summary  # 401 dari handler bearer (bukan 503)
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' http://127.0.0.1:3900/api/t3/link   # 401 (bearer wajib; 503 = berkas token belum ada)
```

Lalu **cek positif dengan JWT** sebelum uji HP, agar AUD/allowlist salah ketahuan sebagai
401/403 di host, bukan di HP. Proses tanpa TTY memakai JWT dari berkas root 0600; operator manusia
boleh menempel lewat `read -rs` (tidak masuk riwayat shell):

```sh
read -rs CF_JWT; export CF_JWT
/opt/hermes-client/scripts/smoke-m3.sh --akses http://127.0.0.1:3900        # harus "AKSES OK"
/opt/hermes-client/scripts/smoke-m3.sh --akses https://<host PWA>           # lewat Cloudflare + nginx
unset CF_JWT
```

Lalu uji HP: buka PWA (sesi, chat streaming), `/ledger`, widget Android, dan notifikasi.
