#!/bin/sh
# Shared by backup.sh, restore.sh and backup-health.sh. POSIX sh (busybox ash in the container).

BACKUP_DIR=${BACKUP_DIR:-/backups}
UPLOADS_DIR=${UPLOADS_DIR:-/uploads}       # technician photos (the api's upload volume)
ENV_FILE=${ENV_FILE:-/config/.env}          # the server's settings, read-only
STATE="$BACKUP_DIR/.state"
PENDING="$BACKUP_DIR/.pending"              # encrypted copies waiting to go off-site

# Every table a complete dump must carry. Add to this list when the schema gains a table.
EXPECTED_TABLES="alembic_version users services technicians licenses jobs job_events audit_log push_subscriptions company_licenses technician_coverage journeyman_cards payments app_settings reviews tip_payouts favorites signal_reviews refunds"
# The audit trail is never deleted by the app, so a restore with fewer rows than last time means data
# went missing. (Jobs and technicians are not watched: the owner can delete cancelled jobs and
# deactivated technicians, and every deletion is recorded in the audit trail.)
GROWING_TABLES="audit_log"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') backup: $*"; }
die() { echo "ERROR: $*" >&2; exit 1; }

every_minutes() {
    if [ -n "${BACKUP_EVERY_MINUTES:-}" ]; then echo "$BACKUP_EVERY_MINUTES"
    elif [ -n "${BACKUP_EVERY_HOURS:-}" ]; then echo $((BACKUP_EVERY_HOURS * 60))
    else echo 30; fi
}

offsite_enabled() { [ -n "${BACKUP_S3_BUCKET:-}" ]; }

recipient_args() {
    args=""
    for r in $(echo "${BACKUP_AGE_RECIPIENTS:-}" | tr ',' ' '); do args="$args -r $r"; done
    echo "$args"
}

# s3cmd with every setting on the command line (no config file on disk).
s3() {
    endpoint=${BACKUP_S3_ENDPOINT:?BACKUP_S3_ENDPOINT is not set}
    if [ "${BACKUP_S3_HTTPS:-true}" = "true" ]; then tls="--ssl"; else tls="--no-ssl"; fi
    s3cmd --config=/dev/null $tls \
        --host="$endpoint" \
        --host-bucket="${BACKUP_S3_HOST_BUCKET:-%(bucket)s.$endpoint}" \
        --region="${BACKUP_S3_REGION:-us-east-1}" \
        --access_key="${BACKUP_S3_KEY:?BACKUP_S3_KEY is not set}" \
        --secret_key="${BACKUP_S3_SECRET:?BACKUP_S3_SECRET is not set}" \
        --no-progress "$@"
}

s3_url() { echo "s3://$BACKUP_S3_BUCKET/${BACKUP_S3_PREFIX:-}$1"; }

# Refuse archives with absolute paths or "..": a bundle downloaded from storage is only
# trusted after checking, because anyone with the public key can create one.
safe_tar() {
    names=$(tar -tf "$1") || return 1
    if echo "$names" | grep -Eq '^/|(^|/)\.\.(/|$)'; then
        echo "unsafe paths in $(basename "$1")" >&2
        return 1
    fi
}

newest_local() { ls -1 "$BACKUP_DIR"/mr-*.tar 2>/dev/null | sort | tail -n 1; }

ping_monitor() {   # $1 = "" for success, "/fail" for failure
    [ -n "${BACKUP_PING_URL:-}" ] || return 0
    wget -q -T 10 -O /dev/null "${BACKUP_PING_URL}$1" 2>/dev/null || log "warning: could not reach BACKUP_PING_URL"
}

# Restore a bundle into a scratch database and check it. Prints row counts.
# With --record, also compares against the last test and stores the result for the health check.
verify_bundle() {
    file=$1; record=${2:-}
    work="$BACKUP_DIR/.verify-$$"
    scratch="mr_verify_$$"
    rm -rf "$work"; mkdir -p "$work"
    result=0
    (
        set -e
        safe_tar "$file"
        tar -xf "$file" -C "$work"
        [ -f "$work/manifest.txt" ] && [ -f "$work/db.dump" ] || { echo "not a backup bundle"; exit 1; }
        expect() { sed -n "s/^$1=//p" "$work/manifest.txt"; }
        [ "$(sha256sum "$work/db.dump" | cut -d' ' -f1)" = "$(expect db_sha256)" ] || { echo "database file is damaged (checksum)"; exit 1; }
        if [ -f "$work/uploads.tar" ]; then
            [ "$(sha256sum "$work/uploads.tar" | cut -d' ' -f1)" = "$(expect uploads_sha256)" ] || { echo "photos file is damaged (checksum)"; exit 1; }
            safe_tar "$work/uploads.tar"
            photos=$(tar -tf "$work/uploads.tar" | grep -cv '/$' || true)
            [ "$photos" = "$(expect photos)" ] || { echo "photos: expected $(expect photos), found $photos"; exit 1; }
        fi
        createdb "$scratch"
        pg_restore --dbname="$scratch" --no-owner --no-privileges --exit-on-error "$work/db.dump"
        echo "Backup $(basename "$file") (taken $(expect created_at)):"
        for t in users services technicians licenses jobs job_events audit_log; do
            n=$(psql -d "$scratch" -tAc "select count(*) from $t")
            printf '  %-14s %s rows\n' "$t" "$n"
            echo "$t=$n" >> "$work/counts"
        done
        printf '  %-14s %s files\n' "photos" "$(expect photos)"
        echo "  schema version $(psql -d "$scratch" -tAc 'select version_num from alembic_version')"
        if [ "$record" = "--record" ] && [ -f "$STATE/restore-counts" ]; then
            for t in $GROWING_TABLES; do
                before=$(sed -n "s/^$t=//p" "$STATE/restore-counts")
                now=$(sed -n "s/^$t=//p" "$work/counts")
                if [ -n "$before" ] && [ "$now" -lt "$before" ]; then
                    echo "$t has $now rows, but the previous test had $before. Rows went missing."
                    exit 1
                fi
            done
        fi
        [ "$record" = "--record" ] && cp "$work/counts" "$STATE/restore-counts"
        true
    ) || result=1
    dropdb --if-exists "$scratch" >/dev/null 2>&1 || true
    rm -rf "$work"
    if [ "$record" = "--record" ]; then
        mkdir -p "$STATE"
        if [ "$result" = 0 ]; then date +%s > "$STATE/restore-ok"; rm -f "$STATE/restore-failed"
        else date +%s > "$STATE/restore-failed"; fi
    fi
    return $result
}
