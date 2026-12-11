#!/usr/bin/env bash
# Build palsu untuk uji hc-siapkan/deploy-swap: meniru keluaran scripts/hc-build.sh di
# $HC_BUILD_STATE/keluar/<rev> tanpa npm/next. Dipanggil shim `systemctl start hermes-client-build@<rev>`.
# HC_TEST_BUILD_MODE (dipisah koma) menanam isi berbahaya/rusak:
#   fail, abs-link, escape-link, ok-link, fifo, setuid, stamp, extra, hardlink, groupw, outlink, symout
set -euo pipefail
rev="$1"
state="$HC_BUILD_STATE"
modes=",${HC_TEST_BUILD_MODE:-},"
has() { [[ "$modes" == *",$1,"* ]]; }
has fail && { echo "build palsu: gagal (disengaja)" >&2; exit 1; }
out="$state/keluar/$rev"
rm -rf -- "$state/keluar"
mkdir -p -- "$out/.next/static/b${rev:0:7}" "$out/node_modules/.bin" "$out/node_modules/pkg/bin"
bid="b${rev:0:7}"
printf '%s' "$bid" >"$out/.next/BUILD_ID"
echo 'self.__BUILD_MANIFEST={}' >"$out/.next/static/$bid/_buildManifest.js"
stamp="$rev"; has stamp && stamp="$rev-dirty"
printf '%s\n' "$stamp" >"$out/.next/HC_SOURCE_REV"
lock="$(git -C "$HC_SRC_REPO" rev-parse "$rev:package-lock.json")"
printf '%s' "$lock" >"$out/node_modules/lock"
printf '{"lock":"%s"}\n' "$lock" >"$out/node_modules/.package-lock.json"
echo 'console.log(1)' >"$out/node_modules/pkg/bin/cli.js"
ln -s ../pkg/bin/cli.js "$out/node_modules/.bin/cli"
printf '%s\n' "$rev" >"$out/rev"
has abs-link && ln -s /etc/passwd "$out/node_modules/pkg/evil"
has escape-link && ln -s ../../../../../../etc/passwd "$out/node_modules/pkg/evil"
has outlink && ln -s ../../rahasia "$out/.next/server-link"
has ok-link && ln -s ../.next/BUILD_ID "$out/node_modules/ok"
has fifo && mkfifo "$out/node_modules/pkg/fifo"
has setuid && chmod u+s "$out/node_modules/pkg/bin/cli.js"
has extra && echo x >"$out/lain.txt"
has hardlink && ln "$out/node_modules/pkg/bin/cli.js" "$out/node_modules/pkg/bin/cli2.js"
has groupw && chmod g+w,o+w "$out/node_modules/pkg/bin/cli.js"
if has symout; then
  rm -rf -- "$state/di-luar"; mv -T -- "$out" "$state/di-luar"; ln -s ../di-luar "$out"
fi
echo "build palsu OK: $out ($bid)"
