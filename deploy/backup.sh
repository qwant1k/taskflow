#!/usr/bin/env bash
# Резервная копия TaskFlow (вариант Docker Compose): база PostgreSQL и вложения.
# Запуск: sudo /opt/taskflow/deploy/backup.sh   (cron: 0 2 * * * /opt/taskflow/deploy/backup.sh)
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/taskflow}"
DEST="${DEST:-/var/backups/taskflow}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date +%Y-%m-%d_%H%M)"
mkdir -p "$DEST"
cd "$APP_DIR"
docker compose exec -T db pg_dump -U taskflow -d taskflow -Fc > "$DEST/db_$STAMP.dump"
docker compose exec -T app tar -C /data -czf - uploads > "$DEST/uploads_$STAMP.tar.gz"
cp .env "$DEST/env_$STAMP" && chmod 600 "$DEST/env_$STAMP"
find "$DEST" -type f -mtime +"$KEEP_DAYS" -delete
echo "Готово: $DEST ($STAMP)"
