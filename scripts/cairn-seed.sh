#!/usr/bin/env bash
# Isi instans Cairn LOKAL dengan data contoh untuk layar /ledger.
#
#   CAIRN_URL=http://127.0.0.1:7421 \
#   CAIRN_TOKEN_OWNER=... CAIRN_TOKEN_SYSTEM=... CAIRN_TOKEN_AGENT=... \
#   scripts/cairn-seed.sh
#
# Hanya untuk DB kosong (berhenti bila sudah ada project). Menolak port 7420
# (Cairn produksi) dan host non-loopback. Token tidak pernah dicetak.
set -euo pipefail

C="${CAIRN_URL:-http://127.0.0.1:7421}"
# Seluruh URL harus persis http://127.0.0.1:PORT atau http://localhost:PORT (tanpa
# userinfo, path, query, atau fragmen), lalu port dibandingkan sebagai ANGKA
# (07420 = 7420). Dicek sebelum token dibaca.
if [[ ! "$C" =~ ^http://(127\.0\.0\.1|localhost):([0-9]{2,5})$ ]]; then
  echo "cairn-seed: CAIRN_URL harus persis http://127.0.0.1:PORT atau http://localhost:PORT" >&2; exit 2
fi
PORT=$((10#${BASH_REMATCH[2]}))
if (( PORT == 7420 )); then
  echo "cairn-seed: menolak port 7420 (Cairn produksi). Pakai instans lokal, mis. :7421" >&2; exit 2
fi
if (( PORT < 1 || PORT > 65535 )); then
  echo "cairn-seed: port di luar 1-65535" >&2; exit 2
fi
for v in CAIRN_TOKEN_OWNER CAIRN_TOKEN_SYSTEM CAIRN_TOKEN_AGENT; do
  [ -n "${!v:-}" ] || { echo "cairn-seed: $v belum di-set" >&2; exit 2; }
done
command -v jq >/dev/null || { echo "cairn-seed: butuh jq" >&2; exit 2; }

# req PERAN METODE PATH [BODY] -> body respons di stdout; gagal bila status >= 400.
req() {
  local peran="$1" metode="$2" path="$3" body="${4:-}" token
  case "$peran" in
    owner) token="$CAIRN_TOKEN_OWNER" ;;
    system) token="$CAIRN_TOKEN_SYSTEM" ;;
    agent) token="$CAIRN_TOKEN_AGENT" ;;
  esac
  local out status
  out="$(mktemp)"
  status=$(curl -sS -o "$out" -w '%{http_code}' -X "$metode" "$C$path" \
    -H "Authorization: Bearer $token" -H "X-Cairn-Actor: seed@$peran" \
    -H 'content-type: application/json' ${body:+--data "$body"})
  if [ "$status" -ge 400 ]; then
    echo "cairn-seed: $metode $path -> $status $(cat "$out")" >&2
    rm -f "$out"; exit 1
  fi
  cat "$out"; rm -f "$out"
}
id() { jq -r "${1:-.id}"; }

# putuskan APR BODY_JSON: owner memutuskan approval. Menyertakan `versi` terkini dari Cairn
# bila ada (wajib bila Cairn memakai CAIRN_DECIDE_WAJIB_VERSI=1; Cairn lama tak punya field itu,
# jadi tidak dikirim).
putuskan() {
  local apr="$1" body="$2" versi
  versi=$(req owner GET "/ledger/approvals/$apr" | jq -r '.versi // empty')
  [ -z "$versi" ] || body=$(jq -c --arg v "$versi" '. + {versi: $v}' <<<"$body")
  req owner POST "/ledger/approvals/$apr/decide" "$body" >/dev/null
}

curl -sf "$C/health" >/dev/null || { echo "cairn-seed: Cairn tidak terjangkau di $C" >&2; exit 1; }
[ "$(req agent GET /ledger/projects | jq length)" = "0" ] || {
  echo "cairn-seed: DB tidak kosong; pakai CAIRN_DB baru" >&2; exit 1; }

kartu_ok='{"keputusan":"Setujui","konteks":"seed","opsi":"setuju","dampak":"-"}'

# Approve spec + kontrak lalu bawa task sampai review.
ke_review() {
  local t="$1" a
  a=$(req agent POST /ledger/approvals "{\"task\":\"$t\",\"jenis\":\"spec\",\"kartu\":$kartu_ok}" | id)
  putuskan "$a" '{"keputusan":"setuju","catatan":"seed"}'
  a=$(req agent POST /ledger/approvals "{\"task\":\"$t\",\"jenis\":\"kontrak\",\"kartu\":$kartu_ok}" | id)
  putuskan "$a" '{"keputusan":"setuju","catatan":"seed"}'
  for s in desain kontrak build review; do
    req agent POST "/ledger/tasks/$t/transition" "{\"status\":\"$s\"}" >/dev/null
  done
}

# ── PRJ-1 Kerangka (repo owner/nama → ada tautan compare) ──────────────────
P1=$(req agent POST /ledger/projects '{"nama":"Kerangka","tujuan":"Aplikasi kerangka: login, satu layar, satu endpoint, satu tabel. Fondasi untuk proyek klien berikutnya.","repo":"adamramadhn/kerangka-api"}' | id)
T1=$(req agent POST /ledger/tasks "{\"project\":\"$P1\",\"judul\":\"Endpoint login\"}" | id)
T2=$(req agent POST /ledger/tasks "{\"project\":\"$P1\",\"judul\":\"Layar login\",\"repo\":\"adamramadhn/kerangka-web\",\"depends_on\":[\"$T1\"]}" | id)
T3=$(req agent POST /ledger/tasks "{\"project\":\"$P1\",\"judul\":\"Tabel user + migrasi\"}" | id)
T4=$(req agent POST /ledger/tasks "{\"project\":\"$P1\",\"judul\":\"Seed data user\",\"depends_on\":[\"$T3\"]}" | id)
T5=$(req agent POST /ledger/tasks "{\"project\":\"$P1\",\"judul\":\"Audit log login\"}" | id)
T6=$(req agent POST /ledger/tasks "{\"project\":\"$P1\",\"judul\":\"Lupa kata sandi\"}" | id)

for t in "$T1" "$T2" "$T3" "$T4"; do ke_review "$t"; done

# Antrean: T1 merged (riwayat), T2 menunggu→ready, T3 halted (CI gagal), T4 ikut halted.
req agent POST /ledger/queue "{\"task\":\"$T1\",\"branch\":\"feat/login-endpoint\",\"base\":\"main\"}" >/dev/null
req agent POST /ledger/queue "{\"task\":\"$T3\",\"branch\":\"feat/tabel-user\",\"base\":\"main\"}" >/dev/null
req agent POST /ledger/queue "{\"task\":\"$T2\",\"branch\":\"feat/layar-login\",\"base\":\"main\",\"depends_on\":[\"$T1\"]}" >/dev/null
req agent POST /ledger/queue "{\"task\":\"$T4\",\"branch\":\"feat/seed-user\",\"base\":\"main\",\"depends_on\":[\"$T3\"]}" >/dev/null
LOCK=$(req system POST /ledger/locks/acquire '{"repo":"adamramadhn/kerangka-api","holder":"seed@lokal","ttl_detik":60}' | id .token)
req system POST "/ledger/queue/$T1/transition" "{\"status\":\"ci\",\"token\":\"$LOCK\"}" >/dev/null
req system POST "/ledger/queue/$T1/transition" "{\"status\":\"merged\",\"token\":\"$LOCK\"}" >/dev/null
LOCK=$(req system POST /ledger/locks/acquire '{"repo":"adamramadhn/kerangka-api","holder":"seed@lokal","ttl_detik":60}' | id .token)
req system POST "/ledger/queue/$T3/transition" "{\"status\":\"ci\",\"token\":\"$LOCK\"}" >/dev/null
req system POST "/ledger/queue/$T3/transition" "{\"status\":\"halted\",\"token\":\"$LOCK\",\"alasan\":\"CI gagal: migrasi 002 bentrok\"}" >/dev/null
req system POST /ledger/locks/release "{\"repo\":\"adamramadhn/kerangka-api\",\"token\":\"$LOCK\"}" >/dev/null

# Pending: rilis (open), task:T5 dengan waiver tunda menunggu, none, rilis yang sudah di-waive.
req agent POST /ledger/pending "{\"project\":\"$P1\",\"task_asal\":\"$T1\",\"judul\":\"Rate limit login\",\"alasan\":\"Butuh Redis; belum ada di VPS\",\"blocking_for\":\"rilis\"}" >/dev/null
PND_T5=$(req agent POST /ledger/pending "{\"project\":\"$P1\",\"task_asal\":\"$T1\",\"judul\":\"Skema tabel audit\",\"alasan\":\"Menunggu keputusan retensi\",\"blocking_for\":\"task:$T5\"}" | id)
req agent POST /ledger/pending "{\"project\":\"$P1\",\"task_asal\":\"$T3\",\"judul\":\"Indeks email case-insensitive\",\"alasan\":\"Optimasi, tidak mendesak\",\"blocking_for\":\"none\"}" >/dev/null
PND_W=$(req agent POST /ledger/pending "{\"project\":\"$P1\",\"task_asal\":\"$T1\",\"judul\":\"Pesan error login dilokalkan\",\"alasan\":\"Teks final dari klien belum ada\",\"blocking_for\":\"rilis\"}" | id)
A=$(req agent POST /ledger/approvals "{\"jenis\":\"tunda\",\"pending_id\":\"$PND_W\",\"gerbang\":\"rilis\",\"kartu\":\"Rilis tanpa teks error final?\"}" | id)
putuskan "$A" '{"keputusan":"setuju","catatan":"boleh, teks sementara cukup"}'

# ── Approval yang menunggu (berbagai bentuk kartu) ──────────────────────────
req agent POST /ledger/approvals "$(jq -n --arg t "$T6" --arg p "$PND_T5" '{task:$t,jenis:"spec",kartu:{
  digest:"Kerangka hampir siap rilis pertama. Login sudah merged; tabel user tertahan CI.",
  keputusan:"Setujui spec alur lupa kata sandi via email?",
  konteks:"Klien minta reset mandiri; tanpa ini admin reset manual tiap minggu.",
  opsi:["A: tautan sekali pakai 30 menit (disarankan)","B: kode 6 digit via email","C: tunda ke fase 2"],
  dampak:"A/B menambah satu tabel token + template email; C menahan nol pekerjaan.",
  pending_terkait:[$p]}}')" >/dev/null
req agent POST /ledger/approvals "$(jq -n --arg p "$PND_T5" '{jenis:"tunda",pending_id:$p,gerbang:"task",kartu:{
  keputusan:"Lanjutkan audit log ke review tanpa skema retensi final?",
  konteks:"Retensi menunggu jawaban legal klien.",
  opsi:["Setuju: review jalan, retensi menyusul","Tolak: audit log menunggu"],
  dampak:"Bila disetujui, pending tetap open tetapi tidak menahan task."}}')" >/dev/null

# ── PRJ-2 Mesin Laporan (repo bukan owner/nama → tanpa tautan compare) ──────
P2=$(req agent POST /ledger/projects '{"nama":"Mesin Laporan","tujuan":"Laporan bulanan otomatis dari data donasi.","repo":"internal-reports"}' | id)
U1=$(req agent POST /ledger/tasks "{\"project\":\"$P2\",\"judul\":\"Ekspor PDF\"}" | id)
U2=$(req agent POST /ledger/tasks "{\"project\":\"$P2\",\"judul\":\"Kirim email laporan\"}" | id)
ke_review "$U1"
req agent POST /ledger/queue "{\"task\":\"$U1\",\"branch\":\"feat/ekspor-pdf\",\"base\":\"main\"}" >/dev/null
req agent POST /ledger/pending "{\"project\":\"$P2\",\"task_asal\":\"$U1\",\"judul\":\"Font PDF berlisensi\",\"alasan\":\"Sementara pakai font bawaan\",\"blocking_for\":\"rilis\"}" >/dev/null
# Kartu berupa string (client harus toleran).
req agent POST /ledger/approvals "{\"task\":\"$U2\",\"jenis\":\"sensitif\",\"kartu\":\"Izinkan kirim email ke daftar donatur asli?\"}" >/dev/null
# Kartu objek tanpa digest → UI memakai ringkasan otomatis dari digest live.
req agent POST /ledger/approvals "{\"task\":\"$U2\",\"jenis\":\"spec\",\"kartu\":{\"keputusan\":\"Setujui spec penjadwalan laporan?\",\"opsi\":\"Cron tanggal 1 jam 07.00 WIB\"}}" >/dev/null

echo "cairn-seed: selesai di $C — $(req agent GET '/ledger/approvals?status=waiting' | jq length) approval menunggu"
