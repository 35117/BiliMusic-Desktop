#!/bin/bash
set -euo pipefail
umask 077
backup_dir=${BACKUP_DIR:-/var/backups/bilimusic-sync}
mkdir -p "$backup_dir"
trap 'rm -f "$backup_dir/next.enc"' EXIT
# Credentials stay inside the existing database container; encrypt before writing to disk.
docker exec "${PG_CONTAINER:-postgres}" pg_dump -U "${PGUSER:-postgres}" -d "${PGDATABASE:-bilimusic_sync}" --no-owner --no-acl |
  gzip -c |
  openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:${BACKUP_KEY_FILE:-/etc/bilimusic-sync.backup-key}" -out "$backup_dir/next.enc"
if [ -f "$backup_dir/latest.enc" ]; then mv -f "$backup_dir/latest.enc" "$backup_dir/previous.enc"; fi
mv -f "$backup_dir/next.enc" "$backup_dir/latest.enc"
