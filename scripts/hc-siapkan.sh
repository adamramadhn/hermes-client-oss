#!/usr/bin/env bash
# T5: langkah ROOT antara build non-root dan deploy-swap.sh. Tidak pernah menjalankan kode repo
# (tidak ada npm/node/next/git hook sebagai root) dan tidak pernah menjalankan git di direktori milik
# user lain. Dijalankan root dari salinan milik root (/usr/local/lib/hermes-client/hc-siapkan.sh):
#
#   systemd-run --collect --unit="hc-siapkan-$(date +%s)" \
#     /usr/local/lib/hermes-client/hc-siapkan.sh <rev-40-hex> [--ke <dir>] [--bukan-main]
#   journalctl -u hc-siapkan-… -f     # tunggu baris "SIAP: …" atau "GAGAL: …"
#
# Urutan:
#  1. rev = commit di mirror milik root $HC_SRC_REPO (diambil root dari GitHub) dan, kecuali
#     --bukan-main, leluhur refs/heads/main.
#  2. `systemctl start hermes-client-build@<rev>.service`: unit oneshot sebagai user hermes-build
#     (scripts/hc-build.sh: clone dari mirror, npm ci --ignore-scripts, lint, typecheck, test, build).
#     Hasil: /var/lib/hermes-build/keluar/<rev>/{.next,node_modules,rev}.
#  3. Diam: unit build tidak aktif dan TIDAK ada proses uid hermes-build (tidak ada fd terbuka yang
#     bisa mengubah pohon selama diperiksa). Pohon lalu dipindah (rename, filesystem sama) ke
#     $HC_KARANTINA/<rev> (root 0700): user build tidak bisa lagi menjangkaunya.
#  4. Periksa pohon beku: hanya .next/, node_modules/, rev; hanya berkas/direktori/symlink; semua
#     milik user build (berkas milik lain = hardlink); tanpa hardlink, setuid/setgid; symlink relatif
#     yang tetap di dalam pohon; BUILD_ID sah; cap .next/HC_SOURCE_REV = rev = isi berkas rev.
#  5. chown -R root:root, chmod u+rwX,go+rX,go-w (dibaca hermes-pwa sebagai "lainnya", tidak bisa
#     ditulis siapa pun selain root), lalu periksa ulang.
#  6. Direktori tujuan (bawaan $HC_INCOMING): clone milik root dari mirror, checkout rev, lalu
#     .next/node_modules dipindah ke dalamnya. Hasilnya build-dir untuk `deploy-swap.sh deploy`.
#
# Tujuan (bawaan `<live>.incoming`, `--ke` untuk langkah manual C deploy-swap: `<live>-pulih`) WAJIB
# tepat salah satu dari dua nama itu di direktori induk live (setelah symlink diselesaikan), tidak
# beririsan dengan live, slot, karantina, mirror, state build, atau `/`, dan bukan src= transaksi
# tertunda. Tujuan yang sudah ada hanya dihapus bila berpenanda `.hc-siapkan` (milik pemilik hasil)
# dari run sebelumnya; selain itu ditolak sebelum build.
# Satu instans dengan deploy-swap (flock lock yang sama). Tidak membaca berkas env/token apa pun.
set -euo pipefail
shopt -s inherit_errexit 2>/dev/null || true
umask 022

LIVE="${HC_LIVE:-/opt/hermes-client}"
PREV="${HC_PREV:-/opt/hermes-client.prev}"
LOCK="${HC_LOCK:-$PREV.lock}"
JOURNAL="$PREV.journal"
SRC_REPO="${HC_SRC_REPO:-/var/lib/hermes-client/src.git}"
BUILD_STATE="${HC_BUILD_STATE:-/var/lib/hermes-build}"
BUILD_USER="${HC_BUILD_USER:-hermes-build}"
BUILD_UNIT="${HC_BUILD_UNIT:-hermes-client-build}"
INCOMING="${HC_INCOMING:-/opt/hermes-client.incoming}"
KARANTINA="${HC_KARANTINA:-/opt/hermes-client.karantina}"
OWNER="${HC_OWNER:-0:0}"
PGREP="${HC_PGREP:-pgrep}"

say() { printf '%s\n' "$*"; }
die() { say "GAGAL: $*"; exit 1; }
is_rev() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }
is_build() { [[ "$1" =~ ^[A-Za-z0-9_-]{1,128}$ ]]; }
read1() { local v; v="$(head -n1 -- "$1" 2>/dev/null)" || return 1; printf '%s' "$v"; }
dev() { stat -c %d -- "$1" 2>/dev/null || true; }
real_dir() { [ -d "$1" ] && [ ! -L "$1" ]; }

REV="" DEST="" BUKAN_MAIN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ke) [ $# -ge 2 ] || die "--ke butuh direktori"; DEST="$2"; shift 2 ;;
    --bukan-main) BUKAN_MAIN=1; shift ;;
    -*) die "opsi tidak dikenal: $1" ;;
    *) [ -z "$REV" ] || die "rev hanya satu"; REV="$1"; shift ;;
  esac
done
is_rev "$REV" || die "pakai: hc-siapkan.sh <rev 40 hex> [--ke <dir>] [--bukan-main]"
DEST="${DEST:-$INCOMING}"
[[ "$DEST" == /* && "$DEST" != *$'\n'* ]] || die "tujuan harus path absolut"
[[ "$OWNER" =~ ^[0-9]+:[0-9]+$ ]] || die "HC_OWNER harus uid:gid numerik"
OWNER_UID="${OWNER%%:*}"
[ "$(id -u)" = "$OWNER_UID" ] || die "harus dijalankan sebagai uid $OWNER_UID (root di produksi)"
BUILD_UID="$(id -u -- "$BUILD_USER" 2>/dev/null)" || die "user build $BUILD_USER tidak ada"
[ "$BUILD_UID" != 0 ] || die "user build tidak boleh root"
[ "$BUILD_UID" != "$OWNER_UID" ] || [ -n "${HC_TEST_SAME_UID:-}" ] || die "user build tidak boleh sama dengan pemilik hasil"
say "=== $(date -u +%FT%TZ) hc-siapkan $REV ke $DEST (pid $$) ==="

exec 9>>"$LOCK" || die "lock $LOCK tidak bisa dibuka"
flock -n 9 || die "deploy-swap/hc-siapkan lain sedang berjalan (lock $LOCK dipegang)"

# Transaksi tertunda: jangan sentuh direktori yang dicatat journal sebagai sumber.
canon() { realpath -m -- "$1"; }
# a dan b sama, atau salah satu di bawah yang lain (setelah symlink diselesaikan).
beririsan() {
  local a b
  a="$(canon "$1")" b="$(canon "$2")"
  [ "$a" = "$b" ] || [ "$a" = / ] || [ "$b" = / ] || [[ "$a" == "$b"/* ]] || [[ "$b" == "$a"/* ]]
}
PENANDA=.hc-siapkan
# Tujuan sah: <induk live>/<nama live>.incoming atau -pulih, tak beririsan dengan apa pun yang penting,
# dan bila sudah ada: direktori asli milik pemilik hasil dengan penanda hc-siapkan.
cek_tujuan() {
  local d="$1" c base induk x
  c="$(canon "$d")"; induk="$(canon "$(dirname -- "$LIVE")")"; base="$(basename -- "$LIVE")"
  [ "$(dirname -- "$c")" = "$induk" ] || die "tujuan $d harus langsung di $induk"
  case "$(basename -- "$c")" in "$base.incoming" | "$base-pulih") ;; *) die "nama tujuan harus $base.incoming atau $base-pulih (didapat $(basename -- "$c"))" ;; esac
  for x in "$LIVE" "$PREV" "$KARANTINA" "$SRC_REPO" "$BUILD_STATE" "$JOURNAL" "$LOCK"; do
    ! beririsan "$c" "$x" || die "tujuan $d beririsan dengan $x"
  done
  if [ -e "$d" ] || [ -L "$d" ]; then
    real_dir "$d" && [ "$(stat -c %u -- "$d")" = "$OWNER_UID" ] || die "$d ada tetapi bukan direktori milik uid $OWNER_UID; tidak dihapus"
    [ -f "$d/$PENANDA" ] && [ ! -L "$d/$PENANDA" ] && [ "$(stat -c %u -- "$d/$PENANDA")" = "$OWNER_UID" ] \
      || die "$d ada tanpa penanda $PENANDA (bukan hasil hc-siapkan); tidak dihapus"
  fi
}
if [ -e "$JOURNAL" ]; then
  jsrc="$(sed -n 's/^src=//p;' -- "$JOURNAL" | head -n1)" || jsrc=""
  [ -n "$jsrc" ] || die "journal $JOURNAL ada tetapi src= tak terbaca; jalankan deploy-swap.sh recover dulu"
  [ "$(canon "$jsrc")" != "$(canon "$DEST")" ] || die "$DEST adalah src= transaksi tertunda ($JOURNAL); jalankan deploy-swap.sh recover, atau pakai --ke <dir lain> untuk langkah manual C"
  say "PERINGATAN: ada transaksi tertunda ($JOURNAL, src=$jsrc); $DEST bukan sumbernya, lanjut (langkah manual C)"
fi
cek_tujuan "$DEST"
for x in "$LIVE" "$PREV" "$SRC_REPO" "$BUILD_STATE"; do
  ! beririsan "$KARANTINA" "$x" || die "karantina $KARANTINA beririsan dengan $x"
done

# 1. rev di mirror milik root.
real_dir "$SRC_REPO" || die "mirror $SRC_REPO tidak ada"
[ "$(stat -c %u -- "$SRC_REPO")" = "$OWNER_UID" ] || die "mirror $SRC_REPO bukan milik uid $OWNER_UID"
# Mirror dibaca hermes-build (clone lokal tanpa verifikasi hash): tak boleh ada isi yang bisa diubah
# selain oleh pemilik hasil (milik uid lain, atau bisa ditulis grup/lainnya → refs/objek bisa ditukar).
bad="$(find -P "$SRC_REPO" \( ! -uid "$OWNER_UID" -o \( -perm /022 ! -type l \) \) -print -quit 2>&1)" \
  || die "mirror $SRC_REPO tidak bisa diperiksa: ${bad:0:200}"
[ -z "$bad" ] || die "mirror $SRC_REPO punya isi bukan milik uid $OWNER_UID atau bisa ditulis grup/lainnya: $bad"
git -C "$SRC_REPO" cat-file -e "$REV^{commit}" 2>/dev/null || die "rev $REV tidak ada di $SRC_REPO (git -C $SRC_REPO fetch dulu)"
if [ "$BUKAN_MAIN" = 0 ]; then
  git -C "$SRC_REPO" merge-base --is-ancestor "$REV" refs/heads/main 2>/dev/null \
    || die "rev $REV bukan leluhur refs/heads/main di $SRC_REPO (pakai --bukan-main bila memang disengaja)"
fi

# 2. build sebagai hermes-build.
UNIT="$BUILD_UNIT@$REV.service"
say "LANGKAH: build $UNIT (user $BUILD_USER) …"
if ! systemctl start "$UNIT"; then
  die "build gagal; log: journalctl -u $UNIT --no-pager | tail -n 80"
fi

# 3. diam + karantina.
state="$(systemctl show -p ActiveState --value "$UNIT" 2>/dev/null)" || state="?"
case "$state" in inactive | failed) ;; *) die "unit $UNIT masih $state" ;; esac
prc=0; procs="$("$PGREP" -u "$BUILD_UID" 2>/dev/null)" || prc=$?
case "$prc" in
  1) ;;
  0) die "masih ada proses uid $BUILD_USER ($(printf '%s' "$procs" | tr '\n' ' ')): pohon build belum beku" ;;
  *) die "pgrep gagal (exit $prc): tidak bisa memastikan user build diam" ;;
esac
real_dir "$BUILD_STATE" && real_dir "$BUILD_STATE/keluar" || die "$BUILD_STATE/keluar tidak ada atau symlink"
OUT="$BUILD_STATE/keluar/$REV"
real_dir "$OUT" || die "hasil build $OUT tidak ada atau symlink"
[ -d "$(dirname -- "$KARANTINA")" ] || die "induk $KARANTINA tidak ada"
if [ -e "$KARANTINA" ] || [ -L "$KARANTINA" ]; then
  real_dir "$KARANTINA" && [ "$(stat -c %u -- "$KARANTINA")" = "$OWNER_UID" ] || die "$KARANTINA bukan direktori milik uid $OWNER_UID"
else
  mkdir -m 0700 -- "$KARANTINA" || die "mkdir $KARANTINA gagal"
fi
chmod 0700 -- "$KARANTINA"
d0="$(dev "$OUT")"
[ -n "$d0" ] && [ "$d0" = "$(dev "$KARANTINA")" ] && [ "$d0" = "$(dev "$(dirname -- "$DEST")")" ] \
  || die "$OUT, $KARANTINA, dan induk $DEST harus satu filesystem (rename, tanpa salin)"
T="$KARANTINA/$REV"
rm -rf -- "${KARANTINA:?}"/* "${KARANTINA:?}"/.[!.]* 2>/dev/null || true
[ ! -e "$T" ] || die "$T tidak bisa dibersihkan"
mv -T -- "$OUT" "$T" || die "mv $OUT → $T gagal"
say "LANGKAH: hasil build dikarantina di $T"

# 4. periksa pohon beku.
periksa() {
  local n bad l tgt res top
  top="$(cd -- "$T" && pwd -P)"
  n="$(find -P "$T" -mindepth 1 -maxdepth 1 -printf '%f\n' | LC_ALL=C sort | tr '\n' ' ')"
  [ "$n" = ".next node_modules rev " ] || { say "  isi teratas harus tepat .next node_modules rev, didapat: $n"; return 1; }
  real_dir "$T/.next" && real_dir "$T/node_modules" && [ -f "$T/rev" ] && [ ! -L "$T/rev" ] || { say "  .next/node_modules/rev bukan direktori/berkas biasa"; return 1; }
  bad="$(find -P "$T" ! -type f ! -type d ! -type l -print -quit)"
  [ -z "$bad" ] || { say "  berkas khusus (fifo/socket/perangkat): $bad"; return 1; }
  bad="$(find -P "$T" ! -uid "$BUILD_UID" -print -quit)"
  [ -z "$bad" ] || { say "  bukan milik $BUILD_USER (hardlink ke berkas lain?): $bad"; return 1; }
  bad="$(find -P "$T" -type f -links +1 -print -quit)"
  [ -z "$bad" ] || { say "  hardlink: $bad"; return 1; }
  bad="$(find -P "$T" -perm /6000 -print -quit)"
  [ -z "$bad" ] || { say "  setuid/setgid: $bad"; return 1; }
  while IFS= read -r -d '' l; do
    tgt="$(readlink -- "$l")" || { say "  symlink tak terbaca: $l"; return 1; }
    [[ "$tgt" != /* ]] || { say "  symlink absolut: $l -> $tgt"; return 1; }
    res="$(realpath -m -- "$(dirname -- "$l")/$tgt")" || { say "  symlink tak bisa diselesaikan: $l"; return 1; }
    case "$res" in "$top"/*) ;; *) say "  symlink keluar pohon: $l -> $tgt"; return 1 ;; esac
  done < <(find -P "$T" -type l -print0)
  BUILD_ID="$(read1 "$T/.next/BUILD_ID")" && is_build "$BUILD_ID" || { say "  .next/BUILD_ID tidak ada/tidak sah"; return 1; }
  [ "$(read1 "$T/.next/HC_SOURCE_REV" || true)" = "$REV" ] || { say "  cap .next/HC_SOURCE_REV ≠ $REV"; return 1; }
  [ "$(read1 "$T/rev" || true)" = "$REV" ] || { say "  berkas rev ≠ $REV"; return 1; }
  [ -s "$T/node_modules/.package-lock.json" ] || { say "  node_modules/.package-lock.json tidak ada"; return 1; }
}
BUILD_ID=""
periksa || die "pohon build $T ditolak (lihat alasan di atas); tidak ada yang dipasang"

# 5. kepemilikan root, tak bisa ditulis selain root.
chown -R -h -- "$OWNER" "$T" || die "chown $T gagal"
chmod -R u+rwX,go+rX,go-w -- "$T" || die "chmod $T gagal"
bad="$(find -P "$T" \( ! -uid "$OWNER_UID" -o \( -perm /022 ! -type l \) -o -perm /6000 \) -print -quit)"
[ -z "$bad" ] || die "setelah chown/chmod masih ada yang bukan milik $OWNER_UID atau bisa ditulis: $bad"
say "LANGKAH: pohon diperiksa dan dimiliki $OWNER (BUILD_ID $BUILD_ID)"

# 6. build-dir milik root.
cek_tujuan "$DEST" # diulang: keadaan bisa berubah selama build
if [ -e "$DEST" ]; then
  rm -rf -- "$DEST" || die "$DEST lama tidak bisa dihapus"
fi
git clone -q --no-checkout --no-hardlinks -- "$SRC_REPO" "$DEST" || die "git clone $SRC_REPO → $DEST gagal"
printf 'hc-siapkan %s\n' "$REV" >"$DEST/$PENANDA" || die "penanda $DEST/$PENANDA tidak bisa ditulis"
git -C "$DEST" -c advice.detachedHead=false checkout -q --detach "$REV" || die "checkout $REV di $DEST gagal"
[ "$(git -C "$DEST" rev-parse --verify -q HEAD)" = "$REV" ] || die "HEAD $DEST ≠ $REV"
[ -z "$(git -C "$DEST" status --porcelain --untracked-files=no)" ] || die "$DEST tidak bersih"
mv -T -- "$T/.next" "$DEST/.next" || die "mv .next → $DEST gagal"
mv -T -- "$T/node_modules" "$DEST/node_modules" || die "mv node_modules → $DEST gagal"
rm -rf -- "$T"
say "SIAP: rev=$REV build_id=$BUILD_ID build-dir=$DEST"
say "  berikutnya: systemd-run --collect --unit=hc-deploy-\$(date +%s) $(dirname -- "$(readlink -f -- "$0")")/deploy-swap.sh deploy $DEST"
