#!/bin/bash
# USANG sejak T5 (docs/t5-non-root.md): menulis .env.local di direktori live dan me-restart unit user
# root lama `hermes-pwa`. Setelah cutover, env ada di /etc/hermes-client/env dan PWA = unit sistem
# `hermes-client`. Jangan jalankan; dipertahankan hanya sebagai catatan.
# Restart the gateway from OUTSIDE its cgroup (invoked over sshd) and verify STT.
export XDG_RUNTIME_DIR=/run/user/0
LOG=/opt/hermes-client/restart-stt.log
{
echo "=== $(date -u +%FT%TZ) restart for STT enablement ==="
systemctl --user restart hermes-gateway
for i in $(seq 1 40); do
  sleep 3
  ST=$(systemctl --user is-active hermes-gateway)
  [ "$ST" = "active" ] && break
done
echo "gateway_active=$ST"

PORT=""
for i in $(seq 1 30); do
  sleep 3
  PID=$(systemctl --user show hermes-gateway -p MainPID --value)
  PORT=$(ss -tlnp 2>/dev/null | grep "pid=$PID," | grep -oP '127\.0\.0\.1:\K[0-9]+' | head -1)
  [ -n "$PORT" ] && break
done
echo "dashboard_port=${PORT:-NOT_FOUND}"

for i in $(seq 1 25); do
  CODE=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/status")
  [ "$CODE" = "200" ] && break
  sleep 3
done
echo "status_ready=$CODE"

if [ -n "$PORT" ]; then
  sed -i "s|^GATEWAY_URL=.*|GATEWAY_URL=http://127.0.0.1:$PORT|" /opt/hermes-client/.env.local
  echo "env_url_updated -> $PORT"
  TOK=$(grep '^GATEWAY_TOKEN=' /opt/hermes-client/.env.local | cut -d= -f2-)
  B64=$(base64 -w0 /tmp/t.wav 2>/dev/null)
  if [ -n "$B64" ]; then
    OUT=$(python3 -c "
import json,urllib.request
body=json.dumps({'data_url':'data:audio/wav;base64,'+'$B64','mime_type':'audio/wav'}).encode()
r=urllib.request.Request('http://127.0.0.1:$PORT/api/audio/transcribe',data=body,method='POST')
r.add_header('Content-Type','application/json'); r.add_header('X-Hermes-Session-Token','$TOK')
try:
    resp=urllib.request.urlopen(r,timeout=300); print('STT_OK',resp.status,resp.read()[:160])
except Exception as e: print('STT_ERR',getattr(e,'code',e),(e.read()[:160] if hasattr(e,'read') else b''))
")
    echo "$OUT"
  else
    echo "no sample wav"
  fi
  systemctl --user restart hermes-pwa
  sleep 6
  echo "pwa=$(systemctl --user is-active hermes-pwa)"
fi
echo "=== done $(date -u +%FT%TZ) ==="
} >> "$LOG" 2>&1
