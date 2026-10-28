#!/bin/sh
# Healthy only when backups are really working. Shown by `docker compose ps`; the reason is printed.
set -eu
. "$(dirname "$0")/backup-lib.sh"

EVERY=$(every_minutes)
RESTORE_TEST_HOURS=${BACKUP_RESTORE_TEST_HOURS:-24}
PENDING_MAX=${BACKUP_PENDING_MAX_MINUTES:-120}
now=$(date +%s)
problems=""

last=$(cat "$STATE/last-success" 2>/dev/null || echo 0)
if [ "$last" -eq 0 ]; then
    problems="$problems; no successful backup yet"
elif [ $((now - last)) -gt $(( (EVERY * 2 + 15) * 60 )) ]; then
    problems="$problems; last good backup was $(( (now - last) / 60 )) min ago (expected every $EVERY min)"
fi

if ! offsite_enabled && [ "${BACKUP_LOCAL_ONLY:-false}" != "true" ]; then
    problems="$problems; off-site copies are not set up (a lost droplet would lose every backup)"
fi

if [ -n "$(find "$PENDING" -name '*.tar.age' -mmin +"$PENDING_MAX" 2>/dev/null)" ]; then
    problems="$problems; off-site upload has been failing for over $PENDING_MAX min"
fi

if [ -f "$STATE/restore-failed" ]; then
    problems="$problems; the last restore test FAILED (docker compose logs backup; if rows were deleted on purpose: docker compose exec backup backup.sh accept-counts)"
elif [ "$last" -ne 0 ]; then
    tested=$(cat "$STATE/restore-ok" 2>/dev/null || echo 0)
    [ $((now - tested)) -gt $((RESTORE_TEST_HOURS * 2 * 3600)) ] && problems="$problems; no passing restore test in $((RESTORE_TEST_HOURS * 2))h"
fi

if [ -n "$problems" ]; then
    echo "UNHEALTHY: ${problems#; }"
    exit 1
fi
queued=$(find "$PENDING" -name '*.tar.age' 2>/dev/null | wc -l | tr -d ' ')
echo "ok: last backup $(( (now - last) / 60 )) min ago; restore tested $(( (now - $(cat "$STATE/restore-ok")) / 3600 ))h ago; $(offsite_enabled && echo "off-site on, $queued waiting" || echo "local only")"
