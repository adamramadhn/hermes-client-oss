# shellcheck shell=bash
# Dipakai shim uji deploy-swap. Jangan dipakai di produksi.
# HC_TEST_STATE   : direktori status uji (penghitung, penanda kill/fault)
# HC_TEST_KILL    : "<pre|post>:<jenis>:<ke-n>"   → SIGKILL ke skrip pemanggil ($PPID), sekali
# HC_TEST_FAIL    : "<jenis>:<ke-n>[,…]"          → panggilan ke-n jenis itu gagal (exit 1), sekali
hc_count() { # jenis → nomor panggilan ke-n (1-based)
  local f="$HC_TEST_STATE/count.$1" n=0
  [ -f "$f" ] && n=$(cat "$f")
  n=$((n + 1)); echo "$n" >"$f"; echo "$n"
}
hc_kill_if() { # fase jenis n
  [ -n "${HC_TEST_KILL:-}" ] || return 0
  [ "$HC_TEST_KILL" = "$1:$2:$3" ] || return 0
  [ -e "$HC_TEST_STATE/killed" ] && return 0
  echo "$1:$2:$3" >"$HC_TEST_STATE/killed"
  kill -9 "$PPID"
  exit 137
}
hc_fail_if() { # jenis n → 0 bila harus gagal
  local spec
  for spec in ${HC_TEST_FAIL//,/ }; do
    if [ "$spec" = "$1:$2" ] && [ ! -e "$HC_TEST_STATE/failed.$1.$2" ]; then
      : >"$HC_TEST_STATE/failed.$1.$2"; return 0
    fi
  done
  return 1
}
