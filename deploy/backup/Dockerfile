# The backup sidecar: PostgreSQL's client tools (same major version as the server, so
# pg_dump and pg_restore always match), age for encryption, s3cmd for off-site storage.
FROM postgres:16.15-alpine

RUN apk add --no-cache age s3cmd

COPY backup-lib.sh backup.sh backup-health.sh restore.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/backup-health.sh /usr/local/bin/restore.sh

ENTRYPOINT ["/usr/local/bin/backup.sh"]
CMD []
