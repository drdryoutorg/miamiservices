"""Florida DBPR licensee data: the official check behind every license on record.

Florida publishes its licensee lists as free public-records downloads (Chapter 119). There is no
API: these flat files are the official channel, and they are refreshed by the state most days.
We mirror the two that cover our trades into `dbpr_licenses`, then every license a dispatcher
types is checked against it:

  * the number has to exist in the state's own list;
  * its class has to be one this trade accepts (an EC number is not a plumbing license);
  * it has to read Current and Active, which is what rules out suspended, on-probation and
    inactive licenses that still carry a future expiry date;
  * the expiry comes from the state's row, not from whatever was typed.

The nightly sync re-checks every license already on file, so one that is suspended or lapses
stops counting on its own instead of waiting for someone to notice.

If the download fails or the mirror goes stale, licenses are accepted on format alone, exactly as
before this file existed. A state website being down must never stop the company dispatching an
emergency; the owner's own Verify step is still there, and the dispatch board says the check is
not running.
"""

import csv
import logging
import tempfile
from datetime import date, datetime, timezone
from pathlib import Path

import httpx
from fastapi import HTTPException
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from .config import settings
from .db import SessionLocal
from .models import AuditLog, CompanyLicense, DbprLicense, DbprSync, License
from .trades import LICENSE_TYPES, trade_label

log = logging.getLogger("dbpr")

# The extracts that carry our trades. Electrical contractors are their own board (08); air
# conditioning, mechanical and plumbing sit in the construction file; mold is board 07. All three
# share the same 22-field layout. Only classes in LICENSE_TYPES are kept (so MRSR, not MRSA).
FILES = ("lic08el.csv", "CONSTRUCTIONLICENSE_1.csv", "lic07mold.csv")

# Field positions in the extract. The files have no header row and the layout is positional,
# so these numbers are the format: see the ReadMe on the board's public-records page.
F_CLASS, F_NAME, F_DBA, F_COUNTY = 1, 2, 3, 11
F_STATUS_PRIMARY, F_STATUS_SECONDARY, F_EXPIRES = 13, 14, 17
F_NUMBER = 20  # the full number, e.g. EC13008123. Position 12 holds it without its class code.
FIELDS = 22

# Every class code we accept, across all trades, and the trade each one belongs to.
CLASS_TRADE = {code: trade for trade, codes in LICENSE_TYPES.items() for code in codes}

STATUS_REASON = {
    ("C", "I"): "is Current but Inactive, so it does not allow work.",
    ("P", "A"): "is on probation.",
    ("P", "I"): "is on probation and inactive.",
    ("S", "A"): "is suspended.",
    ("S", "I"): "is suspended and inactive.",
}


def parse_date(raw: str) -> date | None:
    try:
        return datetime.strptime(raw.strip(), "%m/%d/%Y").date()
    except ValueError:
        return None


def read_rows(path: Path) -> list[dict]:
    """Rows we care about, from one extract. Names hold commas, so this needs a real CSV reader."""
    out = []
    with path.open(newline="", encoding="latin-1") as fh:
        for row in csv.reader(fh):
            if len(row) != FIELDS:
                continue
            code = row[F_CLASS].strip().upper()
            number = row[F_NUMBER].strip().upper()
            if code not in CLASS_TRADE or not number:
                continue
            out.append({
                "number": number,
                "class_code": code,
                "licensee_name": row[F_NAME].strip()[:200],
                "dba_name": row[F_DBA].strip()[:200],
                "county": row[F_COUNTY].strip()[:4],
                "status_primary": row[F_STATUS_PRIMARY].strip().upper()[:2],
                "status_secondary": row[F_STATUS_SECONDARY].strip().upper()[:2],
                "expires_on": parse_date(row[F_EXPIRES]),
            })
    return out


# Say who we are rather than dressing up as a browser: this is one small daily request for a
# file the state publishes for exactly this purpose, and DBPR can see whose it is.
USER_AGENT = "MiamiRescue247-Dispatch/1.0 (licence verification; one daily public-records fetch)"


def download(name: str, into: Path) -> Path:
    target = into / name
    url = settings.dbpr_extract_base.rstrip("/") + "/" + name
    with httpx.stream("GET", url, timeout=180, follow_redirects=True,
                      headers={"User-Agent": USER_AGENT}) as resp:
        resp.raise_for_status()
        with target.open("wb") as fh:
            for chunk in resp.iter_bytes():
                fh.write(chunk)
    return target


def sync(db: Session) -> tuple[bool, str]:
    """Rebuild the mirror. Returns (ok, note). Never raises: a failed sync leaves the last
    good copy in place rather than emptying the table."""
    try:
        rows: list[dict] = []
        with tempfile.TemporaryDirectory() as tmp:
            for name in FILES:
                rows += read_rows(download(name, Path(tmp)))
    except Exception as exc:  # noqa: BLE001 - the state's site being down is not our failure
        return record(db, False, 0, f"Download failed: {exc}")

    seen: dict[str, dict] = {}
    for row in rows:
        seen[row["number"]] = row  # one row per number; later rows win
    fresh = list(seen.values())

    previous = db.scalar(select(func.count()).select_from(DbprLicense)) or 0
    if len(fresh) < 1000:
        return record(db, False, len(fresh), f"Only {len(fresh)} rows parsed; keeping the last copy.")
    if previous and len(fresh) < previous * 0.8:
        return record(db, False, len(fresh),
                      f"{len(fresh)} rows is far fewer than the {previous} we had; keeping the last copy.")

    db.execute(delete(DbprLicense))
    db.bulk_insert_mappings(DbprLicense, fresh)
    return record(db, True, len(fresh), f"Loaded {len(fresh)} licenses from {len(FILES)} state files.")


def record(db: Session, ok: bool, rows: int, note: str) -> tuple[bool, str]:
    db.add(DbprSync(ok=ok, rows=rows, note=note[:500]))
    db.commit()
    (log.info if ok else log.warning)("DBPR sync: %s", note)
    return ok, note


def last_good(db: Session) -> DbprSync | None:
    return db.scalar(select(DbprSync).where(DbprSync.ok.is_(True)).order_by(DbprSync.id.desc()).limit(1))


def usable(db: Session) -> bool:
    """Is the mirror present and recent enough to refuse a license on its say-so?"""
    if not settings.dbpr_check:
        return False
    row = last_good(db)
    if not row:
        return False
    age = (datetime.now(timezone.utc) - row.ran_at).days
    return age <= settings.dbpr_max_age_days


def find(db: Session, number: str) -> DbprLicense | None:
    return db.get(DbprLicense, number.strip().upper())


def problem(trade: str, code: str, number: str, row: DbprLicense | None) -> str | None:
    """Why this license can't be accepted, or None if the state's own record is clean."""
    if row is None:
        return (f"DBPR has no license {number}. Check the number against the state's licensee "
                f"search; only licenses that exist on the public record can be used.")
    if row.class_code != code:
        return (f"DBPR lists {number} as a {row.class_code} license, not {code}.")
    if CLASS_TRADE.get(row.class_code) != trade:
        return (f"DBPR lists {number} as a {row.class_code} license, which is not "
                f"{trade_label(trade)}.")
    pair = (row.status_primary, row.status_secondary)
    if pair != ("C", "A"):
        return f"DBPR says {number} " + STATUS_REASON.get(pair, f"is not active ({row.status_primary}{row.status_secondary}).")
    return None


def vet(db: Session, trade: str, code: str, number: str, typed_expiry: date) -> date:
    """Check a license against the state's record before it is saved. Returns the expiry date to
    store: DBPR's own, so a date typed to look current can't stand in for the real one."""
    if not usable(db):
        return typed_expiry  # mirror missing or stale: fall back to the format rules alone
    row = find(db, number)
    reason = problem(trade, code, number, row)
    if reason:
        raise HTTPException(status_code=422, detail=reason)
    return row.expires_on or typed_expiry


def states_for(db: Session, numbers) -> dict:
    """The state's row for each of these license numbers that it has (for showing next to them)."""
    numbers = {n.strip().upper() for n in numbers if n}
    if not numbers:
        return {}
    return {r.number: r for r in db.scalars(select(DbprLicense).where(DbprLicense.number.in_(numbers)))}


def recheck_all(db: Session) -> list[str]:
    """After a sync: drop the verification from every license the state no longer backs, so a
    suspended or lapsed one stops counting without anyone having to notice. Covers technicians'
    own licenses and the company licenses they work under. Each change goes in the audit trail."""
    if not usable(db):
        return []
    changed = []
    own = [(lic, lic.technician_id, f"{lic.number}") for lic in db.scalars(select(License)).all()]
    company = [(cl, None, f"{cl.company_name}'s {cl.number}") for cl in db.scalars(select(CompanyLicense)).all()]
    for lic, tech_id, label in own + company:
        row = find(db, lic.number)
        reason = problem(lic.trade, lic.license_type, lic.number, row)
        if row is not None and row.expires_on and row.expires_on != lic.expires_on:
            lic.expires_on = row.expires_on
            changed.append(f"{label}: expiry corrected to {row.expires_on.isoformat()} from DBPR.")
        if reason and lic.verified_at is not None:
            lic.verified_at, lic.verified_by = None, None
            line = f"{label}: no longer verified. {reason}"
            changed.append(line)
            db.add(AuditLog(actor="DBPR nightly check", action="license_unverified", technician_id=tech_id, detail=line))
    if changed:
        db.commit()
    return changed


def run_sync() -> tuple[bool, str, list[str]]:
    """One whole pass, for the CLI and the nightly container."""
    with SessionLocal() as db:
        ok, note = sync(db)
        changes = recheck_all(db) if ok else []
    return ok, note, changes


def status(db: Session) -> dict:
    """What the dispatch board shows about the check itself."""
    row = last_good(db)
    return {
        "on": usable(db),
        "checked_at": row.ran_at.isoformat() if row else None,
        "licenses": row.rows if row else 0,
    }
