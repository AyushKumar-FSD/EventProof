#!/usr/bin/env bash
set -euo pipefail
echo 'Starting the EventProof single-container service.'
export PUBLIC_ORIGIN="${RENDER_EXTERNAL_URL:?Render must supply the public HTTPS origin}"
export REVISION="${RENDER_GIT_COMMIT:-development}"
export PORT="${PORT:-10000}" EVENTPROOF_CONTAINER=1 EVENTPROOF_EPHEMERAL=1
umask 077
socket=$(mktemp -d /tmp/eventproof.XXXXXXXX)
export PGDATA="$socket/data" PGHOST="$socket"

# The Unix socket is inside a 0700 directory. PostgreSQL never listens on TCP.
initdb -D "$PGDATA" --encoding=UTF8 --locale=C --auth-local=trust --auth-host=reject --no-instructions
postgres -D "$PGDATA" -k "$socket" -h '' -c max_connections=20 -c shared_buffers=16MB -c work_mem=1MB &
db=$!
children=()
shutdown() {
  trap - EXIT TERM INT
  for pid in "${children[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
  kill -INT "$db" 2>/dev/null || true
  wait || true
}
trap shutdown EXIT
trap 'exit 0' TERM INT
for i in {1..60}; do
  pg_isready -q && break
  kill -0 "$db"
  sleep 0.25
done
createuser --no-superuser --no-createdb --no-createrole eventproof
createdb --owner=eventproof eventproof
echo "PostgreSQL ready. Starting EventProof and workers on port $PORT."
export DATABASE_URL="postgresql://eventproof@localhost/eventproof?host=$socket"

for service in worker worker main; do
  node --max-old-space-size=80 "dist/server/$service.js" &
  children+=("$!")
done
# If any process dies, fail the container so the host can restart the complete demo.
wait -n || true
echo 'A demo process stopped unexpectedly.' >&2
exit 1
