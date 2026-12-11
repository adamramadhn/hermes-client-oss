#!/usr/bin/env bash
# T5 (migrasi satu kali, ROOT): salin data vault PWA antara vault lama milik root dan vault baru milik
# hermes-pwa, tanpa pernah mengikuti symlink di direktori yang bisa ditulis hermes-pwa.
#
#   t5-vault.sh ke-pwa    saat cutover: /root/.hermes/vault → /var/lib/hermes-pwa/vault
#   t5-vault.sh ke-root   rollback:        /var/lib/hermes-pwa/vault → /root/.hermes/vault
#
# Ancaman (review #17 W1): proses PWA yang disusupi bisa mengganti `vault` atau `vault/pwa-secrets` di
# StateDirectory-nya dengan symlink (mis. ke /etc atau /root/.ssh). Root yang lalu `install -d`/chown
# atau menyalin glob dari sana akan mengubah/menyalin TARGET symlink. Karena itu:
#   - kedua arah mensyaratkan TIDAK ada proses uid hermes-pwa (pohon beku, tak ada race);
#   - setiap direktori yang disentuh diperiksa: direktori asli (bukan symlink) dengan pemilik yang diharapkan;
#   - ke-pwa tidak menulis ke vault lama milik PWA: vault yang sudah ada (sisa run/start sebelumnya)
#     dipindah utuh (rename, tidak mengikuti symlink) ke $C/vault-<waktu>, lalu vault baru dibuat;
#   - berkas hanya diambil lewat `find -P … -maxdepth 1 -type f` (berkas biasa, bukan symlink) dengan
#     pemilik sumber yang diharapkan; tujuan selalu direktori yang baru dibuat/diperiksa milik root/PWA.
# Pengulangan (W2): ke-pwa menolak bila penanda cutover sudah ada (vault hidup tak boleh ditimpa salinan
# basi) dan menulis penanda di akhir; ke-root menolak tanpa penanda dan, SEGERA setelah salinan balik
# sukses, memindah penanda ke `<penanda>.dibalik-<waktu>`: ke-root kedua selalu STOP, apa pun nasib
# langkah rollback berikutnya (unit lama yang sudah menulis data baru tak pernah ditimpa salinan basi).
# ledger-push.lock.* tidak pernah disalin (pemegangnya proses lama).
#
# Catatan: ke-root membawa isi yang DITULIS PWA (langganan push, link T3, pwa-secrets/) ke vault root
# yang dibaca Hermes. Isinya data tak tepercaya bila PWA pernah disusupi (bukan path/symlink, hanya isi).
set -euo pipefail
umask 077

V="${HC_T5_VAULT_LAMA:-/root/.hermes/vault}"
N="${HC_T5_PWA_HOME:-/var/lib/hermes-pwa}"
C="${HC_T5_CADANGAN:-/root/hc-t5/cadangan}"
PENANDA="${HC_T5_PENANDA:-/root/hc-t5/cutover.selesai}"
PWA_USER="${HC_PWA_USER:-hermes-pwa}"
ROOT_OWNER="${HC_ROOT_OWNER:-0:0}"
PGREP="${HC_PGREP:-pgrep}"
BERKAS_KE_PWA=(pwa-push-subs.json ledger-push-state.json ledger-push-status.json pwa-t3-links.json pwa-widget-token)
BERKAS_KE_ROOT=(pwa-push-subs.json ledger-push-state.json ledger-push-status.json pwa-t3-links.json)

say() { printf '%s\n' "$*"; }
die() { say "STOP: $*"; exit 1; }

[[ "$ROOT_OWNER" =~ ^([0-9]+):([0-9]+)$ ]] || die "HC_ROOT_OWNER harus uid:gid"
ROOT_UID="${BASH_REMATCH[1]}" ROOT_GID="${BASH_REMATCH[2]}"
PWA_UID="$(id -u -- "$PWA_USER")" || die "user $PWA_USER tidak ada"
PWA_GID="$(id -g -- "$PWA_USER")"

# Direktori asli (bukan symlink) milik uid yang diharapkan, tak bisa ditulis grup/lainnya.
dir_asli() { # path uid
  [ -d "$1" ] && [ ! -L "$1" ] || die "$1 bukan direktori asli (tidak ada atau symlink)"
  [ "$(stat -c %u -- "$1")" = "$2" ] || die "$1 bukan milik uid $2"
  [ -z "$(find -P "$1" -maxdepth 0 -perm /022)" ] || die "$1 bisa ditulis grup/lainnya"
}
# Berkas biasa (bukan symlink) bernama $2 langsung di dalam $1, milik uid $3; kosong bila tidak ada.
berkas_asli() { # dir nama uid
  find -P "$1" -mindepth 1 -maxdepth 1 -type f -name "$2" -uid "$3" -links 1 -print -quit
}
pwa_diam() {
  local rc=0
  "$PGREP" -u "$PWA_UID" >/dev/null 2>&1 || rc=$?
  case "$rc" in
    1) ;;
    0) die "masih ada proses uid $PWA_USER; hentikan unit PWA dulu" ;;
    *) die "pgrep gagal (exit $rc): tidak bisa memastikan $PWA_USER diam" ;;
  esac
}

ke_pwa() {
  [ ! -e "$PENANDA" ] || die "penanda $PENANDA sudah ada: cutover pernah selesai; vault baru TIDAK ditimpa (rollback dulu bila perlu)"
  pwa_diam
  dir_asli "$V" "$ROOT_UID"
  dir_asli "$C" "$ROOT_UID"
  # Semua pemeriksaan sebelum menulis apa pun: STOP tidak meninggalkan salinan sebagian.
  if [ -e "$V/pwa-secrets" ] || [ -L "$V/pwa-secrets" ]; then dir_asli "$V/pwa-secrets" "$ROOT_UID"; fi
  if [ -e "$N" ] || [ -L "$N" ]; then dir_asli "$N" "$PWA_UID"
  else install -d -o "$PWA_UID" -g "$PWA_GID" -m 0700 -- "$N"; fi
  if [ -e "$N/vault" ] || [ -L "$N/vault" ]; then
    local sisa; sisa="$C/vault-$(date -u +%Y%m%dT%H%M%SZ)-$$"
    mv -T -- "$N/vault" "$sisa" # rename: symlink dipindah sebagai symlink, targetnya tak tersentuh
    say "vault baru lama disingkirkan ke $sisa"
  fi
  install -d -o "$PWA_UID" -g "$PWA_GID" -m 0700 -- "$N/vault"
  local f s
  for f in "${BERKAS_KE_PWA[@]}"; do
    s="$(berkas_asli "$V" "$f" "$ROOT_UID")"
    if [ -n "$s" ]; then install -o "$PWA_UID" -g "$PWA_GID" -m 0600 -- "$s" "$N/vault/$f"; say "  salin $f"
    elif [ -e "$V/$f" ] || [ -L "$V/$f" ]; then say "  LEWATI $f (bukan berkas biasa milik root / hardlink)"; fi
  done
  if [ -d "$V/pwa-secrets" ]; then
    install -d -o "$PWA_UID" -g "$PWA_GID" -m 0700 -- "$N/vault/pwa-secrets"
    while IFS= read -r -d '' s; do
      install -o "$PWA_UID" -g "$PWA_GID" -m 0600 -- "$s" "$N/vault/pwa-secrets/${s##*/}"
      say "  salin pwa-secrets/${s##*/}"
    done < <(find -P "$V/pwa-secrets" -mindepth 1 -maxdepth 1 -type f -uid "$ROOT_UID" -links 1 -print0)
  fi
  printf 'cutover %s\n' "$(date -u +%FT%TZ)" >"$PENANDA"
  say "OK ke-pwa (penanda $PENANDA)"
}

ke_root() {
  [ -f "$PENANDA" ] || die "penanda $PENANDA tidak ada: tidak ada data cutover untuk disalin balik"
  pwa_diam
  dir_asli "$N" "$PWA_UID"
  dir_asli "$N/vault" "$PWA_UID"
  dir_asli "$V" "$ROOT_UID"
  if [ -e "$N/vault/pwa-secrets" ] || [ -L "$N/vault/pwa-secrets" ]; then dir_asli "$N/vault/pwa-secrets" "$PWA_UID"; fi
  if [ -e "$V/pwa-secrets" ] || [ -L "$V/pwa-secrets" ]; then dir_asli "$V/pwa-secrets" "$ROOT_UID"; fi
  local f s
  for f in "${BERKAS_KE_ROOT[@]}"; do
    s="$(berkas_asli "$N/vault" "$f" "$PWA_UID")"
    if [ -n "$s" ]; then install -o "$ROOT_UID" -g "$ROOT_GID" -m 0600 -- "$s" "$V/$f"; say "  salin balik $f"
    elif [ -e "$N/vault/$f" ] || [ -L "$N/vault/$f" ]; then say "  LEWATI $f (bukan berkas biasa milik $PWA_USER / hardlink)"; fi
  done
  if [ -d "$N/vault/pwa-secrets" ]; then
    [ -d "$V/pwa-secrets" ] || install -d -o "$ROOT_UID" -g "$ROOT_GID" -m 0700 -- "$V/pwa-secrets"
    while IFS= read -r -d '' s; do
      install -o "$ROOT_UID" -g "$ROOT_GID" -m 0600 -- "$s" "$V/pwa-secrets/${s##*/}"
      say "  salin balik pwa-secrets/${s##*/}"
    done < <(find -P "$N/vault/pwa-secrets" -mindepth 1 -maxdepth 1 -type f -uid "$PWA_UID" -links 1 -print0)
  fi
  local dibalik; dibalik="$PENANDA.dibalik-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  mv -T -- "$PENANDA" "$dibalik"
  say "OK ke-root (penanda dipindah ke $dibalik)"
}

case "${1:-}" in
  ke-pwa) ke_pwa ;;
  ke-root) ke_root ;;
  *) die "pakai: t5-vault.sh ke-pwa|ke-root" ;;
esac
