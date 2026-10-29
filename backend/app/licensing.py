"""Florida license rule. The ONLY place that decides whether a technician may take a job.

Hard rule from the client: electrical, plumbing and HVAC jobs can never be assigned to a
technician without a matching, unexpired Florida license on record. Emergencies do not
waive it, and the dispatcher cannot override it.
"""

import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .models import ACTIVE_ASSIGNED, Job, Technician
from .trades import LICENSE_TYPES, LICENSED_TRADES, trade_label, NUMBER_DIGITS, SHORT_NUMBER_CLASSES, license_example


def today_local() -> date:
    return datetime.now(ZoneInfo(settings.timezone)).date()


@dataclass
class Eligibility:
    ok: bool  # can be assigned without any question
    hard_block: bool  # can never be assigned (license rule or inactive)
    needs_confirm: bool  # allowed, but dispatcher must confirm (trade not on file)
    reason: str

    def as_dict(self) -> dict:
        return {
            "ok": self.ok,
            "hard_block": self.hard_block,
            "needs_confirm": self.needs_confirm,
            "reason": self.reason,
        }


def check(tech: Technician, trade: str, on: date | None = None) -> Eligibility:
    on = on or today_local()
    label = trade_label(trade)

    if not tech.active:
        return Eligibility(False, True, False, f"{tech.name} is inactive.")

    if trade in LICENSED_TRADES:
        # Two ways to be licensed for a trade: their own license, or a company license they work
        # under. Either counts, as long as it is current and the owner has verified it.
        own = [("own", lic) for lic in tech.licenses if lic.trade == trade and lic.number.strip()]
        company = [("company", cl) for cl in tech.company_licenses if cl.trade == trade]
        matching = own + company
        current = [m for m in matching if m[1].expires_on >= on]
        valid = [m for m in current if m[1].verified_at is not None]

        def who(kind, lic):
            return f"{lic.company_name}'s" if kind == "company" else f"{tech.name}'s"

        if valid:
            kind, lic = max(valid, key=lambda m: m[1].expires_on)
            via = f"covered by {lic.company_name}'s" if kind == "company" else "own"
            return Eligibility(True, False, False,
                               f"Florida {label} license {lic.number} ({via}), verified, valid until {lic.expires_on.isoformat()}.")
        if current:
            kind, lic = max(current, key=lambda m: m[1].expires_on)
            return Eligibility(
                False, True, False,
                f"Blocked: {who(kind, lic)} Florida {label} license {lic.number} hasn't been verified on DBPR yet. "
                f"The owner must verify it first.",
            )
        if matching:
            kind, last = max(matching, key=lambda m: m[1].expires_on)
            return Eligibility(
                False, True, False,
                f"Blocked: {who(kind, last)} Florida {label} license {last.number} expired on {last.expires_on.isoformat()}.",
            )
        return Eligibility(False, True, False,
                           f"Blocked: {tech.name} has no Florida {label} license on record (their own or a company's).")

    if trade in (tech.trades or []):
        return Eligibility(True, False, False, f"{label} technician.")
    return Eligibility(False, False, True, f"{label} is not listed in {tech.name}'s trades.")


def enforce(tech: Technician, trade: str, allow_trade_mismatch: bool = False) -> Eligibility:
    result = check(tech, trade)
    if result.hard_block:
        raise HTTPException(status_code=409, detail=result.reason)
    if result.needs_confirm and not allow_trade_mismatch:
        raise HTTPException(status_code=409, detail=result.reason + " Confirm to assign anyway.")
    return result


def assert_active_jobs_still_covered(db: Session, tech: Technician) -> None:
    """After a license or status change, a technician must still be licensed for every
    licensed-trade job currently assigned to them. Otherwise the change is rejected."""
    db.flush()
    db.refresh(tech)
    jobs = db.scalars(
        select(Job).where(Job.technician_id == tech.id, Job.status.in_(ACTIVE_ASSIGNED))
    ).all()
    for job in jobs:
        result = check(tech, job.trade)
        if result.hard_block:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"{tech.name} is assigned to {job.code} ({trade_label(job.trade)}). "
                    f"This change would leave that job without a valid license. "
                    f"Reassign or close {job.code} first."
                ),
            )


def normalize_license(trade: str, license_type: str, number: str, expires_on: date) -> tuple[str, str]:
    """Check a license before it is saved. Returns (class code, normalized number).
    Refuses anything that can't be a real Florida license of that trade."""
    types = LICENSE_TYPES.get(trade, {})
    code = (license_type or "").strip().upper().split(" ")[0]
    if code not in types:
        raise HTTPException(
            status_code=422,
            detail=f"{trade_label(trade)} licenses must be one of: " + ", ".join(f"{c} ({n})" for c, n in types.items()) + ".",
        )
    num = re.sub(r"[\s-]", "", (number or "").upper())
    if code in SHORT_NUMBER_CLASSES:
        # Mold numbers: DBPR drops leading zeros, so MRSR0004 typed from a card is MRSR4 on record.
        num = re.sub(rf"^{code}0+(?=\d)", code, num)
        lo, hi = NUMBER_DIGITS[code]
        ok = re.fullmatch(rf"{code}\d{{{lo},{hi}}}", num) and not re.fullmatch(rf"{code}0+", num)
    else:
        # Nearly all are the class code and its digits, but the state's own list carries a few
        # hundred with a letter in between (CACA15797, ECA000265), and those are live licenses.
        ok = re.fullmatch(rf"{code}[A-Z]?\d{{5,8}}", num)
    if not ok:
        raise HTTPException(
            status_code=422,
            detail=f"Class {code} license numbers look like {license_example(code)}: {code} followed by its digits. Copy it exactly from DBPR.",
        )
    if expires_on > today_local() + timedelta(days=settings.license_max_days_ahead):
        raise HTTPException(
            status_code=422,
            detail="Florida contractor licenses are renewed every 2 years, so this expiry date can't be right. "
                   "Use the exact date shown on DBPR.",
        )
    return code, num
