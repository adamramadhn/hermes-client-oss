#!/usr/bin/env bash
# T5 R1 opsi (a): muat aturan nftables user hermes-build (deploy/nft/hc-t5-build.nft) BESERTA isi set
# host_ephemeral dalam SATU transaksi nft (atomik: tidak pernah ada jeda tanpa aturan atau dengan set
# kosong). Set = listener TCP host yang ada saat ini di port yang terbuka untuk hermes-build:
#   - rentang ephemeral 32768-60999 (dibuka untuk IPC worker Turbopack: 127.0.0.1:<acak>), mis.
#     gateway Hermes;
#   - port uji 3940-3949 (listener asing, mis. sisa server uji yang bocor).
# Listener itu tetap tertolak untuk hermes-build.
#
#   t5-nft-muat.sh [berkas-aturan]     (bawaan /usr/local/lib/hermes-client/hc-t5-build.nft)
#
# Dipanggil root oleh unit hc-t5-nft.service (ExecStart dan ExecReload) dan oleh drop-in
# hermes-client-build@.service.d/20-hc-t5-nft.conf (ExecStartPre=+, tepat sebelum setiap build).
# Gagal-tertutup: transaksi divalidasi dulu (`nft -c -f`); gagal → tidak ada yang dimuat (aturan lama,
# bila ada, tetap berlaku utuh), exit ≠ 0. Risiko sisa: listener host yang muncul SELAMA build berjalan
# (±5–15 menit) di rentang yang dibuka tidak masuk set sampai build berikutnya.
set -euo pipefail
F="${1:-/usr/local/lib/hermes-client/hc-t5-build.nft}"
NFT="${HC_NFT:-nft}"
SS="${HC_SS:-ss}"

[ -f "$F" ] && [ ! -L "$F" ] || { echo "t5-nft-muat: $F bukan berkas biasa" >&2; exit 1; }
daftar=$("$SS" -Htln | awk '{print $4}' | sed 's/.*://' \
  | awk '$1 ~ /^[0-9]+$/ && (($1>=32768 && $1<=60999) || ($1>=3940 && $1<=3949))' | sort -un | paste -sd, -)
tx=$(mktemp "${TMPDIR:-/tmp}/hc-t5-nft.XXXXXX")
trap 'rm -f -- "$tx"' EXIT
{
  cat -- "$F"
  [ -z "$daftar" ] || printf 'add element inet hc_t5_build host_ephemeral { %s }\n' "$daftar"
} >"$tx"
"$NFT" -c -f "$tx"
"$NFT" -f "$tx"
echo "t5-nft-muat: tabel inet hc_t5_build dimuat (atomik); listener host ditolak untuk hermes-build: ${daftar:-tidak ada}"
