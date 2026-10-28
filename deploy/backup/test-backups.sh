#!/bin/sh
# End-to-end test of the backup scripts, run by CI (.github/workflows/ci.yml) and runnable locally.
# Needs: a PostgreSQL with the app's schema (PG* variables), age, s3cmd, moto_server, busybox.
# Uses busybox's tools first in PATH, like the Alpine container.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d)
mkdir -p "$T/bb" && busybox --install -s "$T/bb" && rm -f "$T/bb/psql"
export PATH="$T/bb:$PATH"
fail() { echo "FAIL: $*"; exit 1; }
pass() { echo "ok - $*"; }

export BACKUP_DIR="$T/backups" UPLOADS_DIR="$T/uploads" ENV_FILE="$T/env"
export BACKUP_S3_BUCKET=ci-backups BACKUP_S3_ENDPOINT=localhost:5055 BACKUP_S3_HOST_BUCKET=localhost:5055
export BACKUP_S3_HTTPS=false BACKUP_S3_KEY=k BACKUP_S3_SECRET=s BACKUP_S3_REGION=us-east-1 BACKUP_S3_PREFIX=ci/
mkdir -p "$UPLOADS_DIR"; for i in 1 2; do head -c 20000 /dev/urandom > "$UPLOADS_DIR/tech-$i.jpg"; done
echo "SECRET_KEY=ci" > "$ENV_FILE"
age-keygen -o "$T/key" 2>/dev/null
export BACKUP_AGE_RECIPIENTS=$(sed -n 's/^# public key: //p' "$T/key")
moto_server -p 5055 >/dev/null 2>&1 & MOTO=$!
trap 'kill $MOTO 2>/dev/null; rm -rf "$T"' EXIT
sleep 3
s3cmd --config=/dev/null --no-ssl --host=localhost:5055 --host-bucket=localhost:5055 --access_key=k --secret_key=s --region=us-east-1 mb s3://ci-backups >/dev/null

sh "$HERE/backup.sh" now > "$T/log" 2>&1 || { cat "$T/log"; fail "backup now"; }
grep -q "restore test passed" "$T/log" || fail "restore test did not run"
pass "backup, encrypt, upload, restore test"
[ "$(sh "$HERE/restore.sh" --list-offsite | grep -c '\.tar\.age')" = 3 ] || fail "expected frequent+daily+monthly copies"
pass "three off-site tiers"
sh "$HERE/backup-health.sh" >/dev/null || fail "health should be ok"
pass "health ok"

rm -f "$BACKUP_DIR"/mr-*.tar
BACKUP_AGE_KEY_FILE="$T/key" sh "$HERE/restore.sh" --from-offsite latest > "$T/log" 2>&1 || { cat "$T/log"; fail "from-offsite"; }
pass "download + decrypt + verify from off-site"

before=$(psql -tAc "select count(*) from users")
psql -qc "insert into users(name,email,password_hash,is_active,created_at) values ('x','ci-$$@x','h',true,now())"
rm -f "$UPLOADS_DIR/tech-1.jpg"
echo restore | sh "$HERE/restore.sh" --into-live "$(ls "$BACKUP_DIR"/mr-*.tar | tail -n 1)" > "$T/log" 2>&1 || { cat "$T/log"; fail "into-live"; }
[ "$(psql -tAc "select count(*) from users")" = "$before" ] || fail "database not rolled back"
[ -f "$UPLOADS_DIR/tech-1.jpg" ] || fail "photo not restored"
pass "rollback of database and photos"

BACKUP_AGE_RECIPIENTS= sh "$HERE/backup.sh" now > "$T/log" 2>&1 && fail "must refuse to upload unencrypted"
pass "refuses unencrypted upload"
BACKUP_S3_BUCKET= sh "$HERE/backup-health.sh" >/dev/null && fail "local-only must be unhealthy"
pass "unhealthy without off-site"
echo "all backup tests passed"
