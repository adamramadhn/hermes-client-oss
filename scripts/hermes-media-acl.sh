#!/bin/bash
# K3: menormalkan ACL store lampiran Hermes agar terbaca hermes-pwa (docs/t5-non-root.md K3).
# Dijalankan root oleh hermes-media-acl.service (dipicu .path saat isi store berubah, dan .timer
# sebagai jaring pengaman). Tidak mengubah mode, pemilik, atau isi berkas.
#
# Pemakaian: hermes-media-acl.sh DIR [--penuh]
#   Env: HC_MEDIA_ACL_USER (bawaan hermes-pwa), STATE_DIRECTORY (diisi systemd; tempat penanda),
#        HC_MEDIA_ACL_SUMBER (path store di HOST; bawaan DIR), HC_MEDIA_ACL_JEDA (detik antar-
#        lintasan, bawaan "0 1 2"), HC_MEDIA_ACL_PENUH_MENIT (lintasan penuh bila lintasan penuh
#        terakhir lebih tua dari ini; bawaan 1440), TRIGGER_UNIT (diisi systemd).
# Keluar: 0 = selesai / dilewati (store tidak ada, atau anomali symlink: PERINGATAN di stderr);
#         1 = ada entri yang gagal dinormalkan (selain hilang/ENOENT) — penanda TIDAK dimajukan;
#         2 = argumen salah.
#
# Mengapa perlu: Hermes membuat <64hex>/ 0700 dan berkas 0600 (mkdtemp/mkstemp). Mode eksplisit
# membuat mask ACL `---`, jadi entri `user:hermes-pwa` (juga dari default ACL) tidak efektif.
# setfacl `u:hermes-pwa:r-x` (direktori) / `u:hermes-pwa:r--` (berkas) TANPA `m::` menghitung ulang
# mask = gabungan entri kelas grup: hermes-pwa jadi efektif r-x / r--, izin grup yang ada tidak
# dipotong (mask eksplisit `rX` akan memotong grup rw → r). Bukan `rX` untuk berkas: berkas mewarisi
# `user:hermes-pwa:r-x` dari default ACL direktori, dan `X` mempertahankan x yang sudah ada → gambar
# jadi bisa dieksekusi hermes-pwa. setfacl yang tidak mengubah ACL tidak menyentuh ctime, jadi
# lintasan inkremental berbasis ctime tidak memproses entri yang sama berulang-ulang.
#
# Yang TIDAK pernah disentuh: symlink, berkas dengan hardlink > 1 (inode bisa saja berkas di luar
# store, mis. rahasia di /root), soket/FIFO/perangkat. Lapisannya:
#   1. `find -P` tidak pernah menelusuri symlink, jadi tidak ada path yang melewati symlink;
#   2. `setfacl -P` melewati argumen yang berupa symlink. CATATAN: -P TIDAK melindungi symlink di
#      TENGAH path (`store/x/f` dengan x → /luar tetap mengubah /luar/f; diuji) — karena itu (1);
#   3. namespace unit: dari /root hanya store yang terlihat, sisanya read-only (EROFS) — ini
#      membatasi symlink, TIDAK membatasi hardlink: hardlink di store menunjuk inode di mana pun pada
#      sistem berkas yang sama, dan setxattr berlaku pada inode itu.
#   4. store atau induknya symlink: BindPaths= men-chase sumber (target di-bind RW dan di namespace
#      `[ -L ]` false). Unit menolak lewat AssertPathIsSymbolicLink=!; skrip memeriksa lagi:
#      realpath (tanpa namespace) dan FSROOT bind = HC_MEDIA_ACL_SUMBER (di namespace) → lewati.
# Celah sisa (TOCTOU): entri diganti symlink/hardlink antara find (`-links 1`) dan setfacl, atau
# store diganti symlink. Semuanya butuh penulis store = root (Hermes): bukan eskalasi dari
# hermes-pwa, tetapi lapis 3 tidak menahan perubahan inode lewat hardlink.
#
# Inkremental: hanya entri tingkat-atas (<64hex>/ atau berkas) yang ctime-nya lebih baru dari
# penanda lintasan sebelumnya, diproses beserta isinya. Menambah/rename/hapus entri di <64hex>/
# mengubah ctime <64hex>/, dan rename tmp-dir ke dalam store mengubah ctime dir itu. Penanda dibuat
# 2 detik sebelum lintasan dimulai (resolusi stempel waktu kasar) → tumpang-tindih, tak ada celah.
# Tanpa penanda (pertama kali / setelah STATE_DIRECTORY hilang) atau --penuh: seluruh store.
# Lintasan penuh juga dijalankan bila lintasan penuh SUKSES terakhir > HC_MEDIA_ACL_PENUH_MENIT
# (bawaan sehari; penanda-penuh): menangkap chmod belakangan pada berkas di <64hex>/ lama, yang tidak
# mengubah ctime entri tingkat-atas. Dipicu .timer tiap menit, jadi paling lambat ±1 hari + 1 menit.
# Gagal (selain ENOENT: entri hilang di tengah pemindaian) → penanda tidak dimajukan, keluar 1, tidak
# mencetak "dinormalkan": run berikutnya mengulang dari penanda lama.
#
# Lintasan berulang (HC_MEDIA_ACL_JEDA): watch .path ada di DIR saja; berkas yang ditulis ke
# <64hex>/ SETELAH dir itu dibuat tidak memicu event, dan systemd melepas watch selama service
# berjalan (path.c: path_enter_running → path_unwatch). Lintasan pada t=0,1,3 dtk menangkap
# keduanya; sisa celah (perubahan di milidetik terakhir, unggahan ulang ke <64hex>/ yang sudah
# ada) ditangkap .timer. Bila dipicu .timer: satu lintasan saja.
set -euo pipefail
# Pesan galat setfacl dan find dicocokkan (ENOENT): paksa locale C.
export LC_ALL=C

D=${1:?pemakaian: hermes-media-acl.sh DIR [--penuh]}
MODE=${2:-}
U=${HC_MEDIA_ACL_USER:-hermes-pwa}
S=${STATE_DIRECTORY:-/var/lib/hermes-media-acl}
SUMBER=${HC_MEDIA_ACL_SUMBER:-$D}
PENUH_MENIT=${HC_MEDIA_ACL_PENUH_MENIT:-1440}
read -r -a JEDA <<<"${HC_MEDIA_ACL_JEDA:-0 1 2}"
case "${TRIGGER_UNIT:-}" in *.timer) JEDA=(0) ;; esac
case "$MODE" in "" | --penuh) ;; *) echo "argumen tak dikenal: $MODE" >&2; exit 2 ;; esac
case "$PENUH_MENIT" in "" | *[!0-9]*) echo "HC_MEDIA_ACL_PENUH_MENIT bukan bilangan: $PENUH_MENIT" >&2; exit 2 ;; esac

getent passwd "$U" >/dev/null || { echo "user $U tidak ada" >&2; exit 1; }
install -d -m 0700 -- "$S"
PENANDA=$S/penanda
PENANDA_PENUH=$S/penanda-penuh

# Store tidak ada (mis. Hermes belum pernah menerima lampiran): "lewati" SEKALI per keadaan, bukan
# tiap menit dari timer.
if [ ! -e "$D" ] && [ ! -L "$D" ]; then
  if [ ! -e "$S/lewati" ]; then echo "lewati: $D tidak ada"; : >"$S/lewati"; fi
  exit 0
fi
rm -f -- "$S/lewati"

peringatan() {
  echo "PERINGATAN: lewati $D: $*" >&2
  exit 0
}
# S2a: store atau induknya symlink.
[ ! -L "$D" ] && [ -d "$D" ] || peringatan "bukan direktori (atau symlink)"
asli=$(realpath -e -- "$D")
[ "$asli" = "$D" ] || peringatan "store atau induknya symlink (→ $asli)"
# Di namespace unit, DIR adalah titik bind; BindPaths= men-chase symlink sumber di host, jadi
# realpath di sini tidak melihatnya. Sumber bind (FSROOT, relatif ke akar sistem berkasnya) harus
# path store di host. Bila DIR bukan titik mount (dijalankan langsung di host), realpath sudah cukup.
if [ "$(findmnt -n -o TARGET --target "$D")" = "$D" ]; then
  fsroot=$(findmnt -n -o FSROOT --target "$D")
  akar=$(findmnt -n -o FSROOT --target /)
  [ "$fsroot" = "${akar%/}$SUMBER" ] ||
    peringatan "sumber bind = $fsroot, bukan ${akar%/}$SUMBER (store/induknya symlink di host, atau beda sistem berkas)"
fi

GALAT=$(mktemp -- "$S/galat.XXXXXX")
trap 'rm -f -- "$GALAT" "$S"/penanda.?????? 2>/dev/null || true' EXIT

# setfacl IZIN untuk daftar path (NUL) dari stdin. Pesan galat ke $GALAT (diperiksa per lintasan).
terapkan() {
  local rc=0
  xargs -0 -r setfacl -P -m "u:$U:$1" -- 2>>"$GALAT" || rc=$?
  # 123 = sebagian setfacl gagal (rinciannya di $GALAT); lainnya = xargs/setfacl tak bisa jalan.
  if [ "$rc" != 0 ] && [ "$rc" != 123 ]; then echo "setfacl/xargs keluar $rc" >>"$GALAT"; fi
}

# Normalkan pohon di bawah path-path awal: direktori r-x, berkas biasa ber-link tunggal r--.
# Selain itu (symlink, hardlink, soket, FIFO, perangkat) tidak pernah disentuh.
pohon() {
  { find -P "$@" -type d -print0 2>>"$GALAT" || true; } | terapkan r-x
  { find -P "$@" -type f -links 1 -print0 2>>"$GALAT" || true; } | terapkan r--
}

# Galat selain "No such file or directory" (entri hilang di tengah pemindaian = wajar)?
ada_galat() {
  local g
  g=$(grep -v -e ': No such file or directory$' -- "$GALAT" || true)
  : >"$GALAT"
  [ -n "$g" ] || return 1
  printf '%s\n' "$g" | head -n 20 >&2
  return 0
}

# lintasan penuh|inkremental → 0 sukses, 1 ada galat (penanda tidak dimajukan)
lintasan() {
  local jenis=$1 baru n
  baru=$(mktemp -- "$S/penanda.XXXXXX")
  touch -d "@$(($(date +%s) - 2))" -- "$baru"
  local -a atas=()
  if [ "$jenis" = inkremental ]; then
    mapfile -d '' atas < <(find -P "$D" -mindepth 1 -maxdepth 1 -cnewer "$PENANDA" -print0 2>>"$GALAT")
    # DIR sendiri selalu (murah; setfacl tanpa perubahan tidak menyentuh apa pun).
    printf '%s\0' "$D" | terapkan r-x
    if [ "${#atas[@]}" -gt 0 ]; then pohon "${atas[@]}"; fi
    n=${#atas[@]}
  else
    pohon "$D"
    n=semua
  fi
  if ada_galat; then
    rm -f -- "$baru"
    echo "GAGAL: sebagian entri di $D tidak bisa dinormalkan; penanda tidak dimajukan (lihat docs/t5-non-root.md K3)" >&2
    return 1
  fi
  mv -f -- "$baru" "$PENANDA"
  if [ "$jenis" = penuh ]; then touch -- "$PENANDA_PENUH"; fi
  if [ "$n" != 0 ]; then echo "dinormalkan: $n entri tingkat-atas di $D"; fi
  return 0
}

# Lintasan pertama penuh bila: --penuh, belum ada penanda, atau lintasan penuh sukses terakhir
# lebih tua dari PENUH_MENIT.
pertama=inkremental
if [ "$MODE" = --penuh ] || [ ! -e "$PENANDA" ] ||
  [ -z "$(find -P "$PENANDA_PENUH" -maxdepth 0 -mmin "-$PENUH_MENIT" 2>/dev/null)" ]; then
  pertama=penuh
fi

status=0
for j in "${JEDA[@]}"; do
  [ "$j" = 0 ] || sleep "$j"
  jenis=inkremental
  if [ "$pertama" = penuh ] || [ ! -e "$PENANDA" ]; then jenis=penuh; fi
  pertama=inkremental
  lintasan "$jenis" || status=1
done
exit "$status"
