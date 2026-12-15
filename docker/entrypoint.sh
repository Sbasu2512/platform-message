#!/usr/bin/env bash
# Starts Postgres and the server in ONE container (Hugging Face Spaces runs a single container).
#
# Postgres' disk is NOT kept between restarts on a Space, so the database is saved to BACKUP_DIR (the mounted
# bucket) with pg_dump every few minutes and when the container is stopped, and restored from there at start-up.
# A crash loses at most the last BACKUP_INTERVAL_MINUTES of changes.
#
# If DATABASE_URL is set, no Postgres is started and none of the backup logic runs (use an outside database).
set -euo pipefail

APP_CMD="${APP_CMD:-node dist/main}"
BACKUP_DIR="${BACKUP_DIR:-}"
BACKUP_INTERVAL_MINUTES="${BACKUP_INTERVAL_MINUTES:-10}"
BACKUP_KEEP="${BACKUP_KEEP:-12}"
PGDATA="${PGDATA:-$HOME/pgdata}"
PGPORT="${PGPORT:-5432}"
DB_NAME="${DB_NAME:-platform}"
PRISMA_CONFIG="${PRISMA_CONFIG:-prisma7.config.ts}"
SKIP_MIGRATIONS="${SKIP_MIGRATIONS:-}"

log() { echo "[entrypoint] $*"; }

APP_PID=""
BACKUP_PID=""
EMBEDDED=""

dump_now() {
  [ -n "$EMBEDDED" ] && [ -n "$BACKUP_DIR" ] || return 0
  local stamp tmp final
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  tmp="$BACKUP_DIR/.platform-$stamp.dump.part"
  final="$BACKUP_DIR/platform-$stamp.dump"
  if pg_dump -h 127.0.0.1 -p "$PGPORT" -U postgres -Fc -f "$tmp" "$DB_NAME" && mv "$tmp" "$final"; then
    log "backup written: $final"
    # Keep only the newest BACKUP_KEEP dumps.
    ls -1t "$BACKUP_DIR"/platform-*.dump 2>/dev/null | tail -n +"$((BACKUP_KEEP + 1))" | xargs -r rm -f --
  else
    rm -f "$tmp"
    log "WARNING: backup FAILED"
    return 1
  fi
}

shutdown() {
  trap - TERM INT
  log "stopping"
  [ -n "$BACKUP_PID" ] && kill "$BACKUP_PID" 2>/dev/null || true
  if [ -n "$APP_PID" ]; then
    kill -TERM "$APP_PID" 2>/dev/null || true
    wait "$APP_PID" 2>/dev/null || true
  fi
  dump_now || true
  [ -n "$EMBEDDED" ] && pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null 2>&1 || true
  exit "${1:-0}"
}

if [ -z "${DATABASE_URL:-}" ]; then
  EMBEDDED=1
  if [ -z "$BACKUP_DIR" ]; then
    log "WARNING: BACKUP_DIR is not set. The database lives only on this container's disk and is lost on restart."
  else
    mkdir -p "$BACKUP_DIR"
  fi

  if [ ! -s "$PGDATA/PG_VERSION" ]; then
    log "creating a new database cluster"
    rm -rf "$PGDATA"
    # Only this container can reach it: it listens on 127.0.0.1 and nothing but port $PORT is published.
    initdb -D "$PGDATA" -U postgres --auth=trust --encoding=UTF8 >/dev/null
  fi
  pg_ctl -D "$PGDATA" -w -t 60 -l "$PGDATA/server.log" \
    -o "-c listen_addresses=127.0.0.1 -c port=$PGPORT -c unix_socket_directories=/tmp" start >/dev/null
  export DATABASE_URL="postgresql://postgres@127.0.0.1:$PGPORT/$DB_NAME?schema=public"

  if ! psql -h 127.0.0.1 -p "$PGPORT" -U postgres -Atqc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
    createdb -h 127.0.0.1 -p "$PGPORT" -U postgres "$DB_NAME"
    latest=""
    [ -n "$BACKUP_DIR" ] && latest="$(ls -1t "$BACKUP_DIR"/platform-*.dump 2>/dev/null | head -n 1 || true)"
    if [ -n "$latest" ]; then
      log "restoring $latest"
      pg_restore -h 127.0.0.1 -p "$PGPORT" -U postgres -d "$DB_NAME" --no-owner "$latest"
    else
      log "no backup found: starting with an empty database"
    fi
  fi
fi

if [ -z "$SKIP_MIGRATIONS" ]; then
  log "applying migrations"
  npx prisma migrate deploy --config "$PRISMA_CONFIG"
fi

trap 'shutdown 0' TERM INT

if [ -n "$EMBEDDED" ] && [ -n "$BACKUP_DIR" ]; then
  (
    while sleep "$((BACKUP_INTERVAL_MINUTES * 60))"; do dump_now || true; done
  ) &
  BACKUP_PID=$!
fi

log "starting: $APP_CMD"
$APP_CMD &
APP_PID=$!
wait "$APP_PID" || code=$?
APP_PID=""
log "the server exited (${code:-0})"
shutdown "${code:-1}"
