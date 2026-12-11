#!/bin/sh
# Verifikasi unit T5 tanpa root: `systemd-analyze verify` pada root staging sementara berisi unit dari
# repo + berkas tiruan untuk path executable. Tidak menyentuh /etc atau systemd host.
# Pemakaian: sh deploy/periksa-unit.sh   (keluaran apa pun dari verify = gagal)
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d "${TMPDIR:-/var/tmp}/hc-verify.XXXXXX")
trap 'rm -rf "$root"' EXIT INT TERM
unit="$root/etc/systemd/system"
mkdir -p "$unit" "$root/usr/local/lib/hermes-client" "$root/etc/hermes-client"
cp "$dir"/systemd/*.service "$dir"/systemd/*.path "$dir"/systemd/*.timer "$unit"/
for f in usr/local/lib/hermes-client/node usr/local/lib/hermes-client/hc-build.sh usr/local/lib/hermes-client/hermes-media-acl.sh; do
  printf '#!/bin/sh\n' >"$root/$f"
  chmod 0755 "$root/$f"
done
: >"$root/etc/hermes-client/env"
status=0
verifikasi() {
  echo "== $1"
  keluaran=$(systemd-analyze verify --root="$root" --man=no --generators=no \
    --recursive-errors=no "$1" 2>&1) || status=1
  if [ -n "$keluaran" ]; then
    printf '%s\n' "$keluaran"
    status=1
  fi
}
verifikasi hermes-client.service
verifikasi hermes-client-build@0123456789abcdef0123456789abcdef01234567.service
verifikasi hermes-media-acl.service
verifikasi hermes-media-acl.path
verifikasi hermes-media-acl.timer
exit "$status"
