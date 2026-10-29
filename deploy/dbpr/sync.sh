#!/bin/sh
# Keeps the mirror of Florida's licensee data up to date.
#
# The state refreshes its public-records extracts most mornings, so this syncs once a day a few
# hours after, then re-checks every licence on file against the new copy. A failed run leaves the
# previous copy in place: a stale mirror still catches a made-up number, and if it goes properly
# old the API stops trusting it and falls back to the format rules on their own.
set -eu

HOUR=${DBPR_SYNC_HOUR:-12}
MINUTE=${DBPR_SYNC_MINUTE:-20}

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') dbpr: $*"; }

log "started: syncing every day at ${HOUR}:${MINUTE} UTC"

# One sync on boot, so a fresh droplet is checking licences straight away instead of
# waiting until tomorrow.
python -m app.cli sync-dbpr || log "first sync failed; will try again at the next slot"

while true; do
    now=$(date -u +%s)
    next=$(date -u -d "today ${HOUR}:${MINUTE}" +%s)
    [ "$next" -le "$now" ] && next=$(date -u -d "tomorrow ${HOUR}:${MINUTE}" +%s)
    sleep $((next - now))
    python -m app.cli sync-dbpr || log "sync failed; keeping the copy we already have"
done
