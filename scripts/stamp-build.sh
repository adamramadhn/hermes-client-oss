#!/usr/bin/env bash
# Cap build: .next/HC_SOURCE_REV = rev git sumber build. Dipanggil npm sebagai prebuild
# (`stamp-build.sh pre`) dan postbuild (`stamp-build.sh post`). scripts/deploy-swap.sh
# menolak build yang capnya tidak sama persis dengan HEAD build-dir.
#   - bukan repo git / git gagal  → tanpa cap (deploy ditolak)
#   - tree kotor (file ter-track berubah, ATAU file untracked yang tidak di-ignore: ikut
#     masuk build tanpa ada di commit) → cap "<rev>-dirty" (deploy ditolak)
#   - HEAD berubah selama build    → cap "<rev>-berubah-selama-build" (deploy ditolak)
# Tidak pernah menggagalkan build itu sendiri (dev/CI tetap jalan): setiap tulis/hapus cap boleh
# gagal (disk penuh, path berupa direktori, izin) → peringatan ke stderr, exit 0, dan tanpa cap yang
# sah (deploy-swap menolak build tanpa cap).
set -uo pipefail
cd "$(dirname "$0")/.." || exit 0
pre_file=node_modules/.cache/hc-build-rev
src_rev() {
  local rev out
  rev="$(git rev-parse --verify -q HEAD 2>/dev/null)" || return 1
  out="$(git status --porcelain --untracked-files=normal 2>/dev/null)" || return 1
  [ -z "$out" ] || rev="$rev-dirty"
  printf '%s' "$rev"
}
case "${1:-}" in
  pre)
    mkdir -p node_modules/.cache 2>/dev/null || exit 0
    src_rev >"$pre_file" 2>/dev/null || rm -f "$pre_file" 2>/dev/null || true
    ;;
  post)
    [ -d .next ] || { echo "stamp-build: .next tidak ada; tidak dicap" >&2; exit 0; }
    rm -f .next/HC_SOURCE_REV 2>/dev/null || true
    [ ! -e .next/HC_SOURCE_REV ] || { echo "stamp-build: PERINGATAN: cap lama .next/HC_SOURCE_REV tidak bisa dihapus; .next tidak dicap ulang (hapus manual sebelum deploy)" >&2; exit 0; }
    rev="$(src_rev)" || { echo "stamp-build: git tidak tersedia/gagal; .next tidak dicap (deploy-swap akan menolak)" >&2; exit 0; }
    pre="$(cat "$pre_file" 2>/dev/null || true)"
    [ "$pre" = "$rev" ] || { echo "stamp-build: HEAD/tree berubah selama build ($pre → $rev)" >&2; rev="$rev-berubah-selama-build"; }
    case "$rev" in *-*) echo "stamp-build: cap $rev (deploy-swap akan menolak build ini)" >&2 ;; esac
    { printf '%s\n' "$rev" >.next/HC_SOURCE_REV.tmp && mv -fT .next/HC_SOURCE_REV.tmp .next/HC_SOURCE_REV; } 2>/dev/null || {
      rm -f .next/HC_SOURCE_REV.tmp 2>/dev/null || true
      echo "stamp-build: cap .next/HC_SOURCE_REV tidak bisa ditulis; .next tidak dicap (deploy-swap akan menolak)" >&2
    }
    ;;
  *) echo "pakai: stamp-build.sh pre|post" >&2; exit 2 ;;
esac
exit 0
