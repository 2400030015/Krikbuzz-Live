#!/bin/sh
# Runs every minute from cron on the VM. Restarts the API servers when the match is not running in
# 4 checks in a row. Asks the API directly, so a DNS or certificate problem never restarts a
# healthy app:  * * * * * flock -n /tmp/kb.lock sh /opt/krikbuzz/infra/watchdog.sh >> /opt/krikbuzz/watchdog.log 2>&1
cd "${KRIKBUZZ_DIR:-/opt/krikbuzz}" || exit 1
C="docker compose -f infra/docker-compose.yml --env-file .env"
APIS=$($C config --services </dev/null | grep '^api')

ready() {
  timeout 10 $C exec -T "$1" node -e "fetch('http://127.0.0.1:3000/api/ready',{signal:AbortSignal.timeout(5000)}).then(r=>r.json()).then(b=>process.exit(b.status==='ready'?0:1)).catch(()=>process.exit(1))" </dev/null >/dev/null 2>&1
}
for s in $APIS; do
  ok=
  for i in 1 2 3 4; do
    if ready "$s"; then ok=1; break; fi
    sleep 5
  done
  [ -n "$ok" ] && continue
  echo "$(date -u +%FT%TZ) $s not ready, restarting it"
  $C restart "$s" </dev/null
done
