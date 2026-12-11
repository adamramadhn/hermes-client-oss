# T5: PWA dan build hermes-client tanpa root

Milestone T5 (seneschal `docs/fase-3-orkestrator.md` §10.3 T5; A1–A3), prasyarat M7 dan MP/A1.
Hasil: backend PWA berjalan sebagai user sistem `hermes-pwa`, build berjalan sebagai `hermes-build`,
dan root hanya menjalankan dua skrip kecil milik root yang **tidak pernah menjalankan kode repo**.
Alur deploy rutin: [`deploy-rutin.md`](deploy-rutin.md).

## 1. Keadaan sebelum T5

Sebelum T5, PWA berjalan sebagai root: unit user root menjalankan `next start`, env dimuat dari berkas
root dan dari `.env.local` di direktori aplikasi, dan deploy (clone, `npm ci`, lint, typecheck, tes,
build, lalu `deploy-swap.sh` dari build-dir itu sendiri) seluruhnya dijalankan root. Akibatnya (Y5):
kode `src/` dan dependensinya berjalan **dan** di-build sebagai root, serta `/api/artifact` bisa membaca
berkas apa pun di host, termasuk berkas env layanan lain (ekstensi `.env` tidak di-denylist; isinya
teks). Bagian berikut menjelaskan desain pengganti: PWA sebagai user tetap tanpa kapabilitas, build di
unit terpisah tanpa rahasia, dan root hanya menjalankan dua skrip kecil.

## 2. Desain

### User

`deploy/sysusers.d/hermes-client.conf`: `hermes-pwa` dan `hermes-build`, user sistem tetap (bukan
`DynamicUser`, karena uid `hermes-pwa` = `uidPwa` daemon dan grup pribadinya = grup socket A2), shell
`nologin`, tanpa keanggotaan silang (bukan `seneschal`, bukan `seneschal-agent*`, bukan satu sama lain).

### Aplikasi (T5a #14 + susulan review di PR ini)

- **Satu sumber vault**: semua pembaca/penulis vault (push subs, state/status/lock pemantau, link T3,
  token widget, `/api/vault`) lewat `vaultDir()` (`src/lib/vault/paths.ts`). `HERMES_HOME` kosong =
  bawaan `/root/.hermes`; tidak absolut, ber-NUL, atau bersegmen `..` → melempar: pemantau/status push
  "nonaktif: HERMES_HOME tidak sah", token widget `null`, viewer artifact 403. Path dihitung per
  panggilan, jadi import modul tidak pernah meledak.
- **Link T3** ditulis atomik dan tahan crash (tmp `O_EXCL` 0600 → fsync → rename → fsync direktori);
  direktori vault dipaksa 0700 walau sudah ada; target berupa symlink diganti, bukan diikuti.
- **Viewer artifact** (`src/lib/artifact/read.ts`): cek awal → `open(O_RDONLY|O_NOFOLLOW|O_NONBLOCK)` →
  `realpath(/proc/self/fd/N)` → penjaga + denylist dijalankan ulang pada path itu → `fstat` (hardlink
  `nlink > 1` = 403) + baca dari handle yang sama (≤ 2 MB). Pertukaran direktori/berkas di jendela antara cek dan buka tidak bisa lagi
  membuat berkas vault terbaca (uji race deterministik lewat hook).
- **Bawaan tetap tata letak lama**: deploy MG/ML/T5a di bawah unit root lama tidak memakai env baru;
  semua jalur non-root dipilih lewat `Environment=` unit baru (`HERMES_HOME`, `T3_STATUS=off`,
  `HERMES_MEDIA_ROOT`).

### Unit PWA: `deploy/systemd/hermes-client.service`

Unit **sistem** bernama `hermes-client` (bukan `hermes-pwa`, supaya tidak tertukar dengan unit user
root lama selama masa transisi/rollback). cgroup = `/system.slice/hermes-client.service` = `cgroupPwa`
A3. `ExecStart` = Node langsung ke `next start -p 3900 -H 127.0.0.1` (tanpa npm: npm membaca `.npmrc`,
menulis log di `HOME`, dan menambah proses di antara systemd dan server).

| Pengerasan | Nilai | Catatan |
|---|---|---|
| Identitas | `User=/Group=hermes-pwa`, `CapabilityBoundingSet=` kosong, `AmbientCapabilities=` kosong, `NoNewPrivileges`, `RestrictSUIDSGID` | port 3900 > 1024 |
| Berkas | `ProtectSystem=strict`, tanpa `ReadWritePaths`; satu-satunya tempat tulis `StateDirectory=hermes-pwa` (0700) | `HERMES_HOME=/var/lib/hermes-pwa` |
| `/opt` | `TemporaryFileSystem=/opt:ro` + bind read-only `/opt/hermes-client`, `/opt/node-26`, dan media `…/native-inputs:/opt/hermes-media` | aplikasi lain, build-dir, slot rollback tak terlihat; titik mount dibuat systemd di tmpfs (0755) |
| `/root`, `/home`, `/run/user` | `ProtectHome=tmpfs`, tanpa bind apa pun di bawahnya | kosong dan tertutup: tmpfs `/root` mode 0700 milik root tidak bisa ditraverse `hermes-pwa`, jadi bind media ditaruh di `/opt` (diamati di produksi: bind di bawah `/root` → Permission denied) |
| Lainnya | `PrivateTmp`, `PrivateDevices`, `PrivateIPC`, `ProtectProc=invisible`, `ProtectKernel{Tunables,Modules,Logs}`, `ProtectControlGroups`, `ProtectClock`, `ProtectHostname`, `LockPersonality`, `RestrictRealtime`, `RestrictNamespaces`, `RemoveIPC`, `SystemCallFilter=@system-service` (`EPERM`), `SystemCallArchitectures=native`, `UMask=0077`, `LimitCORE=0` | setara L2 seneschal |
| Jaringan | `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`, `IPAddressDeny=link-local multicast` | `AF_UNIX` untuk socket daemon (M6); `AF_NETLINK` untuk `getifaddrs`/`AI_ADDRCONFIG` seperti seneschal-egress |
| Tak terjangkau | `/etc/hermes-client`, `/etc/{cairn,seneschal,seneschal-sesi,credstore*,letsencrypt,ssh,sudoers.d}`, `/var/lib/{hermes-build,hermes-client,cairn,seneschal}`, `/var/cache/hermes-build`, `/var/spool/seneschal`, `/var/log/seneschal`, `/srv` | daftar tolak (awalan `-`) |
| Sumber daya | `MemoryHigh=1G`, `MemoryMax=1536M`, `TasksMax=256` | cek `MemoryCurrent` unit lama saat migrasi (K8) |

Sengaja **tidak** dipakai: `MemoryDenyWriteExecute` (JIT V8), `ProcSubset=pid` (menyembunyikan
`/proc/cpuinfo`; `os.cpus()` jadi kosong), `PrivateNetwork` (PWA butuh gateway/Cairn loopback dan
internet), `IPAddressDeny` jaringan privat untuk PWA (upstream `LLM_SUMMARY_BASE_URL`/`WHISPER_LOCAL_URL`
belum diketahui; K7), `DynamicUser`.

**Socket A2 (MP/M6).** `connect()` ke socket unix tidak ditolak mount read-only (pemeriksaan EROFS
kernel hanya untuk berkas/direktori/symlink), dan `/run` tidak di-`Inaccessible`, jadi
`/run/seneschal/pwa/pwa.sock` (2750 `seneschal:hermes-pwa`) terjangkau tanpa `ReadWritePaths`. Dicek
ulang saat M6.

### Rahasia: `EnvironmentFile=` milik root 0600

Pilihan: `EnvironmentFile=/etc/hermes-client/env`, `root:root 0600` (direktori 0700). Berkasnya dibaca
PID 1 sebelum hak dijatuhkan, jadi proses PWA **tidak bisa membaca berkas itu sama sekali**; nilainya
hanya ada di env proses, seperti sekarang (Cairn memakai pola yang sama).

- `LoadCredential=` ditolak: Next hanya membaca `process.env`, jadi butuh pembungkus atau perubahan di
  setiap konsumen; lebih penting, berkas di `/run/credentials/<unit>/` **terbaca uid unit**, dan
  `/api/artifact` membaca path apa pun yang terbaca uid itu (nama `env`/token tanpa ekstensi lolos
  sniff teks). T5a menambah `/run/credentials/` ke penjaga path nyata sebagai jaga-jaga saja.
- `root:hermes-pwa 0640` ditolak dengan alasan sama: berkas bisa dibaca lewat viewer.
- `/proc/self/environ` berisi byte NUL → viewer menolaknya sebagai biner, dan T5a menolak `/proc/`.
- `.env.local` di direktori live **dihapus** saat migrasi (isinya digabung ke `/etc/hermes-client/env`):
  Next memuat `.env*` dari cwd; berkas root 0600 di sana hanya memicu galat baca.

### Build non-root: `deploy/systemd/hermes-client-build@.service` + `scripts/hc-build.sh`

```
root: git -C /var/lib/hermes-client/src.git fetch        (mirror milik root, kredensial root)
root: hc-siapkan.sh <rev>
        └─ systemctl start hermes-client-build@<rev>     (user hermes-build, oneshot)
              hc-build.sh: clone mirror → npm ci --ignore-scripts → lint → typecheck
                           → test --maxWorkers=2 → build → keluar/<rev>/{.next,node_modules,rev}
        └─ unit tidak aktif + pgrep -u hermes-build kosong (pohon beku)
        └─ rename keluar/<rev> → /opt/hermes-client.karantina/<rev> (root 0700)
        └─ periksa pohon → chown -R root:root, chmod go-w → periksa ulang
        └─ clone mirror (root) di /opt/hermes-client.incoming + rename .next/node_modules ke sana
root: deploy-swap.sh deploy /opt/hermes-client.incoming  (transaksi lama: journal, tukar, restart, bukti)
```

- `hermes-build` tidak punya rahasia: `/etc/hermes-client`, `/var/lib/hermes-pwa`, `/opt` (live,
  slot, karantina) tak terlihat; yang terbaca hanya mirror (`root:hermes-build 0750`). Skrip build dan
  unit milik root (`/usr/local/lib/hermes-client/`), jadi tidak bisa diubah user build.
- **`npm ci --ignore-scripts` (L6)**: hanya `esbuild` (postinstall memeriksa biner; paket platform
  `@esbuild/linux-*` sudah dipasang lewat optionalDependencies) dan `fsevents` (macOS) yang punya skrip
  install di lockfile. Diuji: `npm ci --ignore-scripts` + build webpack berhasil; build Turbopack
  gagal di sandbox agent baik dengan maupun tanpa skrip install (`npm rebuild` tidak mengubah hasil:
  sandbox memblokir koneksi loopback yang dipakai worker PostCSS Turbopack), jadi build Turbopack
  pertama di unit `hermes-build` adalah **tahap wajib migrasi sebelum cutover**. Skrip repo sendiri
  (`prebuild`/`postbuild` = `stamp-build.sh`) tetap jalan karena dipanggil `npm run build`.
- Jaringan build: npm registry dan Google Fonts (`next/font/google` saat build) butuh internet; tes dan
  worker Turbopack butuh loopback; jadi tanpa `PrivateNetwork`. Ditolak: link-local (metadata cloud),
  multicast, `10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `fc00::/7`.
- `TMPDIR` = `/var/lib/hermes-build/tmp` (bukan `/tmp` tmpfs). Batas: `MemoryMax=4G`, `TasksMax=1024`,
  `Nice=10`, `TimeoutStartSec=45min`, `KillMode=control-group` (tak ada proses tersisa).

### Langkah root minimal: `scripts/hc-siapkan.sh`

Invarian: root tidak menjalankan npm/node/next, tidak menjalankan git di direktori milik user lain
(config repo = eksekusi kode), dan tidak membaca pohon yang masih bisa diubah user build.

1. Rev 40 hex, ada di mirror milik root, dan leluhur `refs/heads/main` (kecuali `--bukan-main`).
2. Build lewat unit; gagal → berhenti (log di `journalctl -u hermes-client-build@<rev>`).
3. **Beku**: `ActiveState` unit `inactive`/`failed` dan `pgrep -u hermes-build` tidak menemukan proses
   (galat pgrep = gagal). Tanpa proses, tak ada fd terbuka yang bisa mengubah pohon; rename ke karantina
   root 0700 membuat proses baru pun tak bisa menjangkaunya.
4. **Periksa** (pohon beku): isi teratas tepat `.next`, `node_modules`, `rev`; hanya berkas biasa,
   direktori, symlink; semua milik `hermes-build` (milik lain = hardlink ke berkas orang lain); tanpa
   hardlink; tanpa setuid/setgid; symlink relatif yang tetap di dalam pohon (absolut atau keluar pohon =
   tolak); `BUILD_ID` sah; cap `.next/HC_SOURCE_REV` = rev = isi `rev`; `node_modules/.package-lock.json`.
5. `chown -R -h root:root`, `chmod -R u+rwX,go+rX,go-w`, periksa ulang (tak ada yang bukan root atau bisa
   ditulis grup/lainnya). `hermes-pwa` membaca sebagai "lainnya"; tak ada yang bisa menulis selain root.
6. Build-dir `/opt/hermes-client.incoming`: clone mirror oleh root, checkout rev, rename
   `.next`/`node_modules` ke dalamnya. Rename (bukan salin): karantina dan tujuan satu filesystem dengan
   live (dicek).

Satu lock dengan `deploy-swap.sh` (`/opt/hermes-client.prev.lock`).

- **Tujuan** (bawaan `/opt/hermes-client.incoming`, `--ke` untuk langkah manual C) wajib tepat
  `<induk live>/<nama live>.incoming` atau `…-pulih` setelah symlink diselesaikan, tidak beririsan
  (sama/induk/turunan) dengan live, slot, karantina, mirror, state build, atau `/`, dan bukan `src=`
  transaksi tertunda. Tujuan yang sudah ada hanya dihapus bila direktori asli milik root dengan penanda
  `.hc-siapkan` dari run sebelumnya. Semua dicek **sebelum** build dan diulang sebelum hapus.
- **Mirror** ditolak bila ada isi yang bukan milik root atau bisa ditulis grup/lainnya (clone lokal
  hermes-build tidak memverifikasi hash, jadi refs/objek yang bisa ditulis = build rev lain).

### `scripts/deploy-swap.sh`

Transaksi, journal, rollback slot `.prev`, dan pemulihan tidak berubah. Yang berubah:

- **unit service** dipilih sebelum apa pun ditukar: unit sistem `hermes-client` (setelah cutover) atau
  unit user root lama `hermes-pwa` (`systemctl --user`, sebelum cutover). Otomatis: yang aktif; lalu
  yang enabled; lalu satu-satunya yang ter-load bila sisi lain **eksplisit** `not-found`/`masked`
  (unit lama `static`/`linked` saat service mati, mis. rollback darurat; query yang gagal, mis. user
  manager root mati, tidak dianggap "tidak ada"); selain itu (dua-duanya ter-load dan ambigu) berhenti.
  **Rollback darurat selama masa transisi** (unit sistem sudah terpasang tetapi disabled, unit lama
  static dan mati) sengaja ambigu: jalankan dengan `HC_SYSTEMD_SCOPE=user`. `HC_SYSTEMD_SCOPE=system|user`
  memaksa; `HC_SERVICE` hanya berlaku bersamanya (tanpa itu ditolak). Unit terpilih wajib `LoadState=loaded`, jadi skrip dari `main` setelah #16
  tetap men-deploy MG/ML ke unit lama dengan benar (masa transisi: unit sistem terpasang tetapi
  tidak aktif → unit lama dipilih);
- `deploy` memeriksa build-dir **sebelum git pertama di dalamnya**: dirinya, `.git`, `.next`,
  `node_modules`, dan isinya harus milik uid skrip dan tidak bisa ditulis grup/lainnya (pesan: pakai
  `hc-siapkan.sh`). Config repo milik user lain (mis. `core.fsmonitor`) tidak pernah dibaca root;
- langkah manual C membangun ulang lewat `hc-siapkan.sh <rev-lama> --ke <live>-pulih` (tanpa npm root);
- dijalankan dari salinan milik root `/usr/local/lib/hermes-client/deploy-swap.sh`, bukan dari build-dir.

## 3. Keputusan untuk pemilik

| # | Keputusan | Default di PR ini |
|---|---|---|
| K1 | Nama: user `hermes-pwa`/`hermes-build`, unit sistem `hermes-client` (unit user lama bernama `hermes-pwa`) | seperti ini |
| K2 | Penemuan port gateway (`systemctl --user` + `ss`) tidak bisa dari `hermes-pwa`. Bila gateway restart di port lain, PWA putus sampai `GATEWAY_URL` diperbarui + restart | **pin port dashboard gateway** lewat konfigurasi gateway (tanpa itu gateway bind ke port acak) dan samakan `GATEWAY_URL=http://127.0.0.1:<port>`. Pilih port tetap di luar rentang ephemeral (tabrakan saat boot) dan di luar rentang port uji 3940–3949. Port `GATEWAY_URL` harus di-listen sebelum cutover |
| K3 | Gambar lampiran (`/api/gw/media`) butuh `<64hex>/` dan berkasnya di `native-inputs` terbaca `hermes-pwa` (unit melihatnya di `/opt/hermes-media`). Hermes (upstream, tidak di-patch) membuat dir `0700` dan berkas `0600`, jadi mask ACL `---`: ACL sekali jalan atau default ACL tidak cukup (terbukti di produksi) | unit root `hermes-media-acl.{path,timer,service}` menormalkan ACL terus-menerus: `.path` (`PathChanged=` store) + lintasan ulang 0/1/3 dtk + `.timer` 1 menit sebagai jaring pengaman + lintasan penuh harian. Gagal (selain ENOENT) → exit 1 dan penanda tidak maju; store/induk symlink → `AssertPathIsSymbolicLink=!` + cek FSROOT bind. `setfacl -P -m u:hermes-pwa:r-x` (dir) / `r--` (berkas ber-link tunggal) via `find -P`, mask dihitung ulang, symlink/hardlink tidak disentuh. Sandbox: root tanpa kapabilitas, `ProtectHome=tmpfs` + `BindPaths=-` store saja, `ProtectSystem=strict`, tanpa jaringan; membatasi symlink, tidak hardlink (berkas ber-link > 1 dilewati; TOCTOU-nya butuh penulis root = Hermes) |
| K4 | Viewer artifact kehilangan akses ke `/root`, `/home`, `/tmp` host, `/opt` lain (sebelumnya membaca semua, termasuk berkas env layanan lain) | terima (perbaikan keamanan); bila perlu, bind read-only direktori artifact Hermes tertentu via drop-in |
| K5 | Rahasia dari `/api/vault` kini mendarat di `/var/lib/hermes-pwa/vault/pwa-secrets/`, bukan `/root/.hermes/vault/pwa-secrets/` | cutover menyalin isi lama ke lokasi baru (rollback menyalin balik); Hermes (root) membaca lokasi baru |
| K6 | `/api/gw/t3/status` tak bisa membaca state T3 root → unit memasang `T3_STATUS=off`, status `unknown` (T3 juga pindah ke user `agent`, M0) | terima; jembatan baca-saja terpisah (`T3_BIN`/`T3_STATE_DB`) bila dibutuhkan |
| K7 | PWA boleh ke jaringan privat (10/8 dll.)? | belum ditolak (upstream belum diketahui); tambah `IPAddressDeny` setelah dicek |
| K8 | Batas memori PWA `MemoryMax=1536M` | sesuaikan dari `MemoryCurrent` unit lama |
| K9 | Deploy hanya rev leluhur `main` | ya; `--bukan-main` eksplisit |
| K10 | `hermes-build` boleh ke loopback host (tes, Turbopack) | ya, risiko sisa R1 |

## 4. Risiko sisa

- **R1 loopback dari build.** Kode build bisa menghubungi layanan loopback host. `127.0.0.1:3900/api/gw/*`
  PWA ditolak tanpa JWT sejak MG (#12); gateway dan Cairn butuh token. **Layanan loopback lain di host belum dinilai satu per satu**: yang tanpa autentikasi terjangkau kode build. Pemilik perlu mendaftar semua listener loopback host dan memutuskan sebelum cutover.
  Usulan default (a): nftables per uid `hermes-build` (`deploy/nft/hc-t5-build.nft`, unit persisten
  `hc-t5-nft.service`): tolak alamat milik host (`fib daddr type local`), jaringan privat, link-local/
  metadata; loopback hanya port uji 3940–3949 dan rentang ephemeral (worker Turbopack tak bisa dipatok
  portnya) dikurangi listener host di rentang itu, disegarkan sebelum setiap build. Penutup penuh: self-host font (lepas `next/font/google`) → tes+build di
  `PrivateNetwork`, `npm ci` di unit terpisah dengan `IPAddressDeny=localhost`.
- **R2 isi build = kode yang berjalan.** Root tidak bisa membuktikan `.next` dibuat dari sumber rev
  (build tidak reproducible); yang dijamin: rev yang dibangun dipilih root, build berjalan tanpa root dan
  tanpa rahasia, dan hasil tidak bisa diubah lagi oleh `hermes-build` setelah diperiksa. Kode yang
  di-merge tetap berjalan sebagai `hermes-pwa` dengan rahasia PWA (env), seperti dirancang.
- **R3 `hermes-pwa` membaca env-nya sendiri.** Kode PWA mana pun bisa membaca `process.env` (token
  gateway, Cairn owner, VAPID). T5 menghilangkan root, bukan memisahkan rahasia di dalam PWA (Y5 butir b).
- **R4 berkas dunia-terbaca.** Viewer tetap membaca berkas host yang mode-nya `o+r` di luar `/opt`,
  `/root`, `/home`, `/tmp`, `/srv` dan daftar tolak.

## 5. Uji

- `deploy/periksa-unit.sh`: `systemd-analyze verify` tanpa root (juga dijalankan dari
  `scripts/__tests__/unit-t5.test.ts`, bersama invarian unit: user tetap, kapabilitas kosong, tanpa
  `ReadWritePaths`, `EnvironmentFile` root, port 3900, bind `/opt`; target bind media di luar
  `/root`/`/home`/`/run/user` dan = `HERMES_MEDIA_ROOT`).
- `scripts/__tests__/media-acl.test.ts`: invarian unit `hermes-media-acl.*` dan perilaku `setfacl`
  sungguhan di `/var/tmp`. Kasus yang diuji: bentuk produksi (default ACL + dir 0700 + berkas 0600 →
  mask `---` → efektif r-x/r--), izin grup tidak dipotong, symlink dan hardlink ke luar store tidak
  diubah, store berupa symlink dilewati, inkremental (rename tmp-dir masuk, berkas baru di `<64hex>/`
  lama, stabil tanpa kerja ulang), lintasan berulang, picuan timer = satu lintasan, setfacl gagal
  (`EPERM`/`EROFS` palsu → exit 1, penanda tidak maju; ENOENT bukan gagal), induk symlink, store
  hilang (`lewati` sekali), lintasan penuh harian, dan FSROOT bind (bwrap). Dilewati dengan alasan
  bila `setfacl`, ACL, atau bwrap tidak tersedia.
- `scripts/__tests__/hc-siapkan.test.ts`: jalur sukses, dan penolakan symlink absolut/keluar pohon, FIFO,
  setuid, hardlink, cap salah, isi asing, hasil berupa symlink, build gagal, user build belum diam, rev
  bukan `main`, tujuan = src journal/live/slot, lock, uid salah. Build palsu `fake-build.sh`.
- `scripts/__tests__/hc-build.test.ts`: urutan langkah, `--ignore-scripts`, cap salah, tanpa
  `.next/cache`.
- `scripts/__tests__/deploy-swap.test.ts`: suite lama (unit sistem), langkah C lewat `hc-siapkan`,
  penolakan build-dir bukan milik/bisa ditulis, alur `hc-siapkan → deploy → rollback`.
- `scripts/__tests__/t5-vault.test.ts`: uji stub salin vault cutover/rollback (`scripts/t5-vault.sh`) di
  direktori sementara: vault/pwa-secrets/berkas berupa symlink atau hardlink yang ditanam PWA tidak
  pernah diikuti root (target tidak di-chmod, isi tidak disalin), pengulangan tidak menimpa vault hidup.
- `scripts/__tests__/t5-gabung-env.test.ts`: penggabungan env migrasi (prioritas, 0600, tanpa mencetak
  nilai, tolak `$`/backslash/`export`/kutip aneh/kunci unit).
- Uji manual (agent, bukan CI): pohon `next start` read-only + `HOME` tak ada → semua rute 200.
