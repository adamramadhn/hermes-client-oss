#!/usr/bin/env bash
# T5 (migrasi satu kali, root): gabungkan env PWA lama menjadi SATU berkas EnvironmentFile= untuk unit
# hermes-client, TANPA mencetak nilai apa pun (hanya nama kunci).
#
#   t5-gabung-env.sh <keluaran> <berkas-env>...
#
# Urutan berkas = prioritas: kunci pertama menang. Panggil dengan EnvironmentFile unit lama ($PWA_ENV)
# DULU, lalu /opt/hermes-client/.env.local: begitulah prioritas saat ini (Next tidak menimpa
# process.env dengan .env*).
#
# Gagal-tertutup (tidak menulis apa pun) bila ada baris yang maknanya bisa berbeda antara dotenv Next
# dan EnvironmentFile systemd:
#   - bukan `KUNCI=nilai` (termasuk `export KUNCI=…`, baris lanjutan multi-baris);
#   - nilai memuat `$` (dotenv-expand Next mengekspansinya, systemd tidak), backtick, atau backslash;
#   - kutip tak berpasangan / bersarang, atau spasi di tepi nilai tanpa kutip;
#   - '#' di nilai tanpa kutip (dotenv Next memotongnya sebagai komentar, systemd tidak);
#   - kunci yang ditetapkan unit atau dilarang di produksi: HERMES_HOME, HOME, NODE_ENV,
#     NEXT_TELEMETRY_DISABLED, T3_STATUS, HERMES_MEDIA_ROOT (Environment= unit; EnvironmentFile akan
#     MENIMPANYA), LEDGER_DEV_BYPASS.
# Kunci ganda di dalam satu berkas juga ditolak (nilai mana yang berlaku tidak boleh bergantung pada parser).
# Keluaran ditulis atomik (tmp + rename) dengan mode 0600; direktori induk harus sudah ada.
set -euo pipefail
umask 077

die() { printf 'GAGAL: %s\n' "$*" >&2; exit 1; }
[ $# -ge 2 ] || die "pakai: t5-gabung-env.sh <keluaran> <berkas-env>..."
out="$1"; shift
[ -d "$(dirname -- "$out")" ] || die "direktori $(dirname -- "$out") tidak ada"

declare -A seen=()
declare -a order=() lines=() konflik=()
bad=0
lapor() { printf '  %s\n' "$*" >&2; bad=1; }

for f in "$@"; do
  [ -f "$f" ] && [ ! -L "$f" ] || die "$f bukan berkas biasa"
  declare -A infile=()
  n=0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    [[ "$line" =~ ^[[:space:]]*(#.*)?$ ]] && continue
    if [[ ! "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      lapor "$f:$n: bukan KUNCI=nilai"
      continue
    fi
    k="${BASH_REMATCH[1]}" v="${BASH_REMATCH[2]}"
    case "$k" in
      HERMES_HOME | HOME | NODE_ENV | NEXT_TELEMETRY_DISABLED | T3_STATUS | HERMES_MEDIA_ROOT | LEDGER_DEV_BYPASS)
        lapor "$f:$n: $k tidak boleh di berkas env (ditetapkan unit / dilarang di produksi)"; continue ;;
    esac
    [ -z "${infile[$k]:-}" ] || { lapor "$f:$n: $k ganda di berkas yang sama"; continue; }
    infile[$k]=1
    if [[ "$v" == *'$'* || "$v" == *'`'* || "$v" == *'\'* ]]; then
      lapor "$f:$n: nilai $k memuat \$, backtick, atau backslash"; continue
    fi
    if [[ "$v" =~ ^\"(.*)\"$ || "$v" =~ ^\'(.*)\'$ ]]; then
      inner="${BASH_REMATCH[1]}"
      [[ "$inner" != *\"* && "$inner" != *\'* ]] || { lapor "$f:$n: nilai $k berkutip bersarang"; continue; }
    elif [[ "$v" == *\"* || "$v" == *\'* || "$v" =~ ^[[:space:]] || "$v" =~ [[:space:]]$ ]]; then
      lapor "$f:$n: nilai $k: kutip tak berpasangan atau spasi di tepi"; continue
    elif [[ "$v" == *'#'* ]]; then
      # dotenv Next memotong nilai tanpa kutip di '#' (komentar); systemd membacanya utuh.
      lapor "$f:$n: nilai $k tanpa kutip memuat '#' (Next dan systemd membacanya berbeda; beri kutip)"; continue
    fi
    if [ -z "${seen[$k]:-}" ]; then
      seen[$k]="$f"
      order+=("$k")
      lines+=("$k=$v")
    else
      konflik+=("$k: dipakai dari ${seen[$k]}, diabaikan dari $f")
    fi
  done <"$f"
  unset infile
done
[ "$bad" = 0 ] || die "format env tidak aman untuk EnvironmentFile (lihat di atas); tidak ada yang ditulis"
[ "${#lines[@]}" -gt 0 ] || die "tidak ada kunci"

tmp="$(mktemp -- "$out.XXXXXX")"
trap 'rm -f -- "$tmp"' EXIT
printf '%s\n' "${lines[@]}" >"$tmp"
chmod 0600 -- "$tmp"
mv -f -- "$tmp" "$out"
trap - EXIT
printf 'ditulis %s (0600): %d kunci\n' "$out" "${#order[@]}"
for k in "${order[@]}"; do printf '  %s  (dari %s)\n' "$k" "${seen[$k]}"; done
if [ "${#konflik[@]}" -gt 0 ]; then
  printf 'kunci ganda antar-berkas (nilai pertama dipakai, sama dengan prioritas sekarang):\n'
  printf '  %s\n' "${konflik[@]}"
fi
