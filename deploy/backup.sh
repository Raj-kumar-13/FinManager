#!/usr/bin/env bash
# Nightly hot backup of the SQLite DB (safe while the app is running).
# crontab -e →  15 3 * * *  /opt/finmanager/deploy/backup.sh /opt/finmanager/data /mnt/backups/finmanager
set -euo pipefail
DATA_DIR="${1:-./data}"
DEST="${2:-./backups}"
KEEP_DAYS="${KEEP_DAYS:-30}"
mkdir -p "$DEST"
STAMP=$(date +%Y-%m-%d_%H%M)
sqlite3 "$DATA_DIR/finmanager.db" ".backup '$DEST/finmanager-$STAMP.db'"
gzip -f "$DEST/finmanager-$STAMP.db"
find "$DEST" -name 'finmanager-*.db.gz' -mtime +"$KEEP_DAYS" -delete
echo "Backed up to $DEST/finmanager-$STAMP.db.gz"
