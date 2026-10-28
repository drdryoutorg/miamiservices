#!/bin/sh
# Restore tools for the backup bundles written by backup.sh.
#
#   restore.sh --list                        backups on this droplet
#   restore.sh --list-offsite                backups in off-site storage
#   restore.sh --verify [FILE]               test-restore into a scratch database (live data untouched)
#   restore.sh --from-offsite NAME|latest    download + decrypt an off-site backup onto this droplet
#                                            (asks for the private key; it is never stored)
#   restore.sh --into-live FILE              replace the live database AND photos with FILE
#                                            (stop the API first: docker compose stop api)
#
# Run them inside the container:  docker compose exec backup restore.sh --list

set -eu
. "$(dirname "$0")/backup-lib.sh"

usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

list_offsite() {
    offsite_enabled || die "off-site storage isn't configured (BACKUP_S3_BUCKET is empty)"
    for tier in monthly daily frequent; do
        s3 ls "$(s3_url "$tier/")" 2>/dev/null | awk -v t="$tier" '{n=split($4,p,"/"); print p[n], $3, t}'
    done | sort
}

case "${1:-}" in
    --list)
        ls -lh "$BACKUP_DIR"/mr-*.tar 2>/dev/null || echo "No backups in $BACKUP_DIR yet."
        q=$(find "$PENDING" -name '*.tar.age' 2>/dev/null | wc -l | tr -d ' ')
        [ "$q" = 0 ] || echo "$q encrypted copy(ies) waiting to upload."
        ;;

    --list-offsite)
        echo "name size tier"
        list_offsite
        ;;

    --verify)
        file=${2:-$(newest_local)}
        [ -n "$file" ] && [ -f "$file" ] || die "no backup to verify"
        echo "Test-restoring $(basename "$file") into a scratch database. The live data is not touched."
        verify_bundle "$file"
        echo "This backup restores cleanly."
        ;;

    --from-offsite)
        want=${2:-latest}
        if [ "$want" = latest ]; then
            want=$(list_offsite | awk '{print $1}' | sort | tail -n 1)
            [ -n "$want" ] || die "no backups found off-site"
        fi
        want=$(basename "$want" .tar.age); want=$(basename "$want" .tar)
        tier=$(list_offsite | awk -v n="$want.tar.age" '$1 == n {print $3; exit}')
        [ -n "$tier" ] || die "$want is not in off-site storage (see --list-offsite)"
        mkdir -p "$BACKUP_DIR/.incoming"
        enc="$BACKUP_DIR/.incoming/$want.tar.age"
        echo "Downloading $tier/$want.tar.age"
        s3 get --force "$(s3_url "$tier/$want.tar.age")" "$enc" >/dev/null

        keydir=/dev/shm; [ -d "$keydir" ] && [ -w "$keydir" ] || keydir="$BACKUP_DIR/.incoming"
        keyfile=$(mktemp "$keydir/key.XXXXXX"); chmod 600 "$keyfile"
        trap 'rm -f "$keyfile"' EXIT
        if [ -n "${BACKUP_AGE_KEY_FILE:-}" ]; then
            cp "$BACKUP_AGE_KEY_FILE" "$keyfile"
        else
            echo "Paste the backup PRIVATE key (the line starting AGE-SECRET-KEY-1), then press Enter:"
            stty -echo 2>/dev/null || true
            read -r key; stty echo 2>/dev/null || true
            echo "$key" > "$keyfile"
        fi
        out="$BACKUP_DIR/$want.tar"
        if ! age -d -i "$keyfile" -o "$out.part" "$enc"; then
            rm -f "$out.part"; die "could not decrypt: wrong private key, or the file is damaged"
        fi
        rm -f "$keyfile" "$enc"
        chmod 600 "$out.part"; mv "$out.part" "$out"
        echo "Decrypted. Checking it before you use it:"
        verify_bundle "$out"
        echo
        echo "Ready: $out"
        echo "To put it live:  docker compose stop api && docker compose exec backup restore.sh --into-live $out"
        ;;

    --into-live)
        file=${2:-}
        [ -n "$file" ] && [ -f "$file" ] || die "give the backup to restore (see --list)"
        busy=$(psql -d "$PGDATABASE" -tAc \
            "select count(*) from pg_stat_activity where datname = '$PGDATABASE' and pid <> pg_backend_pid()")
        if [ "$busy" -gt 0 ]; then
            echo "$busy other connection(s) are using $PGDATABASE. Stop the API first:"
            echo "  docker compose stop api"
            exit 1
        fi
        echo "Checking $(basename "$file") before touching anything..."
        verify_bundle "$file" >/dev/null || die "this backup failed its check; nothing was changed"
        echo "This REPLACES the live database and technician photos with $(basename "$file")."
        printf 'Type the word restore to continue: '
        read -r answer
        [ "$answer" = "restore" ] || { echo "Cancelled."; exit 1; }
        work="$BACKUP_DIR/.restore-$$"; rm -rf "$work"; mkdir -p "$work/photos"
        trap 'rm -rf "$work"' EXIT
        # Unpack and check EVERYTHING before changing anything live.
        tar -xf "$file" -C "$work"
        if [ -f "$work/uploads.tar" ]; then
            safe_tar "$work/uploads.tar" || die "photos archive has unsafe paths; nothing was changed"
            tar -xf "$work/uploads.tar" -C "$work/photos" || die "could not unpack the photos; nothing was changed"
            [ -d "$UPLOADS_DIR" ] && [ -w "$UPLOADS_DIR" ] || die "photos folder $UPLOADS_DIR is not writable; nothing was changed"
        fi
        pg_restore --dbname="$PGDATABASE" --clean --if-exists --no-owner --no-privileges --exit-on-error "$work/db.dump"
        echo "Database restored."
        if [ -f "$work/uploads.tar" ]; then
            # Replace the folder's contents (not the folder itself: the API owns it).
            for old in "$UPLOADS_DIR"/* "$UPLOADS_DIR"/.[!.]*; do
                [ -e "$old" ] && rm -rf "$old"
            done
            cp -a "$work/photos/." "$UPLOADS_DIR/"
            echo "Photos restored ($(find "$UPLOADS_DIR" -type f | wc -l | tr -d ' ') files)."
        fi
        if [ -f "$work/env" ]; then
            cp "$work/env" "$BACKUP_DIR/restored.env"; chmod 600 "$BACKUP_DIR/restored.env"
            echo "The backup's settings were saved to $BACKUP_DIR/restored.env (compare with your .env;"
            echo "the live .env was NOT changed)."
        fi
        # Restoring older data legitimately means fewer rows: start the missing-rows check afresh.
        rm -f "$STATE/restore-counts" "$STATE/restore-failed"
        echo "Done. Start the API again:  docker compose start api"
        ;;

    *) usage ;;
esac
