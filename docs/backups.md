# Backups

The pilot backs itself up. Nothing here depends on DigitalOcean's paid droplet backups.

## What is protected

Every **30 minutes** the `backup` container makes one bundle with:

| Part | Why |
|---|---|
| The whole database | jobs, customers, technicians, licenses, history |
| Technician photos | they live outside the database |
| The server's `.env` | so a brand-new droplet can be rebuilt from a backup alone |

Each bundle is checked before it counts: the database must be a readable dump containing every
table, and checksums are recorded for every part. Once a day the newest bundle is **actually
restored** into a scratch database. That test also fails if jobs or job history ever shrink
(the app never deletes them), which catches data quietly going missing.

**Worst case:** the data entered since the last backup, **at most 30 minutes**.

## Where the copies are

1. **On the droplet** (the `backups` volume), for fast rollbacks. Kept: everything from the last
   2 days, then one per day for 30 days, then one per month for 12 months.
2. **Off-site** in S3-compatible storage at a different company. This is what saves you if the
   droplet is deleted, hacked or its disk fails. Every off-site copy is **encrypted on the droplet
   before upload**, with [age](https://age-encryption.org), to public keys whose private halves are
   **not on the server**. The storage company can't read customer data, and neither can someone who
   breaks into the droplet. Copies go to three folders, expired by storage rules: `frequent/`
   (every backup, kept 3 days), `daily/` (35 days), `monthly/` (400 days).

If the storage is unreachable, the encrypted copy waits on the droplet and uploads on the next run.

## Alarms

`docker compose ps` shows the `backup` container **unhealthy**, with the reason in
`docker compose exec backup backup-health.sh`, when:

- no good backup in the last hour
- off-site copies aren't set up (unless you set `BACKUP_LOCAL_ONLY=true` on purpose)
- an upload has been failing for over 2 hours
- the daily restore test failed, or hasn't passed in 2 days

Nobody watches `docker compose ps` at night, so set up **email alerts** (step 4 of the setup).

## One-time setup (about 20 minutes)

### 1. Create the encryption keys, on your own computers, not the server

Install age (age-encryption.org: `brew install age`, `winget install FiloSottile.age`,
or `apt install age`). Then **Ernesto and the developer each** run:

```bash
age-keygen -o miami-rescue-backup-key.txt
```

It prints `Public key: age1...`. Put both public keys, comma separated, in `.env`:

```
BACKUP_AGE_RECIPIENTS=age1ernesto...,age1developer...
```

Each private key file (the line `AGE-SECRET-KEY-1...`) goes into a **password manager**, and on
paper in a safe. Either key can restore. **If every private key is lost, the off-site backups can
never be read.** Never put a private key on the server or in the repo.

### 2. Create the storage (pick one)

**Backblaze B2** (recommended: separate company, first 10 GB free; this pilot uses far less)
- Create a **private** bucket, e.g. `miami-rescue-backups`. Optional but strongly recommended:
  turn on **Object Lock** with a 30-day default retention when creating it. Then even a stolen
  key can't delete backups for 30 days.
- Application Keys → Add a key, **only for this bucket**, Read and Write.
- `.env`: `BACKUP_S3_ENDPOINT` = the bucket's S3 endpoint (e.g. `s3.us-west-004.backblazeb2.com`),
  `BACKUP_S3_REGION` = its middle part (`us-west-004`), `BACKUP_S3_KEY` = keyID,
  `BACKUP_S3_SECRET` = applicationKey, `BACKUP_S3_BUCKET` = bucket name.
- Expiry rules: B2's API doesn't take them, so in the bucket's **Lifecycle Settings** add
  custom rules: prefix `frequent/` hide after 3 days, `daily/` after 35, `monthly/` after 400,
  each deleting 1 day after hiding.

**Cloudflare R2** (first 10 GB free)
- Create a bucket and an R2 API token with Object Read & Write for that bucket.
- `BACKUP_S3_ENDPOINT=<account-id>.r2.cloudflarestorage.com`, `BACKUP_S3_REGION=auto`,
  `BACKUP_S3_HOST_BUCKET=<account-id>.r2.cloudflarestorage.com` (path-style), plus key, secret, bucket.
- Expiry rules: `docker compose exec backup backup.sh lifecycle`.

**DigitalOcean Spaces** ($5/month; same account as the droplet, so less independent)
- Create a Space and a Spaces access key.
- `BACKUP_S3_ENDPOINT=nyc3.digitaloceanspaces.com` (your region), key, secret, bucket.
- Expiry rules: `docker compose exec backup backup.sh lifecycle`.

Also save the storage **key and secret in the password manager**: on a new droplet you need them
to download the backups.

### 3. Turn it on and check

```bash
docker compose up -d backup
docker compose exec backup backup.sh now          # one backup right away
docker compose exec backup restore.sh --list-offsite
docker compose exec backup backup-health.sh       # should say ok
```

### 4. Email alerts (free)

At healthchecks.io create a check named "Miami Rescue backups", period **30 minutes**,
grace **30 minutes**, and put its ping URL in `.env`:

```
BACKUP_PING_URL=https://hc-ping.com/your-check-id
```

`docker compose up -d backup`. You get an email if a backup fails or if backups stop arriving
(for example because the whole droplet is down).

## Everyday commands

```bash
docker compose exec backup restore.sh --list              # backups on the droplet
docker compose exec backup restore.sh --list-offsite      # backups off-site
docker compose exec backup restore.sh --verify            # test-restore the newest (safe, any time)
docker compose logs --tail 50 backup                      # what happened
```

## Rolling back (the droplet is fine, the data isn't)

For example, something was deleted by mistake at 14:10:

```bash
docker compose exec backup restore.sh --list              # pick the last backup before 14:10
docker compose stop api
docker compose exec backup restore.sh --into-live /backups/mr-20261103T183000Z.tar
docker compose start api
```

It checks the backup before touching anything, asks you to type `restore`, then replaces the
database **and** photos. Jobs entered after that backup are lost, so note them down first
from the dispatch board if you can.

## Disaster recovery (the droplet is gone)

You need: the repo, the **storage key and secret**, and **one private key**.

1. New droplet, DNS and Docker as in the README's deploy steps 1–4.
2. Create `.env` from `.env.example` with a **new** `POSTGRES_PASSWORD` and the `BACKUP_S3_*`
   storage settings. Leave the rest for step 6.
3. Start only the database and backups: `docker compose up -d --build db backup`
4. Download, decrypt and check the newest off-site backup (paste the private key when asked;
   it is never saved):
   ```bash
   docker compose exec backup restore.sh --from-offsite latest
   ```
5. Put it live: `docker compose exec backup restore.sh --into-live /backups/mr-<name>.tar`
6. Copy the old settings from the backup into `.env` (Twilio keys, `SECRET_KEY`, company phone),
   but **keep the new `POSTGRES_PASSWORD`**:
   `docker compose exec backup cat /backups/restored.env`
7. Point the DNS records at the new droplet's IP, then `docker compose up -d`.

Practise this once on a spare $6 droplet before you need it.

## "Rows went missing" alarm

The daily restore test found fewer jobs or job events than the previous test. The app never
deletes these, so look at what happened (`docker compose logs backup`, the dispatch board).
If it was deliberate, accept the new counts:

```bash
docker compose exec backup backup.sh accept-counts
```

A rollback with `--into-live` resets this check by itself.

## Later: adding DigitalOcean's droplet backups

Nothing in this setup has to change. In the DigitalOcean console: Droplet → **Backups** →
Enable. That adds whole-machine snapshots on top. Keep these backups running too: they cover
every 30 minutes rather than daily, can roll back the data without replacing the whole machine,
are encrypted, and live outside the DigitalOcean account.

## Later: moving the off-site copies to another provider

Create the new bucket and key, change the `BACKUP_S3_*` values in `.env`, then:

```bash
docker compose up -d backup
docker compose exec backup backup.sh now
docker compose exec backup backup.sh lifecycle     # if the provider supports it
```

The encryption keys stay the same. Keep the old bucket until its monthly copies are no longer
needed, or copy them across; they're readable with the same private keys.
