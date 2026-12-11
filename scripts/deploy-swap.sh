#!/usr/bin/env bash
# Tukar build hermes-client yang SUDAH diverifikasi di salinan terpisah ke direktori live,
# restart service, buktikan build BARU yang melayani, dan tulis laporan ke file. Tidak pernah
# `npm ci`/build di direktori live, dan (T5) tidak pernah menjalankan kode repo: build dikerjakan
# user `hermes-build` (scripts/hc-build.sh), lalu scripts/hc-siapkan.sh (root) memverifikasi dan
# menyiapkan direktori masuk milik root. Skrip ini dijalankan root dari SALINAN milik root
# (/usr/local/lib/hermes-client/deploy-swap.sh), bukan dari direktori yang bisa ditulis user lain.
# Jalankan TERLEPAS dari service (restart hermes-client tidak boleh ikut membunuh skrip ini; dari
# dalam cgroup hermes-client skrip menolak jalan), mis.:
#
#   systemd-run --collect --unit="hc-deploy-$(date +%s)" \
#     /usr/local/lib/hermes-client/deploy-swap.sh deploy /opt/hermes-client.incoming
#   systemd-run --collect --unit="hc-rollback-$(date +%s)" \
#     /usr/local/lib/hermes-client/deploy-swap.sh rollback
#   systemd-run --collect --unit="hc-recover-$(date +%s)" \
#     /usr/local/lib/hermes-client/deploy-swap.sh recover [--forward]
#
# Unit service: unit sistem `hermes-client` (setelah cutover T5) ATAU unit user root lama `hermes-pwa`
# (sebelum cutover), dipilih otomatis (yang aktif; lalu yang enabled; lalu satu-satunya yang ter-load)
# atau lewat HC_SYSTEMD_SCOPE=
# system|user. Unit terpilih wajib ter-load sebelum apa pun ditukar (lihat pilih_unit).
#
# Laporan: $HC_REPORT (bawaan /root/hermes-client-deploy.log, ditambahkan di akhir). Bila
# laporan tidak bisa dibuka, skrip berhenti sebelum melakukan apa pun (pesan ke stderr).
#
#   deploy <build-dir>  build-dir = hasil `hc-siapkan.sh <rev>` (bawaan /opt/hermes-client.incoming):
#                       clone milik root di filesystem yang SAMA dengan live, working tree bersih,
#                       .next/node_modules hasil build hermes-build yang sudah dikarantina,
#                       diperiksa, dan di-chown ke root. `npm run build` (postbuild) mengecap
#                       .next/HC_SOURCE_REV = rev sumber; deploy ditolak bila cap ≠ HEAD build-dir.
#                       Ditolak juga bila build-dir, .git, .next, node_modules, atau isinya bukan
#                       milik uid skrip, atau ada yang bisa ditulis grup/lainnya (T5).
#   rollback            Tukar balik ke slot $HC_PREV (satu langkah, bolak-balik). Slot divalidasi
#                       dulu (slot ↔ .next/BUILD_ID ↔ cap rev ↔ commit); slot rusak = ditolak.
#   recover             Selesaikan transaksi yang terputus (SIGKILL, mati listrik, galat) memakai
#                       journal $HC_PREV.journal: sebelum build baru terverifikasi → live
#                       dikembalikan ke rev lama; sesudahnya → rotasi slot diselesaikan.
#                       Sebelum mengubah apa pun, setiap direktori lama dicek inode DAN isinya
#                       (BUILD_ID, cap rev, sidik node_modules); tidak cocok (mis. build-dir
#                       dihapus atau dibangun ulang) → berhenti tanpa menyentuh live.
#   recover --forward   Pulih MAJU: hanya bila .next/node_modules live terbukti build baru (inode
#                       + isi). Bila git checkout rev baru terputus (HEAD masih rev lama/baru),
#                       checkout diselesaikan dulu. Live tetap di build baru, dibuktikan melayani,
#                       slot dirotasi bila .next lama masih utuh (bila tidak, slot lama tetap),
#                       index.lock sisa dihapus, journal dihapus. Tidak pernah otomatis: build
#                       baru belum pernah lolos verifikasi deploy, jadi memilihnya keputusan operator.
#                       Ditolak bila ada edit ter-track di live yang bukan isi rev lama/baru (checkout
#                       -f akan menghapusnya). Proses lama (journal restarted=0) selalu di-restart.
#                       Bila build baru tidak terbukti melayani: journal ditandai fwd_failed=<build>
#                       (kunci opsional; skrip lama mengabaikannya) dan JALAN PULIH berikutnya tidak
#                       lagi menyarankan forward (recover bila .next lama utuh, selain itu manual C).
#
# Setiap kegagalan dengan journal tertunda mencetak tepat satu baris "JALAN PULIH: …" yang
# dipilih dari keadaan nyata (recover | recover --forward | manual C | tunggu), plus langkah
# manual A/B/C. Langkah C (bangun ulang rev lama di clone baru) selalu tersedia, jadi tidak ada
# jalan buntu walau direktori lama DAN baru sudah hilang (mis. build-dir dihapus di tengah tukar).
#
# Urutan transaksi (deploy; rollback sama dengan sumber = slot):
#   journal(swapping) → tukar .next (renameat2 RENAME_EXCHANGE) → tukar node_modules (hanya bila
#   package-lock beda) → git checkout rev baru + verifikasi HEAD & tree bersih → restart →
#   verifikasi BUILD_ID baru dilayani → journal(finalizing) → .next lama ke $HC_PREV.staging →
#   tukar staging ⇄ slot lama → hapus slot lama → hapus journal.
#   Gagal sebelum terverifikasi → pra-cek (inode + isi direktori lama), lalu .next/node_modules
#   ditukar balik (rename: tidak butuh ruang disk) SEBELUM git checkout -f rev lama, restart bila
#   perlu, dan diverifikasi (HEAD, BUILD_ID di disk, inode). Journal hanya dihapus bila live
#   terbukti kembali utuh. Slot lama tidak disentuh sampai build baru terbukti melayani.
#   JANGAN menyentuh build-dir (npm ci, build, hapus) selama journal ada: .next/node_modules
#   lama yang dipakai pemulihan ada di sana.
#
# Dua instans tidak bisa jalan bersamaan (flock $HC_LOCK). Selama journal ada, deploy dan
# rollback ditolak sampai `recover` dijalankan. Skrip ini tidak membaca file env/token apa pun.
set -euo pipefail
shopt -s inherit_errexit 2>/dev/null || true

LIVE="${HC_LIVE:-/opt/hermes-client}"
PREV="${HC_PREV:-/opt/hermes-client.prev}"
# Unit service (S3: deploy harus tetap jalan di unit user root LAMA sampai cutover T5):
#   HC_SYSTEMD_SCOPE=system → unit sistem, bawaan hermes-client (T5, user hermes-pwa)
#   HC_SYSTEMD_SCOPE=user   → unit user root lama, bawaan hermes-pwa (systemctl --user)
#   kosong (bawaan)         → otomatis: yang AKTIF di antara keduanya; lalu yang enabled; lalu satu-
#                             satunya yang ter-load bila sisi lain eksplisit not-found/masked (unit
#                             lama static/linked saat service mati; query gagal ≠ not-found);
#                             selain itu berhenti (set HC_SYSTEMD_SCOPE).
# Unit terpilih wajib LoadState=loaded sebelum apa pun ditukar (pilih_unit). HC_SERVICE menimpa nama
# HANYA bersama HC_SYSTEMD_SCOPE; HC_SERVICE tanpa HC_SYSTEMD_SCOPE ditolak.
SCOPE="${HC_SYSTEMD_SCOPE:-}"
SERVICE=""
SCTL_TXT="systemctl"
PORT="${HC_PORT:-3900}"
REPORT="${HC_REPORT:-/root/hermes-client-deploy.log}"
LOCK="${HC_LOCK:-$PREV.lock}"
JOURNAL="$PREV.journal"
STAGING="$PREV.staging"
HEALTH_TRIES="${HC_HEALTH_TRIES:-45}"
HEALTH_INTERVAL="${HC_HEALTH_INTERVAL:-2}"
CGROUP_FILE="${HC_CGROUP_FILE:-/proc/self/cgroup}"
SELF="$(readlink -f -- "$0" 2>/dev/null || echo "$0")"

# Keadaan transaksi (diisi preflight atau dari journal).
MODE="" SRC="" FROM_REV="" TO_REV="" FROM_BUILD="" TO_BUILD="" SWAP_NM=0
LIVE_NEXT_INO="" SRC_NEXT_INO="" LIVE_NM_INO="" SRC_NM_INO="" FROM_NM_SIG="-" TO_NM_SIG="-"
REPORT_OPEN=0 FINISHED=0 MUTATED=0 JOURNAL_OURS=0 SNAPSHOT=0 TOUCHED=0 REPORT_FAILED=0
SLOT_MSG=""
# Build yang `recover --forward`-nya sudah gagal terbukti melayani (kunci journal opsional
# fwd_failed=<build>; skrip lama mengabaikannya). suggest_path tidak menyarankan forward lagi.
FWD_FAILED=""

# Laporan bisa gagal ditulis di tengah jalan (disk penuh). `say` tidak pernah gagal: bila tulis ke
# laporan gagal, baris itu (dan semua baris berikutnya) diteruskan ke stderr asli (fd 3; di bawah
# systemd-run = journal unit), supaya kegagalannya tetap terlihat. Isi file (journal, slot) TIDAK
# ditulis lewat `say`: kegagalan tulisnya harus terdeteksi.
say() {
  if [ "$REPORT_FAILED" = 0 ] && printf '%s\n' "$*" 2>/dev/null; then return 0; fi
  if [ "$REPORT_FAILED" = 0 ] && [ "$REPORT_OPEN" = 1 ]; then
    REPORT_FAILED=1
    printf 'deploy-swap: laporan %s gagal ditulis (disk penuh?); baris berikut hanya di sini\n' "$REPORT" >&3 2>/dev/null || true
  fi
  if [ "$REPORT_OPEN" = 1 ]; then printf '%s\n' "$*" >&3 2>/dev/null || true; else printf '%s\n' "$*" 2>/dev/null || true; fi
  return 0
}
# Ke laporan DAN ke stderr asli (journal unit), apa pun nasib laporan: baris akhir dan ekor
# laporan (ledgerPush + log [ledger-push]) yang dibaca operator di `journalctl -u hc-…`.
say_both() {
  say "$1"
  [ "$REPORT_OPEN" = 1 ] && [ "$REPORT_FAILED" = 0 ] && { printf 'deploy-swap: %s\n' "$1" >&3 2>/dev/null || true; }
  return 0
}
say_final() { say_both "$1"; }
die() { say "GAGAL: $*"; exit 1; }
ino() { stat -c %i -- "$1" 2>/dev/null || true; }
dev() { stat -c %d -- "$1" 2>/dev/null || true; }
is_rev() { [[ "$1" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]]; }
is_build() { [[ "$1" =~ ^[A-Za-z0-9_-]{1,128}$ ]]; }
is_ino() { [[ "$1" =~ ^[0-9]+$ ]]; }
is_path() { [[ "$1" == /* && "$1" != *$'\n'* ]]; }
read1() { local v; v="$(head -n1 -- "$1" 2>/dev/null)" || return 1; printf '%s' "$v"; }
is_sig() { [[ "$1" == - || "$1" =~ ^[0-9a-f]{64}$ ]]; }
# Sidik isi node_modules: sha256 lockfile tersembunyi npm (node_modules/.package-lock.json), "-"
# bila tidak ada. `npm ci` mengosongkan isi node_modules tanpa mengganti inode direktorinya, jadi
# inode saja tidak cukup untuk mengenali node_modules lama. Sidik "-" tidak membuktikan apa pun
# (node_modules yang sedang dikosongkan `npm ci` juga "-"), jadi deploy/rollback menolaknya untuk
# setiap node_modules yang mungkin dikembalikan; "-" hanya diterima dari journal lama (kompatibel).
nm_sig() {
  local f="$1/.package-lock.json" out
  [ -e "$f" ] || { printf -- '-'; return 0; }
  out="$(sha256sum -- "$f" 2>/dev/null)" || { printf 'tak-terbaca'; return 0; }
  printf '%s' "${out%% *}"
}

# Isi direktori .next = build yang diharapkan: BUILD_ID sama, cap HC_SOURCE_REV (bila ada) = rev.
next_is() { # dir-.next build rev
  local bid stamp
  bid="$(read1 "$1/BUILD_ID")" || { say "  $1/BUILD_ID tidak ada"; return 1; }
  [ "$bid" = "$2" ] || { say "  $1/BUILD_ID = $bid, seharusnya $2 (isi direktori diganti?)"; return 1; }
  if [ -e "$1/HC_SOURCE_REV" ]; then
    stamp="$(read1 "$1/HC_SOURCE_REV")" || { say "  $1/HC_SOURCE_REV tak terbaca"; return 1; }
    [ "$stamp" = "$3" ] || { say "  $1/HC_SOURCE_REV = $stamp, seharusnya $3"; return 1; }
  fi
}
nm_is() { # dir-node_modules sidik
  local got; got="$(nm_sig "$1")"
  [ "$got" = "$2" ] || { say "  isi $1 berubah (sidik .package-lock.json $got, seharusnya $2)"; return 1; }
}

finish() { # kode pesan
  FINISHED=1
  say_final "=== selesai: $2 ==="
  exit "$1"
}

# --- unit service ----------------------------------------------------------------------------
sctl() { if [ "$SCOPE" = user ]; then systemctl --user "$@"; else systemctl "$@"; fi; }
jctl() { if [ "$SCOPE" = user ]; then journalctl --user "$@"; else journalctl "$@"; fi; }
unit_prop() { # scope unit properti
  if [ "$1" = user ]; then systemctl --user show -p "$3" --value "$2" 2>/dev/null || true
  else systemctl show -p "$3" --value "$2" 2>/dev/null || true; fi
}
pilih_unit() {
  local sa ua se ue sl ul
  # C1: HC_SERVICE hanya berlaku bersama HC_SYSTEMD_SCOPE (mode otomatis selalu memakai nama bawaan).
  [ -z "${HC_SERVICE:-}" ] || [ -n "$SCOPE" ] || die "HC_SERVICE butuh HC_SYSTEMD_SCOPE=system|user (mode otomatis memakai hermes-client / hermes-pwa)"
  case "$SCOPE" in
    system) SERVICE="${HC_SERVICE:-hermes-client}" ;;
    user) SERVICE="${HC_SERVICE:-hermes-pwa}" ;;
    "")
      sa="$(unit_prop system hermes-client ActiveState)" ua="$(unit_prop user hermes-pwa ActiveState)"
      se="$(unit_prop system hermes-client UnitFileState)" ue="$(unit_prop user hermes-pwa UnitFileState)"
      sl="$(unit_prop system hermes-client LoadState)" ul="$(unit_prop user hermes-pwa LoadState)"
      if [ "$sa" = active ] && [ "$ua" != active ]; then SCOPE=system
      elif [ "$ua" = active ] && [ "$sa" != active ]; then SCOPE=user
      elif [ "$se" = enabled ] && [ "$ue" != enabled ]; then SCOPE=system
      elif [ "$ue" = enabled ] && [ "$se" != enabled ]; then SCOPE=user
      # Hanya satu unit yang ada (mis. unit lama static/linked/indirect, service mati saat rollback darurat):
      # sisi lain HARUS eksplisit not-found/masked. Kosong = query gagal (mis. user manager root mati)
      # → tidak dianggap "tidak ada" (gagal-tertutup, simetris).
      elif [ "$sl" = loaded ] && { [ "$ul" = not-found ] || [ "$ul" = masked ]; }; then SCOPE=system
      elif [ "$ul" = loaded ] && { [ "$sl" = not-found ] || [ "$sl" = masked ]; }; then SCOPE=user
      else
        die "unit service tidak bisa dipilih otomatis (sistem hermes-client: ${sl:-?}/${sa:-?}/${se:-?}; user hermes-pwa: ${ul:-?}/${ua:-?}/${ue:-?}); set HC_SYSTEMD_SCOPE=system|user"
      fi
      [ "$SCOPE" = system ] && SERVICE=hermes-client || SERVICE=hermes-pwa
      ;;
    *) die "HC_SYSTEMD_SCOPE harus system atau user (didapat '$SCOPE')" ;;
  esac
  [[ "$SERVICE" =~ ^[A-Za-z0-9_.@-]{1,128}$ ]] || die "nama unit tidak sah: $SERVICE"
  [ "$SCOPE" = user ] && SCTL_TXT="systemctl --user" || SCTL_TXT="systemctl"
  local ls; ls="$(unit_prop "$SCOPE" "$SERVICE" LoadState)"
  [ "$ls" = loaded ] || die "unit $SERVICE ($SCTL_TXT) tidak ter-load (LoadState=${ls:-?}); tidak ada yang ditukar"
  say "unit service: $SCTL_TXT … $SERVICE"
}

# --- git: setiap exit code dicek -------------------------------------------------------
# HEAD dir == rev dan tidak ada perubahan pada file ter-track. Gagal menjalankan git
# (dubious ownership, disk penuh, index.lock) = tidak bersih, bukan lolos.
tree_at() { # dir rev
  local head out
  head="$(git -C "$1" rev-parse --verify -q HEAD)" || { say "  git rev-parse HEAD di $1 gagal"; return 1; }
  [ "$head" = "$2" ] || { say "  HEAD $1 = $head, seharusnya $2"; return 1; }
  out="$(git -C "$1" status --porcelain --untracked-files=no)" || { say "  git status di $1 gagal (exit $?)"; return 1; }
  [ -z "$out" ] || { say "  $1 punya perubahan pada file ter-track"; return 1; }
}

# --- journal ------------------------------------------------------------------------------
# Nilai pertama kunci (tanpa pipa ke head: dengan pipefail, SIGPIPE bisa menggagalkan pipa).
kv() { sed -n "/^$1=/{s/^$1=//p;q}" -- "$2"; }
jget() { kv "$1" "$JOURNAL"; }
jwrite() { # tulis ulang journal secara atomik dari variabel + fase + restarted
  local phase="$1" restarted="$2" body
  body="$(
    REPORT_OPEN=0 REPORT_FAILED=0 # `say` di subshell ini menulis ke isi journal, bukan ke fd 3
    printf 'v=2\nmode=%s\nsrc=%s\nfrom_rev=%s\nto_rev=%s\nfrom_build=%s\nto_build=%s\nswap_nm=%s\n' \
      "$MODE" "$SRC" "$FROM_REV" "$TO_REV" "$FROM_BUILD" "$TO_BUILD" "$SWAP_NM"
    printf 'live_next_ino=%s\nsrc_next_ino=%s\nlive_nm_ino=%s\nsrc_nm_ino=%s\nfrom_nm_sig=%s\nto_nm_sig=%s\n' \
      "$LIVE_NEXT_INO" "$SRC_NEXT_INO" "$LIVE_NM_INO" "$SRC_NM_INO" "$FROM_NM_SIG" "$TO_NM_SIG"
    printf 'phase=%s\nrestarted=%s\n' "$phase" "$restarted"
    [ -z "$FWD_FAILED" ] || printf 'fwd_failed=%s\n' "$FWD_FAILED"
    manual_steps "$phase" | sed 's/^/# /'
  )" || return 1
  printf '%s\n' "$body" >"$JOURNAL.tmp" || return 1
  [ "$(kv phase "$JOURNAL.tmp")" = "$phase" ] || return 1 # terpotong (disk penuh) = gagal
  mv -f -- "$JOURNAL.tmp" "$JOURNAL" || return 1
  sync -f -- "$JOURNAL" 2>/dev/null || true
}
jload() {
  [ -f "$JOURNAL" ] || return 1
  local bad=""
  [ "$(jget v)" = 2 ] || bad="versi"
  MODE="$(jget mode)"; SRC="$(jget src)"
  FROM_REV="$(jget from_rev)"; TO_REV="$(jget to_rev)"
  FROM_BUILD="$(jget from_build)"; TO_BUILD="$(jget to_build)"
  SWAP_NM="$(jget swap_nm)"
  LIVE_NEXT_INO="$(jget live_next_ino)"; SRC_NEXT_INO="$(jget src_next_ino)"
  LIVE_NM_INO="$(jget live_nm_ino)"; SRC_NM_INO="$(jget src_nm_ino)"
  FROM_NM_SIG="$(jget from_nm_sig)"; TO_NM_SIG="$(jget to_nm_sig)"
  is_sig "$FROM_NM_SIG" && is_sig "$TO_NM_SIG" || bad="$bad nm_sig"
  [[ "$MODE" == deploy || "$MODE" == rollback ]] || bad="$bad mode"
  is_path "$SRC" || bad="$bad src"
  is_rev "$FROM_REV" && is_rev "$TO_REV" || bad="$bad rev"
  is_build "$FROM_BUILD" && is_build "$TO_BUILD" || bad="$bad build"
  [[ "$SWAP_NM" == 0 || "$SWAP_NM" == 1 ]] || bad="$bad swap_nm"
  is_ino "$LIVE_NEXT_INO" && is_ino "$SRC_NEXT_INO" && is_ino "$LIVE_NM_INO" || bad="$bad inode"
  [ "$SWAP_NM" = 0 ] || is_ino "$SRC_NM_INO" || bad="$bad inode-nm"
  [[ "$(jget phase)" == swapping || "$(jget phase)" == finalizing ]] || bad="$bad phase"
  FWD_FAILED="$(jget fwd_failed)"
  [ -z "$FWD_FAILED" ] || is_build "$FWD_FAILED" || bad="$bad fwd_failed"
  [ -z "$bad" ] || { say "journal $JOURNAL rusak ($bad)"; return 2; }
}

# --- laporan keadaan & pemulihan manual -----------------------------------------------------
print_state() {
  say "--- keadaan nyata ---"
  say "  live HEAD      = $(git -C "$LIVE" rev-parse HEAD 2>&1 || true)"
  say "  live tree      = $(git -C "$LIVE" status --porcelain --untracked-files=no 2>&1 | wc -l | tr -d ' ') berkas ter-track berubah"
  say "  live .next     = BUILD_ID $(read1 "$LIVE/.next/BUILD_ID" || echo '?'), cap $(read1 "$LIVE/.next/HC_SOURCE_REV" || echo '-'), inode $(ino "$LIVE/.next")"
  say "  live nm        = inode $(ino "$LIVE/node_modules"), sidik $(nm_sig "$LIVE/node_modules")"
  if [ -n "$SRC" ] && is_path "$SRC"; then
    say "  $SRC/.next = BUILD_ID $(read1 "$SRC/.next/BUILD_ID" || echo '?'), cap $(read1 "$SRC/.next/HC_SOURCE_REV" || echo '-'), inode $(ino "$SRC/.next")"
    say "  $SRC/node_modules = inode $(ino "$SRC/node_modules"), sidik $(nm_sig "$SRC/node_modules")"
  fi
  if [ -n "$FROM_REV" ] && is_rev "$FROM_REV"; then
    say "  journal: lama = $FROM_REV ($FROM_BUILD, .next inode $LIVE_NEXT_INO, nm inode $LIVE_NM_INO)"
    say "           baru = $TO_REV ($TO_BUILD, .next inode $SRC_NEXT_INO, nm inode ${SRC_NM_INO:--})"
  fi
  [ -e "$LIVE/.git/index.lock" ] && say "  $LIVE/.git/index.lock ADA (git terputus?)"
  [ -f "$JOURNAL" ] && say "  journal: $JOURNAL (fase $(jget phase 2>/dev/null || echo '?'))"
  return 0
}

manual_steps() { # fase
  say "PEMULIHAN otomatis: systemd-run --collect --unit=hc-recover-\$(date +%s) $SELF recover"
  say "  (JANGAN sentuh $SRC — npm ci, build, hapus — sebelum recover selesai OK: direktori lama ada di sana)"
  say "PEMULIHAN manual (bila recover gagal), urut, sebagai root:"
  say " 0. pastikan tidak ada deploy-swap berjalan: flock -n $LOCK true && echo bebas"
  if [ "$1" = finalizing ]; then
    say " live SUDAH $TO_REV (BUILD_ID $TO_BUILD) dan terverifikasi; hanya slot rollback yang belum dirotasi."
    if [ "$MODE" = deploy ]; then
      say " 1. mkdir -p $STAGING"
      say " 2. [ \"\$(stat -c %i $SRC/.next)\" = $LIVE_NEXT_INO ] && [ \"\$(cat $SRC/.next/BUILD_ID)\" = $FROM_BUILD ] && mv -T $SRC/.next $STAGING/.next"
      [ "$SWAP_NM" = 1 ] && say " 3. [ \"\$(stat -c %i $SRC/node_modules)\" = $LIVE_NM_INO ] && mv -T $SRC/node_modules $STAGING/node_modules"
      say " 4. printf 'rev=%s\\nbuild_id=%s\\nnm=%s\\n' $FROM_REV $FROM_BUILD $SWAP_NM > $STAGING/slot"
      say " 5. bila $PREV ada: mv -T --exchange $STAGING $PREV && rm -rf $STAGING ; bila tidak: mv -T $STAGING $PREV"
      say "    (bila .next lama tidak lagi berisi $FROM_BUILD: lewati 1–5, slot lama tetap)"
    else
      say " 1. [ \"\$(cat $PREV/.next/BUILD_ID)\" = $FROM_BUILD ] && printf 'rev=%s\\nbuild_id=%s\\nnm=%s\\n' $FROM_REV $FROM_BUILD $SWAP_NM > $PREV/slot"
    fi
    say " 6. rm $JOURNAL"
  else
    say " A) kembalikan live ke $FROM_REV (BUILD_ID $FROM_BUILD) — hanya bila .next lama UTUH:"
    say " 1. cek: [ \"\$(stat -c %i $SRC/.next)\" = $LIVE_NEXT_INO ] && cat $SRC/.next/BUILD_ID   # harus $FROM_BUILD"
    say "    (bila \$(stat -c %i $LIVE/.next) sudah $LIVE_NEXT_INO, .next lama sudah di live: lewati 2)"
    say " 2. [ \"\$(stat -c %i $LIVE/.next)\" = $SRC_NEXT_INO ] && mv -T --exchange $SRC/.next $LIVE/.next"
    [ "$SWAP_NM" = 1 ] && say " 3. [ \"\$(stat -c %i $LIVE/node_modules)\" = $SRC_NM_INO ] && [ \"\$(stat -c %i $SRC/node_modules)\" = $LIVE_NM_INO ] && mv -T --exchange $SRC/node_modules $LIVE/node_modules"
    say " 4. bila $LIVE/.git/index.lock ada dan tidak ada proses git yang bekerja di $LIVE (pgrep -a -x git; cwd: ls -l /proc/<pid>/cwd): rm $LIVE/.git/index.lock"
    say " 5. git -C $LIVE checkout -q -f --detach $FROM_REV && git -C $LIVE status --porcelain --untracked-files=no   # harus kosong"
    say " 6. $SCTL_TXT restart $SERVICE"
    say " 7. curl -s -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:$PORT/_next/static/$FROM_BUILD/_buildManifest.js   # harus 200"
    say " 8. rm $JOURNAL"
    say " B) ATAU tetap di $TO_REV (BUILD_ID $TO_BUILD) bila $LIVE/.next (inode $SRC_NEXT_INO) berisi $TO_BUILD dan node_modules live sesuai"
    say "    (HEAD boleh masih $FROM_REV: git checkout $TO_REV yang terputus diselesaikan):"
    say "    systemd-run --collect --unit=hc-recover-\$(date +%s) $SELF recover --forward"
    local r; r="$(rebuild_dir)"
    say " C) bila A dan B tidak mungkin (.next/node_modules lama DAN baru tidak utuh, mis. $SRC dihapus di tengah tukar):"
    say "    bangun ulang $FROM_REV sebagai hermes-build (unit $BUILD_UNIT@), siapkan di $r (milik root, filesystem sama"
    say "    dengan live), lalu pasang. TIDAK ada npm ci/build sebagai root:"
    say " C1. [ ! -e $r ] && $SIAPKAN $FROM_REV --ke $r"
    say " C2. [ \"\$(git -C $r rev-parse HEAD)\" = $FROM_REV ] && cat $r/.next/HC_SOURCE_REV   # harus $FROM_REV"
    say " C3. [ \"\$(cat $r/.next/HC_SOURCE_REV)\" = $FROM_REV ] && [ -s $r/node_modules/.package-lock.json ] && mv -T --exchange $r/.next $LIVE/.next && mv -T --exchange $r/node_modules $LIVE/node_modules   # penjaga: hanya build $FROM_REV yang lengkap"
    say " C4. git -C $LIVE checkout -q -f --detach $FROM_REV && git -C $LIVE status --porcelain --untracked-files=no   # harus kosong (index.lock: lihat 4)"
    say " C5. $SCTL_TXT restart $SERVICE"
    say " C6. curl -s -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:$PORT/_next/static/\$(cat $LIVE/.next/BUILD_ID)/_buildManifest.js   # harus 200"
    say " C7. rm $JOURNAL"
    say " C8. rm -rf $r   # isinya .next/node_modules yang tidak utuh"
    say "    (slot rollback $PREV tidak berubah)"
  fi
}

# Clone untuk langkah manual C: di samping live (filesystem sama, rename atomik).
rebuild_dir() { printf '%s/%s-pulih' "$(dirname -- "$LIVE")" "$(basename -- "$LIVE")"; }
# Langkah root yang membangun (lewat unit hermes-build) dan menyiapkan build-dir; lihat hc-siapkan.sh.
SIAPKAN="${HC_SIAPKAN:-$(dirname -- "$SELF")/hc-siapkan.sh}"
BUILD_UNIT="${HC_BUILD_UNIT:-hermes-client-build}"

# Proses git yang sedang bekerja pada repo LIVE (bukan sembarang git di mesin ini): cwd di dalam
# $LIVE (git -C/cd), atau argumen yang menyebut $LIVE (--git-dir=…, --work-tree=…). Hanya proses
# milik pemilik $LIVE/.git yang dihitung (di produksi: root; pengguna lain tidak bisa menulis repo
# itu). /proc proses yang masih hidup tetapi tak terbaca, atau pgrep tidak ada → dianggap sibuk.
git_busy_on_live() {
  local real uid p cwd a pids prc=0
  command -v pgrep >/dev/null 2>&1 || return 0
  real="$(cd -- "$LIVE" 2>/dev/null && pwd -P)" || return 0
  uid="$(stat -c %u -- "$LIVE/.git" 2>/dev/null)" || return 0
  # pgrep: 0 = ada, 1 = tidak ada; selain itu (2 sintaks, 3 fatal, …) tidak tahu → sibuk.
  pids="$(pgrep -x -U "$uid" git 2>/dev/null)" || prc=$?
  case "$prc" in 0 | 1) ;; *) return 0 ;; esac
  for p in $pids; do
    if ! cwd="$(readlink -- "/proc/$p/cwd" 2>/dev/null)"; then
      [ -e "/proc/$p" ] && return 0 # hidup tetapi tak terbaca: jangan anggap bebas
      continue
    fi
    case "$cwd/" in "$real"/* | "$LIVE"/*) return 0 ;; esac
    while IFS= read -r -d '' a; do
      case "$a" in "$real" | "$real"/* | "$LIVE" | "$LIVE"/* | *="$real" | *="$real"/* | *="$LIVE" | *="$LIVE"/*) return 0 ;; esac
    done <"/proc/$p/cmdline" 2>/dev/null || true
  done
  return 1
}

# Tepat satu baris "JALAN PULIH: …" yang dipilih dari keadaan NYATA (inode + isi + journal), lalu
# on_exit mencetak langkah manual A/B/C. Pemeriksaan dijalankan di subshell tanpa keluaran.
quiet() { ( REPORT_OPEN=0 REPORT_FAILED=0; "$@" ) >/dev/null 2>&1; }
suggest_path() {
  local rec="systemd-run --collect --unit=hc-recover-\$(date +%s) $SELF recover"
  if [ "$(jget phase 2>/dev/null)" = finalizing ]; then
    say "JALAN PULIH: recover — build baru sudah terverifikasi melayani; recover hanya menyelesaikan rotasi slot: $rec"
  elif [ -e "$LIVE/.git/index.lock" ] && git_busy_on_live; then
    say "JALAN PULIH: tunggu — proses git sedang bekerja di $LIVE (pgrep -a -x git); setelah selesai: $rec"
  elif quiet swap_back_check; then
    say "JALAN PULIH: recover — .next/node_modules lama utuh (inode + isi); live dikembalikan ke $FROM_REV ($FROM_BUILD): $rec"
  elif [ -n "$FWD_FAILED" ] && [ "$FWD_FAILED" = "$TO_BUILD" ]; then
    say "JALAN PULIH: manual C — recover --forward sudah gagal untuk $TO_BUILD (fwd_failed di journal: build baru tidak terbukti melayani) dan .next/node_modules lama tidak utuh; ikuti langkah C di bawah (bangun ulang $FROM_REV di $(rebuild_dir))"
  elif quiet live_is_to || quiet forward_git_fixable; then
    say "JALAN PULIH: recover --forward — direktori lama tidak utuh, tetapi .next/node_modules live terbukti build baru $TO_BUILD (inode + isi); keputusan operator (build baru belum pernah terverifikasi): $rec --forward"
  elif quiet forward_git_fixable_except_edits; then
    say "JALAN PULIH: recover --forward — SETELAH edit ter-track di $LIVE yang bukan isi $FROM_REV maupun $TO_REV disimpan/dibuang (git -C $LIVE diff HEAD > /root/hc-live-edits.patch && git -C $LIVE checkout -- . ); .next/node_modules live terbukti build baru $TO_BUILD: $rec --forward"
  else
    say "JALAN PULIH: manual C — .next/node_modules lama maupun baru tidak utuh; ikuti langkah C di bawah (bangun ulang $FROM_REV di $(rebuild_dir))"
  fi
}

live_unchanged() {
  [ "$SNAPSHOT" = 1 ] || return 1
  [ "$(git -C "$LIVE" rev-parse HEAD 2>/dev/null)" = "$FROM_REV" ] || return 1
  [ "$(ino "$LIVE/.next")" = "$LIVE_NEXT_INO" ] || return 1
  [ "$(ino "$LIVE/node_modules")" = "$LIVE_NM_INO" ] || return 1
}

on_exit() {
  local rc=$?
  set +e
  [ "$FINISHED" = 1 ] && return
  [ "$REPORT_OPEN" = 1 ] || return
  [ "$rc" = 0 ] && rc=1
  if [ "$MUTATED" = 0 ]; then
    [ "$JOURNAL_OURS" = 1 ] && { rm -f -- "$JOURNAL" || say "PERINGATAN: journal $JOURNAL tidak bisa dihapus"; }
    if live_unchanged; then
      say_final "=== selesai: GAGAL (live tidak diubah: rev $FROM_REV dan inode .next/node_modules terverifikasi sama) ==="
    elif [ "$SNAPSHOT" = 0 ] && [ -e "$JOURNAL" ]; then
      # Run ini belum mengubah apa pun, tetapi transaksi sebelumnya tertunda: live bisa setengah jalan.
      print_state
      say_final "=== selesai: GAGAL — run ini tidak mengubah apa pun, TETAPI ada transaksi tertunda ($JOURNAL): live mungkin dalam keadaan transisi; lihat keadaan nyata di atas, jalankan recover ==="
    elif [ "$SNAPSHOT" = 0 ]; then
      say_final "=== selesai: GAGAL sebelum langkah apa pun yang mengubah live (tidak ada tukar/checkout/restart yang dijalankan) ==="
    else
      print_state
      say_final "=== selesai: GAGAL — skrip tidak menukar apa pun, tetapi live berbeda dari saat skrip mulai; periksa manual ==="
    fi
  else
    print_state
    if [ -f "$JOURNAL" ]; then
      suggest_path
      manual_steps "$(jget phase)"
    fi
    if [ "$TOUCHED" = 0 ]; then
      say_final "=== selesai: GAGAL — run ini tidak mengubah apa pun; transaksi tertunda tetap (journal dipertahankan); ikuti PEMULIHAN di atas ==="
    else
      say_final "=== selesai: GAGAL — live MUNGKIN dalam keadaan transisi; ikuti PEMULIHAN di atas ==="
    fi
  fi
  exit "$rc"
}

# --- validasi slot rollback -------------------------------------------------------------------
SLOT_REV="" SLOT_BUILD="" SLOT_NM=""
validate_slot() { # dir → 0 bila valid; alasan di stdout
  local d="$1" f="$1/slot" bid stamp
  [ -f "$f" ] || { say "  $f tidak ada"; return 1; }
  SLOT_REV="$(kv rev "$f")" && SLOT_BUILD="$(kv build_id "$f")" && SLOT_NM="$(kv nm "$f")" || { say "  $f tak terbaca"; return 1; }
  is_rev "$SLOT_REV" || { say "  rev slot tidak valid"; return 1; }
  is_build "$SLOT_BUILD" || { say "  build_id slot tidak valid"; return 1; }
  [[ "$SLOT_NM" == 0 || "$SLOT_NM" == 1 ]] || { say "  nm slot tidak valid"; return 1; }
  bid="$(read1 "$d/.next/BUILD_ID")" || { say "  $d/.next/BUILD_ID tidak ada"; return 1; }
  [ "$bid" = "$SLOT_BUILD" ] || { say "  $d/.next/BUILD_ID=$bid, slot mencatat $SLOT_BUILD"; return 1; }
  if [ -e "$d/.next/HC_SOURCE_REV" ]; then
    stamp="$(read1 "$d/.next/HC_SOURCE_REV")" || { say "  cap rev slot tak terbaca"; return 1; }
    [ "$stamp" = "$SLOT_REV" ] || { say "  cap HC_SOURCE_REV slot ($stamp) ≠ rev slot ($SLOT_REV)"; return 1; }
  fi
  [ "$SLOT_NM" = 0 ] || [ -d "$d/node_modules" ] || { say "  slot mencatat node_modules tetapi $d/node_modules tidak ada"; return 1; }
  git -C "$LIVE" cat-file -e "$SLOT_REV^{commit}" 2>/dev/null || { say "  rev slot $SLOT_REV bukan commit di repo live"; return 1; }
  if [ "$SLOT_NM" = 0 ]; then
    # Slot tanpa node_modules memakai node_modules live: hanya sah bila package-lock-nya sama.
    local lk_s lk_l
    lk_s="$(git -C "$LIVE" rev-parse --verify -q "$SLOT_REV:package-lock.json")" \
      && lk_l="$(git -C "$LIVE" rev-parse --verify -q "HEAD:package-lock.json")" \
      && [ "$lk_s" = "$lk_l" ] || { say "  slot tanpa node_modules (nm=0) tetapi package-lock.json rev slot ≠ live"; return 1; }
  fi
}

write_slot() { # dir rev build nm
  printf 'rev=%s\nbuild_id=%s\nnm=%s\n' "$2" "$3" "$4" >"$1/slot.tmp" || return 1
  mv -f -- "$1/slot.tmp" "$1/slot" || return 1
}

# --- restart + bukti build yang melayani ----------------------------------------------------
probe() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT$1" 2>/dev/null || true; }
restart_verify() { # build-id yang harus melayani
  local want="$1" disk h="" m=""
  disk="$(read1 "$LIVE/.next/BUILD_ID" || true)"
  [ "$disk" = "$want" ] || { say "  BUILD_ID di $LIVE/.next = '$disk', seharusnya $want"; return 1; }
  say "restart $SERVICE …"
  TOUCHED=1
  if ! sctl restart "$SERVICE" 3>&- 9>&-; then
    say "  $SCTL_TXT restart $SERVICE gagal"
    return 1
  fi
  for _ in $(seq 1 "$HEALTH_TRIES"); do
    sleep "$HEALTH_INTERVAL"
    h="$(probe /api/gw/health)"
    m="$(probe "/_next/static/$want/_buildManifest.js")"
    [ "$h" = 200 ] && [ "$m" = 200 ] && break
  done
  say "service=$(sctl is-active "$SERVICE" 3>&- 9>&- 2>/dev/null || true) health_http=$h manifest_http[$want]=$m"
  [ "$h" = 200 ] && [ "$m" = 200 ]
}

# Ekor laporan: ke laporan DAN stderr asli (say_both). Keluaran journalctl tidak lagi ditulis
# langsung ke stdout: bila laporan gagal ditulis (disk penuh) baris-barisnya tetap sampai ke
# journal unit, dan kegagalan journalctl sendiri dilaporkan, bukan ditelan.
report_tail() {
  local health lp out rc=0 line start
  local -a lines=()
  health="$(curl -s --max-time 5 "http://127.0.0.1:$PORT/api/gw/health" 2>/dev/null || true)"
  lp=""; [[ "$health" =~ \"ledgerPush\":\"([a-z]*)\" ]] && lp="${BASH_REMATCH[1]}"
  say_both "ledgerPush=$lp"
  say_both "rev_live=$(git -C "$LIVE" rev-parse HEAD 2>/dev/null || echo '?') build_id_live=$(read1 "$LIVE/.next/BUILD_ID" || echo '?')"
  say_both "--- log [ledger-push] sejak restart ---"
  out="$(jctl -u "$SERVICE" --since "$STARTED" --no-pager -o cat 2>&1 3>&- 9>&-)" || rc=$?
  if [ "$rc" != 0 ]; then
    say_both "  journalctl gagal (exit $rc): ${out:0:300}"
    return 0
  fi
  while IFS= read -r line; do
    [[ "$line" == *"[ledger-push]"* ]] && lines+=("$line")
  done <<<"$out"
  start=$(( ${#lines[@]} > 20 ? ${#lines[@]} - 20 : 0 ))
  for line in "${lines[@]:start}"; do say_both "$line"; done
  [ "${#lines[@]}" -gt 0 ] || say_both "  (tidak ada baris [ledger-push] sejak $STARTED)"
  return 0
}

# --- tukar & kembalikan (idempoten; identitas direktori lewat inode) ------------------------
exchange_if() { # nama(.next|node_modules) inode-live-saat-ini-yang-harus-ditukar
  local n="$1" want="$2"
  if [ "$(ino "$LIVE/$n")" = "$want" ]; then
    mv -T --exchange -- "$SRC/$n" "$LIVE/$n" || { say "  tukar $n ($SRC/$n ⇄ $LIVE/$n) gagal"; return 1; }
  fi
}

swap_in() {
  say "LANGKAH: tukar .next ($SRC/.next ⇄ $LIVE/.next)"
  MUTATED=1 TOUCHED=1
  exchange_if .next "$LIVE_NEXT_INO" || return 1
  [ "$(ino "$LIVE/.next")" = "$SRC_NEXT_INO" ] || { say "  inode $LIVE/.next tidak sesuai setelah tukar"; return 1; }
  if [ "$SWAP_NM" = 1 ]; then
    say "LANGKAH: tukar node_modules ($SRC/node_modules ⇄ $LIVE/node_modules)"
    exchange_if node_modules "$LIVE_NM_INO" || return 1
    [ "$(ino "$LIVE/node_modules")" = "$SRC_NM_INO" ] || { say "  inode $LIVE/node_modules tidak sesuai setelah tukar"; return 1; }
  fi
  say "LANGKAH: git checkout $TO_REV di live"
  git -C "$LIVE" checkout -q --detach "$TO_REV" || { say "  git checkout $TO_REV gagal"; return 1; }
  tree_at "$LIVE" "$TO_REV" || return 1
}

# Live utuh di FROM: HEAD + tree bersih, .next lama (inode + BUILD_ID + cap), node_modules lama.
live_is_from() {
  tree_at "$LIVE" "$FROM_REV" || return 1
  [ "$(ino "$LIVE/.next")" = "$LIVE_NEXT_INO" ] || { say "  $LIVE/.next bukan .next lama (inode $(ino "$LIVE/.next") ≠ $LIVE_NEXT_INO)"; return 1; }
  next_is "$LIVE/.next" "$FROM_BUILD" "$FROM_REV" || return 1
  [ "$(ino "$LIVE/node_modules")" = "$LIVE_NM_INO" ] || { say "  $LIVE/node_modules bukan node_modules lama"; return 1; }
  nm_is "$LIVE/node_modules" "$FROM_NM_SIG" || return 1
}

# Live utuh di TO: HEAD + tree bersih, .next baru (inode + BUILD_ID + cap), node_modules yang benar.
live_is_to() {
  tree_at "$LIVE" "$TO_REV" || return 1
  live_files_to
}

# Fase swapping terputus sebelum/di tengah `git checkout` TO (HEAD masih FROM, atau sudah TO dengan
# tree setengah jadi), tetapi .next/node_modules live sudah terbukti build baru: pulih maju cukup
# menyelesaikan checkout. HEAD selain FROM/TO = ada yang mengubah repo di luar skrip → ditolak.
# `checkout -f` hanya boleh menimpa sisa checkout yang terputus, bukan edit operator: setiap berkas
# ter-track yang berubah harus berisi persis versi FROM atau TO (atau absen di salah satunya).
forward_git_fixable() {
  forward_git_fixable_except_edits || return 1
  tracked_edits_ours
}
forward_git_fixable_except_edits() {
  local head
  live_files_to || return 1
  head="$(git -C "$LIVE" rev-parse --verify -q HEAD)" || { say "  git rev-parse HEAD di $LIVE gagal"; return 1; }
  [ "$head" = "$FROM_REV" ] || [ "$head" = "$TO_REV" ] || { say "  HEAD $LIVE = $head, bukan $FROM_REV maupun $TO_REV"; return 1; }
  git -C "$LIVE" cat-file -e "$TO_REV^{commit}" 2>/dev/null || { say "  rev $TO_REV tidak ada di repo live"; return 1; }
}

# 0 = semua perubahan ter-track di live adalah isi FROM/TO (sisa checkout terputus). Galat git atau
# nama berkas yang dikutip git (karakter aneh) = dianggap edit asing (fail-closed).
tracked_edits_ours() {
  local list p h a b foreign=()
  list="$(git -C "$LIVE" -c core.quotepath=off diff --no-renames --name-only HEAD --)" || { say "  git diff di $LIVE gagal; edit ter-track tidak bisa dinilai"; return 1; }
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    a="$(git -C "$LIVE" rev-parse -q --verify "$FROM_REV:$p" 2>/dev/null)" || a=""
    b="$(git -C "$LIVE" rev-parse -q --verify "$TO_REV:$p" 2>/dev/null)" || b=""
    if [ -e "$LIVE/$p" ] || [ -L "$LIVE/$p" ]; then
      h="$(git -C "$LIVE" hash-object -- "$p" 2>/dev/null)" || h=""
      [ -n "$h" ] && { [ "$h" = "$a" ] || [ "$h" = "$b" ]; } && continue
    else
      { [ -z "$a" ] || [ -z "$b" ]; } && continue
    fi
    foreign+=("$p")
  done <<<"$list"
  [ "${#foreign[@]}" = 0 ] && return 0
  say "  $LIVE punya ${#foreign[@]} edit ter-track yang bukan isi $FROM_REV maupun $TO_REV (git checkout -f akan menghapusnya): ${foreign[*]:0:10}"
  return 1
}

# .next + node_modules live = build TO (inode + isi), tanpa melihat git.
live_files_to() {
  [ "$(ino "$LIVE/.next")" = "$SRC_NEXT_INO" ] || { say "  $LIVE/.next bukan .next baru (inode $(ino "$LIVE/.next") ≠ $SRC_NEXT_INO)"; return 1; }
  next_is "$LIVE/.next" "$TO_BUILD" "$TO_REV" || return 1
  if [ "$SWAP_NM" = 1 ]; then
    [ "$(ino "$LIVE/node_modules")" = "$SRC_NM_INO" ] || { say "  $LIVE/node_modules bukan node_modules baru"; return 1; }
    nm_is "$LIVE/node_modules" "$TO_NM_SIG" || return 1
  else
    [ "$(ino "$LIVE/node_modules")" = "$LIVE_NM_INO" ] || { say "  $LIVE/node_modules bukan node_modules live"; return 1; }
    nm_is "$LIVE/node_modules" "$FROM_NM_SIG" || return 1
  fi
}

# Kembalikan live ke FROM (rev + .next + node_modules). Aman diulang.
# return 3 = pra-cek gagal, TIDAK ADA yang diubah; return 1 = gagal setelah mulai mengubah.
# Urutan: pra-cek semua (inode DAN isi) → tukar .next/node_modules (rename, tanpa ruang disk) →
# index.lock → git checkout -f → verifikasi penuh. git terakhir: bila gagal (disk penuh,
# index.lock), build lama sudah kembali di tempatnya dan recover berikutnya cukup mengulang git.
SB_NX=0 SB_NM=0
# Pra-cek pengembalian TANPA mengubah apa pun: 0 = bisa (SB_NX/SB_NM = perlu tukar), 3 = tidak.
swap_back_check() {
  local nx=0 nm=0 cur
  cur="$(ino "$LIVE/.next")"
  if [ "$cur" = "$LIVE_NEXT_INO" ]; then
    next_is "$LIVE/.next" "$FROM_BUILD" "$FROM_REV" || return 3
  elif [ "$cur" = "$SRC_NEXT_INO" ]; then
    [ "$(ino "$SRC/.next")" = "$LIVE_NEXT_INO" ] || { say "  .next lama (inode $LIVE_NEXT_INO) tidak ada di $SRC/.next (inode '$(ino "$SRC/.next")')"; return 3; }
    next_is "$SRC/.next" "$FROM_BUILD" "$FROM_REV" || return 3
    nx=1
  else
    say "  $LIVE/.next (inode '$cur') bukan .next lama ($LIVE_NEXT_INO) maupun baru ($SRC_NEXT_INO)"; return 3
  fi
  cur="$(ino "$LIVE/node_modules")"
  if [ "$cur" = "$LIVE_NM_INO" ]; then
    nm_is "$LIVE/node_modules" "$FROM_NM_SIG" || return 3
  elif [ "$SWAP_NM" = 1 ] && [ "$cur" = "$SRC_NM_INO" ]; then
    [ "$(ino "$SRC/node_modules")" = "$LIVE_NM_INO" ] || { say "  node_modules lama (inode $LIVE_NM_INO) tidak ada di $SRC/node_modules"; return 3; }
    nm_is "$SRC/node_modules" "$FROM_NM_SIG" || return 3
    nm=1
  else
    say "  $LIVE/node_modules (inode '$cur') tidak dikenali"; return 3
  fi
  git -C "$LIVE" cat-file -e "$FROM_REV^{commit}" 2>/dev/null || { say "  rev $FROM_REV tidak ada di repo live"; return 3; }
  if [ -e "$LIVE/.git/index.lock" ] && git_busy_on_live; then
    say "  $LIVE/.git/index.lock ada dan proses git masih bekerja di $LIVE; tidak disentuh"; return 3
  fi
  SB_NX=$nx SB_NM=$nm
}

swap_back() {
  local rc=0 nx nm
  say "LANGKAH: kembalikan live ke $FROM_REV ($FROM_BUILD); pra-cek direktori lama (inode + isi)"
  swap_back_check || rc=$?
  [ "$rc" = 0 ] || return 3
  nx=$SB_NX nm=$SB_NM
  say "  pra-cek lolos"
  TOUCHED=1
  if [ "$nx" = 1 ]; then
    say "  tukar balik .next ($SRC/.next ⇄ $LIVE/.next)"
    exchange_if .next "$SRC_NEXT_INO" || return 1
  fi
  if [ "$nm" = 1 ]; then
    say "  tukar balik node_modules"
    exchange_if node_modules "$SRC_NM_INO" || return 1
  fi
  if [ -e "$LIVE/.git/index.lock" ]; then
    say "  menghapus $LIVE/.git/index.lock sisa git yang terputus"
    rm -f -- "$LIVE/.git/index.lock" || return 1
  fi
  if ! tree_at "$LIVE" "$FROM_REV" >/dev/null; then
    git -C "$LIVE" checkout -q -f --detach "$FROM_REV" || { say "  git checkout -f $FROM_REV gagal (disk penuh? index.lock?); .next/node_modules lama SUDAH di live"; return 1; }
  fi
  # Verifikasi penuh: rev, tree bersih, identitas DAN isi direktori.
  live_is_from
}

# Journal hanya dihapus bila live di disk terbukti FROM (HEAD + BUILD_ID + inode).
drop_journal_from() {
  live_is_from >/dev/null || { say "PERINGATAN: live tidak terbukti di $FROM_REV ($FROM_BUILD); journal $JOURNAL dipertahankan"; return 1; }
  rm -f -- "$JOURNAL" || { say "PERINGATAN: journal $JOURNAL tidak bisa dihapus; hapus manual (live sudah kembali)"; return 1; }
}

backout_failed() { # kode-return-swap_back
  if [ "$1" = 3 ]; then
    say "pengembalian otomatis DIBATALKAN sebelum mengubah apa pun: direktori lama tidak utuh (lihat alasan di atas)"
    # Jalan pulih yang terbukti (recover --forward / manual C) dicetak on_exit: suggest_path.
  else
    say "pengembalian otomatis GAGAL di tengah jalan"
  fi
  exit 1 # on_exit: keadaan nyata + PEMULIHAN dari journal
}

# Gagal sebelum build baru terverifikasi: kembalikan, restart bila service sempat di-restart.
abort_swap() { # alasan restarted
  local rc=0
  say "GAGAL: $1"
  swap_back || rc=$?
  [ "$rc" = 0 ] || backout_failed "$rc"
  local msg="live dikembalikan ke $FROM_REV (BUILD_ID $FROM_BUILD), terverifikasi: rev, tree bersih, BUILD_ID + inode .next/node_modules"
  if [ "$2" = 1 ]; then
    if restart_verify "$FROM_BUILD"; then
      msg="$msg; service melayani $FROM_BUILD lagi"
    else
      drop_journal_from || exit 1
      FINISHED=1
      print_state
      say_final "=== selesai: GAGAL — $msg, TETAPI service tidak sehat setelah restart. Periksa: $SCTL_TXT status $SERVICE; ${SCTL_TXT/systemctl/journalctl} -u $SERVICE --since '$STARTED' ==="
      exit 1
    fi
  fi
  drop_journal_from || exit 1
  finish 1 "GAGAL ($1); $msg"
}

# .next lama (+ node_modules lama bila ditukar) ada di salah satu direktori (masing-masing boleh
# di direktori berbeda: SIGKILL di antara dua mv) dan isinya masih build lama.
old_intact() { # dir…
  local d nx=1 nm=1
  for d in "$@"; do
    [ "$(ino "$d/.next")" = "$LIVE_NEXT_INO" ] && next_is "$d/.next" "$FROM_BUILD" "$FROM_REV" >/dev/null && nx=0
    [ "$(ino "$d/node_modules")" = "$LIVE_NM_INO" ] && nm_is "$d/node_modules" "$FROM_NM_SIG" >/dev/null && nm=0
  done
  [ "$nx" = 0 ] && { [ "$SWAP_NM" = 0 ] || [ "$nm" = 0 ]; }
}

slot_desc() {
  if validate_slot "$PREV" >/dev/null 2>&1; then printf 'slot rollback = %s (%s)' "$SLOT_REV" "$SLOT_BUILD"
  else printf 'slot rollback tidak ada/tidak valid'; fi
}

finalize() {
  TOUCHED=1
  jwrite finalizing 1 || { say "PERINGATAN: journal tidak bisa ditandai finalizing"; return 1; }
  if [ "$MODE" = rollback ]; then
    # .next lama sudah di $PREV/.next (hasil tukar). Dicatat sebagai slot hanya bila isinya utuh.
    if old_intact "$PREV"; then
      say "LANGKAH: catat slot $PREV = $FROM_REV ($FROM_BUILD)"
      write_slot "$PREV" "$FROM_REV" "$FROM_BUILD" "$SWAP_NM" || { say "  slot $PREV/slot tidak bisa ditulis"; return 1; }
    else
      say "PERINGATAN: .next/node_modules lama di $PREV tidak utuh (isi diganti?); slot rollback dihapus, tidak dicatat"
      rm -f -- "$PREV/slot" || { say "  $PREV/slot tidak bisa dihapus"; return 1; }
      rm -f -- "$JOURNAL" || { say "  journal $JOURNAL tidak bisa dihapus"; return 1; }
      SLOT_MSG="slot rollback TIDAK tersedia (.next lama tidak utuh)"
      return 0
    fi
  elif [ "$(ino "$PREV/.next")" != "$LIVE_NEXT_INO" ]; then
    # .next lama ada di $SRC (belum dipindah) atau $STAGING (sudah). Isinya harus masih build lama;
    # bila tidak (build-dir dihapus/dibangun ulang), slot lama TIDAK diganti.
    if ! old_intact "$SRC" "$STAGING"; then
      say "PERINGATAN: .next/node_modules lama (inode $LIVE_NEXT_INO, $FROM_BUILD) tidak utuh di $SRC maupun $STAGING; slot rollback TIDAK dirotasi"
      rm -f -- "$JOURNAL" || { say "  journal $JOURNAL tidak bisa dihapus"; return 1; }
      SLOT_MSG="slot rollback TIDAK dirotasi; tetap: $(slot_desc)"
      return 0
    fi
    say "LANGKAH: siapkan slot baru di $STAGING"
    [ -d "$STAGING" ] || mkdir -- "$STAGING" || { say "  mkdir $STAGING gagal"; return 1; }
    if [ "$(ino "$SRC/.next")" = "$LIVE_NEXT_INO" ]; then
      mv -T -- "$SRC/.next" "$STAGING/.next" || { say "  mv $SRC/.next → $STAGING/.next gagal"; return 1; }
    fi
    [ "$(ino "$STAGING/.next")" = "$LIVE_NEXT_INO" ] || { say "  .next lama (inode $LIVE_NEXT_INO) tidak ditemukan di $SRC atau $STAGING"; return 1; }
    if [ "$SWAP_NM" = 1 ]; then
      if [ "$(ino "$SRC/node_modules")" = "$LIVE_NM_INO" ]; then
        mv -T -- "$SRC/node_modules" "$STAGING/node_modules" || { say "  mv node_modules lama → $STAGING gagal"; return 1; }
      fi
      [ "$(ino "$STAGING/node_modules")" = "$LIVE_NM_INO" ] || { say "  node_modules lama tidak ditemukan di $SRC atau $STAGING"; return 1; }
    fi
    write_slot "$STAGING" "$FROM_REV" "$FROM_BUILD" "$SWAP_NM" || { say "  $STAGING/slot tidak bisa ditulis"; return 1; }
    say "LANGKAH: tukar $STAGING ⇄ $PREV"
    if [ -e "$PREV" ]; then
      mv -T --exchange -- "$STAGING" "$PREV" || { say "  tukar $STAGING ⇄ $PREV gagal"; return 1; }
    else
      mv -T -- "$STAGING" "$PREV" || { say "  mv $STAGING → $PREV gagal"; return 1; }
    fi
  fi
  validate_slot "$PREV" || { say "  slot baru tidak valid"; return 1; }
  if [ -e "$STAGING" ]; then
    say "LANGKAH: hapus slot lama ($STAGING)"
    rm -rf -- "$STAGING" || say "PERINGATAN: $STAGING tidak terhapus penuh; dihapus pada deploy berikutnya"
  fi
  rm -f -- "$JOURNAL" || { say "  journal $JOURNAL tidak bisa dihapus"; return 1; }
  SLOT_MSG="slot rollback = $FROM_REV ($FROM_BUILD)"
}

finalize_or_report() {
  if ! finalize; then
    FINISHED=1
    print_state
    manual_steps finalizing
    say_final "=== selesai: GAGAL setelah build baru TERVERIFIKASI melayani ($TO_BUILD); slot rollback belum dirotasi — jalankan: deploy-swap.sh recover ==="
    exit 2
  fi
}

# --- preflight bersama ------------------------------------------------------------------------
preflight_live() {
  local out bid stamp
  [ -d "$LIVE/.git" ] || die "$LIVE bukan repo git"
  FROM_REV="$(git -C "$LIVE" rev-parse --verify -q HEAD)" || die "git rev-parse HEAD di $LIVE gagal"
  out="$(git -C "$LIVE" status --porcelain --untracked-files=no)" || die "git status di $LIVE gagal (dubious ownership? disk penuh?)"
  [ -z "$out" ] || die "$LIVE punya perubahan lokal pada file ter-track"
  bid="$(read1 "$LIVE/.next/BUILD_ID")" && is_build "$bid" || die "$LIVE/.next/BUILD_ID tidak ada/tidak valid"
  FROM_BUILD="$bid"
  [ -d "$LIVE/node_modules" ] || die "$LIVE/node_modules tidak ada"
  if [ -e "$LIVE/.next/HC_SOURCE_REV" ]; then
    stamp="$(read1 "$LIVE/.next/HC_SOURCE_REV")" || die "cap rev live tak terbaca"
    [ "$stamp" = "$FROM_REV" ] || die "live tidak konsisten: HEAD $FROM_REV tetapi .next dibangun dari $stamp"
  else
    say "PERINGATAN: $LIVE/.next tanpa cap HC_SOURCE_REV (build sebelum cap diperkenalkan)"
  fi
  LIVE_NEXT_INO="$(ino "$LIVE/.next")"; LIVE_NM_INO="$(ino "$LIVE/node_modules")"
  FROM_NM_SIG="$(nm_sig "$LIVE/node_modules")"
  [ "$FROM_NM_SIG" != tak-terbaca ] || die "$LIVE/node_modules/.package-lock.json tak terbaca"
  [ "$FROM_NM_SIG" != - ] || die "$LIVE/node_modules/.package-lock.json tidak ada: isi node_modules live tidak bisa dikenali saat pemulihan (sidik \"-\"); tidak ada yang ditukar"
  SNAPSHOT=1
}

# T5: build-dir harus milik uid skrip (root di produksi) seluruhnya dan tidak bisa ditulis grup/lainnya,
# supaya (a) git tidak pernah dijalankan root di repo milik user lain (config repo = eksekusi kode) dan
# (b) .next/node_modules yang ditukar ke live tidak bisa diubah user build setelah diverifikasi.
# Direktori milik hermes-build disiapkan dulu oleh hc-siapkan.sh (karantina + chown), bukan dipakai langsung.
owned_by_me() { # build-dir
  local root="$1" me="${HC_EXPECT_UID:-$(id -u)}" d bad
  for d in "$root" "$root/.git" "$root/.next" "$root/node_modules"; do
    [ -e "$d" ] && [ ! -L "$d" ] || die "$d tidak ada atau berupa symlink"
    [ "$(stat -c %u -- "$d")" = "$me" ] || die "$d bukan milik uid $me (T5: siapkan build-dir dengan hc-siapkan.sh, jangan pakai direktori user build langsung)"
    [ -z "$(find -P "$d" -maxdepth 0 -perm /022)" ] || die "$d bisa ditulis grup/lainnya"
  done
  bad="$(find -P "$root/.git" "$root/.next" "$root/node_modules" \( ! -uid "$me" -o \( -perm /022 ! -type l \) \) -print -quit 2>&1)" || die "isi build-dir tidak bisa diperiksa (find gagal: ${bad:0:200})"
  [ -z "$bad" ] || die "isi build-dir bukan milik uid $me atau bisa ditulis grup/lainnya: $bad"
}

check_same_fs() { # path…
  local d0 p d
  d0="$(dev "$LIVE")"
  for p in "$@"; do
    d="$(dev "$p")"
    [ -n "$d" ] && [ "$d" = "$d0" ] || die "$p tidak di filesystem yang sama dengan $LIVE (rename atomik butuh satu filesystem)"
  done
}

run_transaction() {
  say "dari=$FROM_REV ($FROM_BUILD) ke=$TO_REV ($TO_BUILD) sumber=$SRC node_modules_ditukar=$SWAP_NM"
  jwrite swapping 0 || die "journal $JOURNAL tidak bisa ditulis"
  JOURNAL_OURS=1
  say "--- bila skrip terputus mulai titik ini: ---"
  manual_steps swapping
  say "---"
  swap_in || abort_swap "tukar/checkout tidak lengkap" 0
  jwrite swapping 1 || abort_swap "journal tidak bisa diperbarui sebelum restart" 0
  restart_verify "$TO_BUILD" || abort_swap "build baru ($TO_BUILD) tidak terbukti melayani di :$PORT" 1
  finalize_or_report
  report_tail
  finish 0 "OK ($SLOT_MSG; rollback: deploy-swap.sh rollback)"
}

main() {
  local mode="${1:-}"
  STARTED="$(date '+%Y-%m-%d %H:%M:%S')"
  exec 3>&2 || exec 3>/dev/null # stderr asli (journal unit): cadangan bila laporan gagal ditulis di tengah jalan
  # A6: tanpa laporan tidak ada yang dikerjakan.
  if ! exec >>"$REPORT" 2>&1; then
    printf 'deploy-swap: laporan %s tidak bisa ditulis; berhenti tanpa melakukan apa pun\n' "$REPORT" >&2
    exit 2
  fi
  REPORT_OPEN=1
  trap on_exit EXIT
  say "=== $(date -u +%FT%TZ) deploy-swap $mode ${2:-} (pid $$) ==="

  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" # hanya dipakai unit user (lama)
  pilih_unit

  # A9: restart service akan membunuh skrip bila skrip ada di cgroup service itu.
  local cg
  cg="$(cat -- "$CGROUP_FILE")" || die "tidak bisa membaca $CGROUP_FILE untuk memastikan skrip di luar cgroup $SERVICE"
  if grep -qE "/${SERVICE//./\\.}\.service(/|$)" <<<"$cg"; then
    die "skrip berjalan di dalam cgroup $SERVICE.service; restart akan membunuhnya. Jalankan lewat systemd-run --collect (lihat kepala skrip)"
  fi

  # A7: satu instans.
  exec 9>>"$LOCK" || die "lock $LOCK tidak bisa dibuka"
  flock -n 9 || die "deploy-swap lain sedang berjalan (lock $LOCK dipegang); tidak ada yang dilakukan"

  local mv_help
  mv_help="$(mv --help 2>/dev/null)" || true # bukan `| grep -q`: dengan pipefail, SIGPIPE ke mv = gagal palsu
  [[ "$mv_help" == *--exchange* ]] || die "mv tidak mendukung --exchange (butuh coreutils ≥ 9.5)"

  if [ "$mode" = recover ]; then
    recover "${2:-}"
    return
  fi
  if [ -e "$JOURNAL" ]; then
    say "transaksi sebelumnya belum selesai ($JOURNAL):"
    sed 's/^/  /' -- "$JOURNAL" || true
    die "jalankan dulu: deploy-swap.sh recover"
  fi
  if [ -e "$STAGING" ]; then
    say "menghapus sisa $STAGING (slot lama dari deploy sebelumnya)"
    rm -rf -- "$STAGING" || die "$STAGING tidak bisa dihapus"
  fi

  case "$mode" in
    deploy)
      local build="${2:-}" out stamp
      [ -n "$build" ] && [ -d "$build/.git" ] || die "pakai: deploy <build-dir> (clone hermes-client)"
      build="$(cd "$build" && pwd -P)" || die "build-dir tidak bisa dibuka"
      [ "$build" != "$(cd "$LIVE" && pwd -P)" ] || die "build-dir tidak boleh direktori live"
      # S1: SEBELUM git pertama di build-dir (config repo milik user lain, mis. core.fsmonitor,
      # = eksekusi kode sebagai root bila safe.directory longgar).
      owned_by_me "$build"
      preflight_live
      MODE=deploy SRC="$build"
      TO_REV="$(git -C "$SRC" rev-parse --verify -q HEAD)" || die "git rev-parse HEAD di build-dir gagal"
      out="$(git -C "$SRC" status --porcelain --untracked-files=no)" || die "git status di build-dir gagal (dubious ownership? disk penuh?)"
      [ -z "$out" ] || die "build-dir punya perubahan lokal pada file ter-track"
      TO_BUILD="$(read1 "$SRC/.next/BUILD_ID")" && is_build "$TO_BUILD" || die "$SRC/.next/BUILD_ID tidak ada: jalankan npm run build di build-dir dulu"
      stamp="$(read1 "$SRC/.next/HC_SOURCE_REV")" || die "$SRC/.next/HC_SOURCE_REV tidak ada: build harus lewat npm run build (postbuild mengecap rev)"
      [ "$stamp" = "$TO_REV" ] || die "$SRC/.next/HC_SOURCE_REV=$stamp ≠ HEAD build-dir $TO_REV (build basi atau tree kotor saat build)"
      [ -d "$SRC/node_modules" ] || die "$SRC/node_modules tidak ada: jalankan npm ci di build-dir dulu"
      [ "$TO_BUILD" != "$FROM_BUILD" ] || die "BUILD_ID build-dir sama dengan live ($TO_BUILD): tidak ada yang ditukar"
      [ "$TO_REV" != "$FROM_REV" ] || say "PERINGATAN: rev sama ($TO_REV); hanya .next yang diganti"
      check_same_fs "$SRC" "$SRC/.next" "$SRC/node_modules" "$LIVE/.next" "$LIVE/node_modules" "$(dirname -- "$PREV")"
      if ! git -C "$LIVE" cat-file -e "$TO_REV^{commit}" 2>/dev/null; then
        git -C "$LIVE" fetch -q "$SRC" HEAD || die "rev $TO_REV tidak bisa diambil ke live"
        git -C "$LIVE" cat-file -e "$TO_REV^{commit}" || die "rev $TO_REV tetap tidak ada di live setelah fetch"
      fi
      local lock_from lock_to
      lock_from="$(git -C "$LIVE" rev-parse --verify -q "$FROM_REV:package-lock.json")" || die "package-lock.json tidak ada di $FROM_REV"
      lock_to="$(git -C "$LIVE" rev-parse --verify -q "$TO_REV:package-lock.json")" || die "package-lock.json tidak ada di $TO_REV"
      [ "$lock_from" = "$lock_to" ] && SWAP_NM=0 || SWAP_NM=1
      SRC_NEXT_INO="$(ino "$SRC/.next")"; SRC_NM_INO="" TO_NM_SIG="-"
      if [ "$SWAP_NM" = 1 ]; then
        SRC_NM_INO="$(ino "$SRC/node_modules")"; TO_NM_SIG="$(nm_sig "$SRC/node_modules")"
        [ "$TO_NM_SIG" != tak-terbaca ] || die "$SRC/node_modules/.package-lock.json tak terbaca"
        [ "$TO_NM_SIG" != - ] || die "$SRC/node_modules/.package-lock.json tidak ada (npm ci belum selesai?): isi node_modules build tidak bisa dikenali (sidik \"-\"); tidak ada yang ditukar"
      fi
      if [ -e "$PREV" ] && ! validate_slot "$PREV" >/dev/null; then
        say "PERINGATAN: slot lama $PREV tidak valid; akan diganti slot baru"
      fi
      run_transaction
      ;;
    rollback)
      preflight_live
      MODE=rollback SRC="$PREV"
      [ -d "$PREV" ] || die "slot rollback $PREV tidak ada"
      validate_slot "$PREV" || die "slot rollback $PREV tidak valid (lihat alasan di atas); tidak ada yang ditukar"
      TO_REV="$SLOT_REV" TO_BUILD="$SLOT_BUILD" SWAP_NM="$SLOT_NM"
      [ "$TO_BUILD" != "$FROM_BUILD" ] || die "slot berisi BUILD_ID yang sama dengan live ($TO_BUILD)"
      check_same_fs "$PREV" "$PREV/.next" "$LIVE/.next" "$LIVE/node_modules"
      [ "$SWAP_NM" = 0 ] || check_same_fs "$PREV/node_modules"
      SRC_NEXT_INO="$(ino "$PREV/.next")"; SRC_NM_INO="" TO_NM_SIG="-"
      if [ "$SWAP_NM" = 1 ]; then
        SRC_NM_INO="$(ino "$PREV/node_modules")"; TO_NM_SIG="$(nm_sig "$PREV/node_modules")"
        [ "$TO_NM_SIG" != tak-terbaca ] || die "$PREV/node_modules/.package-lock.json tak terbaca"
        [ "$TO_NM_SIG" != - ] || die "$PREV/node_modules/.package-lock.json tidak ada: isi node_modules slot tidak bisa dikenali (sidik \"-\"); tidak ada yang ditukar"
      fi
      run_transaction
      ;;
    *)
      die "mode harus: deploy <build-dir> | rollback | recover [--forward]"
      ;;
  esac
}

recover() { # [--forward]
  local fwd=0
  case "${1:-}" in
    "") ;;
    --forward) fwd=1 ;;
    *) die "pakai: recover [--forward]" ;;
  esac
  if [ ! -e "$JOURNAL" ]; then
    finish 0 "OK (tidak ada transaksi tertunda)"
  fi
  local rc=0
  jload || rc=$?
  if [ "$rc" != 0 ]; then
    # Journal rusak: run ini tidak mengubah apa pun, tetapi transaksi sebelumnya mungkin terputus
    # di tengah. Cetak keadaan nyata + cara menilainya; jangan klaim "sebelum langkah apa pun".
    say "isi journal:"
    sed 's/^/  /' -- "$JOURNAL" || true
    print_state
    say "PEMULIHAN manual (journal tidak bisa dipakai otomatis):"
    say " 1. live konsisten bila HEAD live = cap $LIVE/.next/HC_SOURCE_REV (bila ada), tree bersih, dan"
    say "    curl -s -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:$PORT/_next/static/\$(cat $LIVE/.next/BUILD_ID)/_buildManifest.js = 200"
    say "    (bila belum: $SCTL_TXT restart $SERVICE lalu ulangi curl). Konsisten → rm $JOURNAL."
    say " 2. tidak konsisten: cari .next yang BUILD_ID/HC_SOURCE_REV-nya cocok dengan HEAD live di direktori"
    say "    src= pada journal di atas, tukar dengan mv -T --exchange <src>/.next $LIVE/.next (atau"
    say "    git -C $LIVE checkout -q -f --detach <cap .next live>), restart, curl seperti di 1, lalu rm $JOURNAL."
    FINISHED=1
    say_final "=== selesai: GAGAL — journal $JOURNAL rusak; run ini TIDAK mengubah apa pun, tetapi transaksi sebelumnya mungkin terputus di tengah: nilai keadaan nyata di atas dan pulihkan manual ==="
    exit 1
  fi
  local phase; phase="$(jget phase)"
  MUTATED=1 JOURNAL_OURS=0
  say "memulihkan transaksi $MODE (fase $phase): dari=$FROM_REV ($FROM_BUILD) ke=$TO_REV ($TO_BUILD)"
  if [ "$fwd" = 1 ] || [ "$phase" = finalizing ]; then
    recover_forward "$phase"
  fi
  rc=0
  swap_back || rc=$?
  [ "$rc" = 0 ] || backout_failed "$rc"
  if ! restart_verify "$FROM_BUILD"; then
    drop_journal_from || exit 1
    FINISHED=1
    print_state
    say_final "=== selesai: GAGAL — file live dikembalikan ke $FROM_REV ($FROM_BUILD) dan terverifikasi, TETAPI service tidak sehat. Periksa: $SCTL_TXT status $SERVICE ==="
    exit 1
  fi
  drop_journal_from || exit 1
  report_tail
  finish 0 "OK (pemulihan: live dikembalikan ke $FROM_REV, BUILD_ID $FROM_BUILD melayani; slot rollback tidak berubah)"
}

# Pulih maju: live tetap di TO. Fase finalizing (build baru sudah terverifikasi) selalu lewat sini;
# fase swapping hanya dengan --forward (build baru belum pernah lolos verifikasi deploy).
recover_forward() { # fase
  local fix_git=0
  say "LANGKAH: pulih MAJU — live tetap $TO_REV ($TO_BUILD); pra-cek live utuh di sana"
  [ "$FWD_FAILED" != "$TO_BUILD" ] || say "PERINGATAN: recover --forward untuk $TO_BUILD sudah pernah gagal (fwd_failed di journal); dicoba lagi atas keputusan operator"
  if ! live_is_to; then
    if [ "$1" = swapping ] && forward_git_fixable; then
      fix_git=1
      say "  .next/node_modules live terbukti build baru (inode + isi); git checkout $TO_REV yang terputus akan diselesaikan"
    else
      say "  live tidak utuh di $TO_REV; pulih maju ditolak tanpa mengubah apa pun"
      exit 1 # on_exit: JALAN PULIH + langkah manual
    fi
  fi
  # index.lock sisa git yang terputus: tanpa ini deploy berikutnya gagal di `git checkout`.
  if [ -e "$LIVE/.git/index.lock" ]; then
    if git_busy_on_live; then
      say "  $LIVE/.git/index.lock ada dan proses git masih bekerja di $LIVE; pulih maju ditolak tanpa mengubah apa pun"
      exit 1
    fi
    TOUCHED=1
    say "  menghapus $LIVE/.git/index.lock sisa git yang terputus"
    rm -f -- "$LIVE/.git/index.lock" || { say "  $LIVE/.git/index.lock tidak bisa dihapus"; exit 1; }
  fi
  if [ "$fix_git" = 1 ]; then
    TOUCHED=1
    say "LANGKAH: git checkout $TO_REV di live (menyelesaikan tukar yang terputus)"
    git -C "$LIVE" checkout -q -f --detach "$TO_REV" || { say "  git checkout -f $TO_REV gagal (disk penuh? index.lock?)"; exit 1; }
    live_is_to || { say "  live tetap tidak utuh di $TO_REV setelah checkout"; exit 1; }
  fi
  if [ "$1" = swapping ]; then
    # restarted=0: transaksi terputus sebelum restart, jadi proses yang jalan = proses LAMA. Manifest
    # 200 darinya tidak membuktikan build baru (berkas statis bisa dibaca dari disk) → wajib restart.
    if [ "$(jget restarted)" = 1 ] && [ "$(probe /api/gw/health)" = 200 ] && [ "$(probe "/_next/static/$TO_BUILD/_buildManifest.js")" = 200 ]; then
      say "  service sudah melayani $TO_BUILD (health 200, manifest[$TO_BUILD] 200); tidak di-restart"
    elif ! restart_verify "$TO_BUILD"; then
      FINISHED=1
      FWD_FAILED="$TO_BUILD"
      jwrite swapping 1 || say "PERINGATAN: penanda fwd_failed=$TO_BUILD tidak bisa ditulis ke journal $JOURNAL"
      print_state
      suggest_path
      manual_steps swapping
      say_final "=== selesai: GAGAL — live utuh di $TO_REV tetapi $TO_BUILD tidak terbukti melayani (journal: fwd_failed=$TO_BUILD). Ikuti JALAN PULIH di atas (recover bila .next lama utuh, selain itu langkah C); ulangi recover --forward hanya bila service sudah diperbaiki ==="
      exit 1
    fi
  fi
  finalize_or_report
  report_tail
  finish 0 "OK (pemulihan maju: live $TO_REV ($TO_BUILD) melayani; $SLOT_MSG)"
}

# Seluruh isi dibaca sebelum dijalankan (main + exit di satu baris), jadi aman walau file
# ini ikut berubah saat `git checkout` di direktori live.
main "$@"; exit $?
