#!/usr/bin/env bash
# pgrep palsu untuk uji hc-siapkan (HC_PGREP). HC_TEST_PGREP: busy → ada proses (exit 0),
# err → galat (exit 3), selain itu tidak ada proses (exit 1).
case "${HC_TEST_PGREP:-}" in
  busy) echo 4242; exit 0 ;;
  err) echo "pgrep: galat (disengaja)" >&2; exit 3 ;;
  *) exit 1 ;;
esac
