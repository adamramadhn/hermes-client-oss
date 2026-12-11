#!/usr/bin/env bash
# Milestone 3 end-to-end smoke test terhadap hermes-client yang sedang melayani
# (default http://127.0.0.1:3900, unit hermes-pwa; bukan port lain di host).
#
#   read -rs CF_JWT; export CF_JWT          # tempel JWT, Enter (tidak tampil, tidak masuk riwayat)
#   scripts/smoke-m3.sh [--akses] [base-url]
#
#   --akses  hanya cek autentikasi (health + GET /api/gw/sessions = 200), tanpa membuat sesi
#            atau mengirim pesan. Untuk cek pasca-deploy: AUD/allowlist salah → 401/403.
#
#   # atau: export CF_JWT="$(cloudflared access token -app=https://<host PWA>)"
#
# JANGAN menulis `CF_JWT=<jwt> scripts/smoke-m3.sh`: JWT masuk riwayat shell.
#
# Uses ONE dedicated session titled "pwa-m3-smoke" and a single short
# message. Never prints token values; only status codes and event counts.
#
# Sejak MG (docs/auth-rute.md) SEMUA /api/gw/* kecuali /api/gw/health wajib JWT
# Cloudflare Access, juga dari loopback. CF_JWT = JWT Access pemilik (nilai cookie
# `CF_Authorization` dari browser yang sudah login, atau `cloudflared access token`).
# JWT dikirim sebagai header Cf-Access-Jwt-Assertion (dan, untuk base https lewat
# edge Cloudflare, cookie CF_Authorization) lewat berkas header mode 600
# (`curl -H @berkas`), tidak lewat argv, jadi tidak terlihat user lain di `ps`.
# Tanpa CF_JWT skrip hanya berguna di dev dengan bypass (LEDGER_DEV_BYPASS=1 +
# NODE_ENV=development, tanpa GATEWAY_TOKEN, bukan root) dan berhenti dengan
# petunjuk bila 401/403/503. Skrip tidak membaca .env.local maupun GATEWAY_TOKEN.
#
# base-url: http hanya ke loopback (127.0.0.1, localhost, [::1]); selain itu wajib
# https, agar JWT tidak pernah terkirim tanpa enkripsi lewat jaringan.
set -euo pipefail

MODE=penuh
if [ "${1:-}" = --akses ]; then
  MODE=akses
  shift
fi
BASE="${1:-http://127.0.0.1:3900}"
if [[ "$BASE" =~ ^http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?/?$ ]]; then
  SKEMA=http
elif [[ "$BASE" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/?$ ]]; then
  SKEMA=https
else
  echo "base-url ditolak: http hanya untuk loopback (127.0.0.1/localhost/[::1]); selain itu https://<host>[:port]" >&2
  exit 2
fi
BASE="${BASE%/}"

HDR=$(mktemp)
chmod 600 "$HDR"
trap 'rm -f "$HDR"' EXIT
if [ -n "${CF_JWT:-}" ]; then
  # JWT = tiga segmen base64url. Tolak CR/LF/spasi agar tidak bisa menyisipkan header lain.
  if [[ ! "$CF_JWT" =~ ^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$ ]]; then
    echo "CF_JWT bukan JWT (harus tiga segmen base64url)" >&2
    exit 2
  fi
  printf 'Cf-Access-Jwt-Assertion: %s\n' "$CF_JWT" > "$HDR"
  # Lewat edge Cloudflare (https) Access membaca cookie, bukan header aplikasi.
  if [ "$SKEMA" = https ]; then
    printf 'Cookie: CF_Authorization=%s\n' "$CF_JWT" >> "$HDR"
  fi
else
  echo "CATATAN: CF_JWT kosong — /api/gw/* (selain health) akan 401 kecuali dev bypass." >&2
fi
# curl dengan header JWT (bila ada). Header dari berkas, bukan argv.
c() { curl -s -H @"$HDR" "$@"; }

# 1) Health via the same-origin proxy (auth verdict included)
echo "== /api/gw/health =="
c "$BASE/api/gw/health"; echo

# 2) Sessions list through the proxy (dan cek autentikasi MG lebih dulu)
CODE=$(c -o /dev/null -w '%{http_code}' "$BASE/api/gw/sessions" || true)
if [ "$CODE" = 401 ] || [ "$CODE" = 403 ] || [ "$CODE" = 503 ]; then
  echo "/api/gw/sessions → HTTP $CODE: ditolak autentikasi aplikasi (MG). Isi CF_JWT (lihat kepala skrip)." >&2
  exit 1
fi
if [ "$MODE" = akses ]; then
  if [ "$CODE" = 200 ]; then
    echo "AKSES OK: /api/gw/sessions → HTTP 200 dengan CF_JWT"
    exit 0
  fi
  echo "AKSES GAGAL: /api/gw/sessions → HTTP $CODE" >&2
  exit 1
fi
echo "== /api/gw/sessions (count) =="
c "$BASE/api/gw/sessions" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);console.log(j.ok?('ok — '+j.sessions.length+' sessions'):'FAILED: '+j.reason)})"

# 3) Create the dedicated smoke session (idempotent-ish: reuse by title)
echo "== create/find pwa-m3-smoke =="
SID=$(c "$BASE/api/gw/sessions" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);const row=(j.sessions||[]).find(s=>s.title==='pwa-m3-smoke');process.stdout.write(row?row.id:'')})")
if [ -z "$SID" ]; then
  SID=$(c -X POST "$BASE/api/gw/sessions" -H 'Content-Type: application/json' -d '{"title":"pwa-m3-smoke"}' | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);process.stdout.write(j.session_id||'')})")
  echo "created: session id ${#SID} chars"
else
  echo "reusing existing pwa-m3-smoke"
fi
[ -n "$SID" ] || { echo "could not create session — aborting"; exit 1; }

# 4) SSE stream in background + one short turn
OUT=$(mktemp)
c -N -m 45 "$BASE/api/gw/stream?session=$SID" > "$OUT" 2>/dev/null &
SSE_PID=$!
sleep 1

echo "== send one short turn =="
c -X POST "$BASE/api/gw/chat" -H 'Content-Type: application/json' \
  -d "{\"session_id\":\"$SID\",\"text\":\"Reply with exactly: smoke ok\"}"; echo

# Wait for the turn to stream + complete
for i in $(seq 1 40); do
  if grep -q "message.complete" "$OUT" 2>/dev/null; then break; fi
  sleep 1
done
kill $SSE_PID 2>/dev/null || true

echo "== SSE event summary (counts only) =="
grep -o '"type":"[^"]*"' "$OUT" | sort | uniq -c || echo "(no events captured)"
echo "== state frames =="
grep -o '"kind":"state","connected":[a-z]*' "$OUT" | sort | uniq -c || echo "(none)"

# 5) Transcript via proxy
echo "== transcript (last 3 rows) =="
c "$BASE/api/gw/sessions/$SID/messages?limit=5&order=latest" | node -e "
let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
const j=JSON.parse(d);
if(!j.ok){console.log('FAILED:',j.reason);return}
for(const m of (j.messages||[]).slice(-3)){
  console.log(m.role.padEnd(10), String(typeof m.text==='string'?m.text:JSON.stringify(m.content)).slice(0,80).replace(/\n/g,' '))
}})"
rm -f "$OUT"
echo "== smoke done =="
