#!/usr/bin/env bash
# T5: build hermes-client sebagai user NON-ROOT `hermes-build`, tanpa akses rahasia produksi.
# Dijalankan unit deploy/systemd/hermes-client-build@.service (instance = rev 40 hex) dari salinan
# milik root (/usr/local/lib/hermes-client/hc-build.sh), jadi user build tidak bisa mengubah
# skrip ini. Hasil diambil root lewat scripts/hc-siapkan.sh (karantina + periksa + chown).
#
#   hc-build.sh <rev>
#
# Langkah (semua di $HC_BUILD_STATE, milik hermes-build; tidak ada yang ditulis di luar itu selain
# cache npm):
#   1. bersihkan kerja/ dan keluar/ (sisa build sebelumnya, termasuk yang gagal);
#   2. clone dari mirror milik root $HC_SRC_REPO (tanpa hardlink), checkout --detach <rev>;
#   3. npm ci --ignore-scripts (L6: tidak ada skrip install dependensi; Next/Tailwind/esbuild memakai
#      biner prebuilt dari optionalDependencies, jadi build tidak butuh skrip itu), lint, typecheck,
#      test (--maxWorkers=2), build (prebuild/postbuild = stamp-build.sh, skrip repo sendiri);
#   4. cap .next/HC_SOURCE_REV harus = rev; .next/cache (cache build, besar, tak dipakai runtime)
#      dibuang; .next + node_modules + berkas rev dipindah ke keluar/<rev> lewat rename atomik dari
#      keluar/.<rev>.tmp, jadi keluar/<rev> hanya ada bila build lengkap.
set -euo pipefail
shopt -s inherit_errexit 2>/dev/null || true
umask 022

REV="${1:-}"
STATE="${HC_BUILD_STATE:-/var/lib/hermes-build}"
SRC_REPO="${HC_SRC_REPO:-/var/lib/hermes-client/src.git}"
NPM="${HC_NPM:-npm}"

say() { printf 'hc-build: %s\n' "$*"; }
die() { say "GAGAL: $*"; exit 1; }

[[ "$REV" =~ ^[0-9a-f]{40}$ ]] || die "pakai: hc-build.sh <rev 40 hex>"
[ "$(id -u)" != 0 ] || die "tidak boleh dijalankan sebagai root (T5)"
[ -d "$STATE" ] && [ ! -L "$STATE" ] && [ -O "$STATE" ] || die "$STATE harus direktori milik $(id -un)"

WORK="$STATE/kerja"
OUTDIR="$STATE/keluar"
TMPOUT="$OUTDIR/.$REV.tmp"
export TMPDIR="$STATE/tmp"
# Lingkungan git yang tetap: tanpa config global/sistem pengguna, tanpa prompt kredensial.
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
export NEXT_TELEMETRY_DISABLED=1

say "rev $REV, mirror $SRC_REPO, kerja $WORK"
rm -rf -- "$WORK" "$OUTDIR" "$TMPDIR"
mkdir -p -- "$OUTDIR" "$TMPDIR"

# Mirror milik root dipercaya (root ⊃ hermes-build); safe.directory hanya untuk path itu.
git -c safe.directory="$SRC_REPO" clone -q --no-checkout --no-hardlinks -- "$SRC_REPO" "$WORK"
git -C "$WORK" -c advice.detachedHead=false checkout -q --detach "$REV"
[ "$(git -C "$WORK" rev-parse --verify -q HEAD)" = "$REV" ] || die "HEAD ≠ $REV setelah checkout"

cd "$WORK"
say "npm ci --ignore-scripts"
"$NPM" ci --ignore-scripts --no-audit --no-fund
say "lint";      "$NPM" run lint
say "typecheck"; "$NPM" run typecheck
say "test";      "$NPM" test -- --maxWorkers=2
say "build";     "$NPM" run build

stamp="$(head -n1 .next/HC_SOURCE_REV 2>/dev/null || true)"
[ "$stamp" = "$REV" ] || die "cap .next/HC_SOURCE_REV = '$stamp', seharusnya $REV (tree kotor/berubah selama build?)"
[ -s node_modules/.package-lock.json ] || die "node_modules/.package-lock.json tidak ada"

rm -rf -- .next/cache
mkdir -- "$TMPOUT"
mv -T -- .next "$TMPOUT/.next"
mv -T -- node_modules "$TMPOUT/node_modules"
printf '%s\n' "$REV" >"$TMPOUT/rev"
mv -T -- "$TMPOUT" "$OUTDIR/$REV"
cd "$STATE"
rm -rf -- "$WORK" "$TMPDIR"
say "OK: $OUTDIR/$REV (BUILD_ID $(cat "$OUTDIR/$REV/.next/BUILD_ID"))"
