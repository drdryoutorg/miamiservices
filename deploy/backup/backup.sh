#!/bin/sh
# Backups for the Miami Rescue 24/7 droplet. Runs forever in the `backup` container.
#
# Every run (default every 30 minutes) makes ONE bundle:
#   db.dump       the whole database (pg_dump custom format), checked readable and complete
#   uploads.tar   the technician photos
#   env           the server's .env (so a new droplet can be rebuilt from the backup alone)
#   manifest.txt  when, schema version, photo count, checksums
#
# The bundle is kept on this droplet (for fast restores) and, when off-site storage is set up,
# ENCRYPTED with age to the public key(s) in BACKUP_AGE_RECIPIENTS and uploaded. The private key
# is never on the server, so the storage provider, or anyone who gets into the droplet, can't
# read the off-site copies. A failed upload stays queued and is retried on the next run.
#
# Once a day the newest bundle is restored into a scratch database and checked.
# Any failure leaves the previous backups alone, turns the container unhealthy and, if
# BACKUP_PING_URL is set, makes the monitor email you.
#
# Manual commands:
#   backup.sh now              one backup right away
#   backup.sh lifecycle        set the off-site storage expiry rules
#   backup.sh accept-counts    after a "rows went missing" alarm you have looked into (e.g. data was
#                              deliberately deleted), accept today's row counts as the new baseline

set -eu
. "$(dirname "$0")/backup-lib.sh"

EVERY=$(every_minutes)
KEEP_HOURS=${BACKUP_KEEP_HOURS:-48}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-30}
KEEP_MONTHS=${BACKUP_KEEP_MONTHS:-12}
RETRY_MINUTES=${BACKUP_RETRY_MINUTES:-10}
RESTORE_TEST_HOURS=${BACKUP_RESTORE_TEST_HOURS:-24}

mkdir -p "$BACKUP_DIR" "$STATE" "$PENDING"
chmod 700 "$BACKUP_DIR"

make_bundle() {
    ts=$(date -u '+%Y%m%dT%H%M%SZ')
    work="$BACKUP_DIR/.work-$ts"
    out="$BACKUP_DIR/mr-$ts.tar"
    rm -rf "$work"; mkdir -p "$work"

    # --file (not a > redirect) so the exit status is pg_dump's own.
    # tech_locations holds technicians' live positions: private, only meaningful for minutes, and
    # never worth restoring, so it isn't kept in backups.
    # dbpr_licenses is Florida's public licensee list, not our data: tens of thousands of rows
    # that the nightly sync rebuilds from the state. Its schema is kept, its rows are not, so a
    # backup stays small enough to take every half hour.
    if ! pg_dump --format=custom --compress=9 --exclude-table-data=dbpr_licenses --exclude-table-data=tech_locations --file="$work/db.dump"; then
        log "FAILED: pg_dump returned an error"; rm -rf "$work"; return 1
    fi
    if ! pg_restore --list "$work/db.dump" > "$work/toc" 2>/dev/null; then
        log "FAILED: the dump is not a readable archive"; rm -rf "$work"; return 1
    fi
    missing=""
    for table in $EXPECTED_TABLES; do
        grep -q "TABLE DATA public $table " "$work/toc" || missing="$missing $table"
    done
    rm -f "$work/toc"
    if [ -n "$missing" ]; then
        log "FAILED: dump has no data for:$missing"; rm -rf "$work"; return 1
    fi

    photos=0
    if [ -d "$UPLOADS_DIR" ]; then
        if ! tar -C "$UPLOADS_DIR" -cf "$work/uploads.tar" .; then
            log "FAILED: could not read the photos in $UPLOADS_DIR"; rm -rf "$work"; return 1
        fi
        photos=$(tar -tf "$work/uploads.tar" | grep -cv '/$' || true)
    else
        log "warning: no photos folder at $UPLOADS_DIR; backing up the database only"
    fi
    [ -f "$ENV_FILE" ] && cp "$ENV_FILE" "$work/env"

    {
        echo "created_at=$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
        echo "schema=$(psql -tAc 'select version_num from alembic_version' 2>/dev/null || echo unknown)"
        echo "photos=$photos"
        echo "db_sha256=$(sha256sum "$work/db.dump" | cut -d' ' -f1)"
        [ -f "$work/uploads.tar" ] && echo "uploads_sha256=$(sha256sum "$work/uploads.tar" | cut -d' ' -f1)"
        true
    } > "$work/manifest.txt"

    files="manifest.txt db.dump"
    [ -f "$work/uploads.tar" ] && files="$files uploads.tar"
    [ -f "$work/env" ] && files="$files env"
    # shellcheck disable=SC2086
    if ! (cd "$work" && tar -cf "$BACKUP_DIR/.incomplete-$ts.tar" $files) || ! tar -tf "$BACKUP_DIR/.incomplete-$ts.tar" >/dev/null; then
        log "FAILED: could not write the bundle"; rm -rf "$work" "$BACKUP_DIR/.incomplete-$ts.tar"; return 1
    fi
    rm -rf "$work"
    chmod 600 "$BACKUP_DIR/.incomplete-$ts.tar"
    mv "$BACKUP_DIR/.incomplete-$ts.tar" "$out"
    log "wrote $(basename "$out") ($(wc -c < "$out") bytes, $photos photos)"
    echo "$out" > "$STATE/newest"
}

# Encrypt and queue the newest bundle for upload: every bundle goes to frequent/, the first of
# each day also to daily/, the first of each month also to monthly/ (storage rules expire them).
queue_offsite() {
    offsite_enabled || return 0
    file=$1; name=$(basename "$file" .tar)
    day=$(echo "$name" | cut -c4-11); month=$(echo "$name" | cut -c4-9)
    mkdir -p "$PENDING/frequent" "$PENDING/daily" "$PENDING/monthly"
    # shellcheck disable=SC2046
    if ! age $(recipient_args) -o "$PENDING/frequent/$name.tar.age.part" "$file"; then
        log "FAILED: encryption failed (check BACKUP_AGE_RECIPIENTS)"
        rm -f "$PENDING/frequent/$name.tar.age.part"; return 1
    fi
    mv "$PENDING/frequent/$name.tar.age.part" "$PENDING/frequent/$name.tar.age"
    if [ "$(cat "$STATE/last-daily" 2>/dev/null)" != "$day" ]; then
        cp "$PENDING/frequent/$name.tar.age" "$PENDING/daily/"; echo "$day" > "$STATE/last-daily"
    fi
    if [ "$(cat "$STATE/last-monthly" 2>/dev/null)" != "$month" ]; then
        cp "$PENDING/frequent/$name.tar.age" "$PENDING/monthly/"; echo "$month" > "$STATE/last-monthly"
    fi
}

upload_pending() {
    offsite_enabled || return 0
    failed=0
    for f in "$PENDING"/*/*.tar.age; do
        [ -f "$f" ] || continue
        tier=$(basename "$(dirname "$f")"); key="$tier/$(basename "$f")"
        size=$(wc -c < "$f" | tr -d ' ')
        if s3 put "$f" "$(s3_url "$key")" >/dev/null 2>"$STATE/s3-error" \
           && [ "$(s3 ls "$(s3_url "$key")" 2>>"$STATE/s3-error" | awk '{print $3}')" = "$size" ]; then
            rm -f "$f"
            log "uploaded $key"
        else
            failed=1
            log "FAILED: upload of $key: $(tail -n 1 "$STATE/s3-error" 2>/dev/null). Kept in the queue; retrying next run."
        fi
    done
    return $failed
}

# Keep: everything from the last KEEP_HOURS; the first backup of each day for KEEP_DAYS;
# the first of each month for KEEP_MONTHS.
prune_local() {
    prev_day=""; prev_month=""
    for f in $(ls -1 "$BACKUP_DIR"/mr-*.tar 2>/dev/null | sort); do
        n=$(basename "$f"); day=$(echo "$n" | cut -c4-11); month=$(echo "$n" | cut -c4-9)
        first_of_day=0; first_of_month=0
        [ "$day" != "$prev_day" ] && first_of_day=1
        [ "$month" != "$prev_month" ] && first_of_month=1
        prev_day=$day; prev_month=$month
        [ -z "$(find "$f" -mmin +$((KEEP_HOURS * 60)))" ] && continue
        [ "$first_of_day" = 1 ] && [ -z "$(find "$f" -mtime +"$KEEP_DAYS")" ] && continue
        [ "$first_of_month" = 1 ] && [ -z "$(find "$f" -mtime +$((KEEP_MONTHS * 31)))" ] && continue
        rm -f "$f"
    done
    find "$BACKUP_DIR" -maxdepth 1 \( -name '.incomplete-*' -o -name '.work-*' -o -name '.verify-*' \) -mmin +120 \
        -exec rm -rf {} + 2>/dev/null || true
}

restore_test_due() {
    last=$(cat "$STATE/restore-ok" 2>/dev/null || echo 0)
    [ -f "$STATE/restore-failed" ] || [ $(( $(date +%s) - last )) -ge $((RESTORE_TEST_HOURS * 3600)) ]
}

once() {
    status=0
    before=$(cat "$STATE/newest" 2>/dev/null || true)
    make_bundle || status=1
    newest=$(cat "$STATE/newest" 2>/dev/null || true)
    if [ "$status" = 0 ] && [ -n "$newest" ] && [ "$newest" != "$before" ]; then
        prune_local
        queue_offsite "$newest" || status=1
    fi
    upload_pending || status=1     # also retries anything left from earlier runs
    if [ "$status" = 0 ]; then
        date +%s > "$STATE/last-success"
        if restore_test_due; then
            log "daily restore test of $(basename "$newest")"
            if verify_bundle "$newest" --record; then log "restore test passed"
            else log "FAILED: restore test (see above)"; status=1; fi
        fi
    fi
    if offsite_enabled; then :; elif [ "${BACKUP_LOCAL_ONLY:-false}" != "true" ]; then
        log "WARNING: backups are only on this droplet. Set up off-site storage (docs/backups.md)."
    fi
    if [ "$status" = 0 ]; then ping_monitor ""; else ping_monitor "/fail"; fi
    return $status
}

lifecycle() {
    offsite_enabled || die "set BACKUP_S3_BUCKET first"
    rules=$(mktemp)
    cat > "$rules" <<XML
<LifecycleConfiguration>
  <Rule><ID>frequent</ID><Filter><Prefix>${BACKUP_S3_PREFIX:-}frequent/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>${BACKUP_REMOTE_FREQUENT_DAYS:-3}</Days></Expiration></Rule>
  <Rule><ID>daily</ID><Filter><Prefix>${BACKUP_S3_PREFIX:-}daily/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>${BACKUP_REMOTE_DAILY_DAYS:-35}</Days></Expiration></Rule>
  <Rule><ID>monthly</ID><Filter><Prefix>${BACKUP_S3_PREFIX:-}monthly/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>${BACKUP_REMOTE_MONTHLY_DAYS:-400}</Days></Expiration></Rule>
</LifecycleConfiguration>
XML
    if s3 setlifecycle "$rules" "s3://$BACKUP_S3_BUCKET"; then
        echo "Storage rules set: frequent/ kept ${BACKUP_REMOTE_FREQUENT_DAYS:-3} days, daily/ ${BACKUP_REMOTE_DAILY_DAYS:-35}, monthly/ ${BACKUP_REMOTE_MONTHLY_DAYS:-400}."
    else
        echo "This storage provider didn't accept the rules through the API. Set them in its dashboard instead (docs/backups.md)."
    fi
    rm -f "$rules"
}

check_config() {
    if offsite_enabled; then
        [ -n "${BACKUP_AGE_RECIPIENTS:-}" ] || { log "FAILED: BACKUP_S3_BUCKET is set but BACKUP_AGE_RECIPIENTS is empty. Refusing to upload unencrypted data."; return 1; }
        # shellcheck disable=SC2046
        echo test | age $(recipient_args) >/dev/null 2>&1 || { log "FAILED: BACKUP_AGE_RECIPIENTS has an invalid public key"; return 1; }
        log "off-site: $(s3_url '') (encrypted to $(echo "$BACKUP_AGE_RECIPIENTS" | tr ',' ' ' | wc -w | tr -d ' ') key(s))"
    else
        log "off-site copies are OFF: backups live only on this droplet"
    fi
}

wait_for_schema() {
    has_schema() { psql -tAc "select to_regclass('public.jobs')" 2>/dev/null | grep -q jobs; }
    has_schema && return 0
    log "waiting for the API to create the schema before the first backup"
    deadline=$(( $(date +%s) + 300 ))
    while [ "$(date +%s)" -lt "$deadline" ]; do sleep 5; has_schema && return 0; done
    log "still no tables after 5 minutes; trying anyway so the problem shows up"
}

case "${1:-}" in
    now) check_config && once; exit $? ;;
    lifecycle) lifecycle; exit $? ;;
    accept-counts)
        rm -f "$STATE/restore-counts" "$STATE/restore-failed"
        echo "Baseline cleared. Running a backup and restore test now to record the new counts."
        RESTORE_TEST_HOURS=0
        check_config && once; exit $? ;;
    "") ;;
    *) die "usage: backup.sh [now|lifecycle|accept-counts]" ;;
esac

interval=$((EVERY * 60))
log "started: every ${EVERY} min; local copies: all for ${KEEP_HOURS}h, daily for ${KEEP_DAYS} days, monthly for ${KEEP_MONTHS} months"
if ! check_config; then
    # Wrong settings: report unhealthy and keep checking rather than run without encryption.
    while true; do ping_monitor "/fail"; sleep 600; check_config && break; done
fi

last=$(cat "$STATE/last-success" 2>/dev/null || echo 0)
if [ $(( $(date +%s) - last )) -lt "$interval" ] && [ -z "$(ls "$PENDING"/*/*.age 2>/dev/null)" ]; then
    log "a backup from less than ${EVERY} min ago is already on disk; waiting for the next slot"
    now=$(date +%s); sleep $(( (now / interval + 1) * interval - now ))
else
    wait_for_schema
fi

while true; do
    if once; then
        now=$(date +%s); sleep $(( (now / interval + 1) * interval - now ))
    else
        log "retrying in ${RETRY_MINUTES} minutes"; sleep $((RETRY_MINUTES * 60))
    fi
done
