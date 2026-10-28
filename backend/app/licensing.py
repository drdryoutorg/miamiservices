"""Florida license rule. The ONLY place that decides whether a technician may take a job.

Hard rule from the client: electrical, plumbing and HVAC jobs can never be assigned to a
technician without a matching, unexpired Florida license on record. Emergencies do not
waive it, and the dispatcher cannot override it.
"""

from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .models import ACTIVE_ASSIGNED, Job, Technician
from .trades import LICENSED_TRADES, trade_label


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
        matching = [lic for lic in tech.licenses if lic.trade == trade and lic.number.strip()]
        valid = [lic for lic in matching if lic.expires_on >= on]
        if valid:
            lic = max(valid, key=lambda item: item.expires_on)
            return Eligibility(True, False, False, f"Florida {label} license {lic.number}, valid until {lic.expires_on.isoformat()}.")
        if matching:
            last = max(matching, key=lambda item: item.expires_on)
            return Eligibility(
                False, True, False,
                f"Blocked: {tech.name}'s Florida {label} license {last.number} expired on {last.expires_on.isoformat()}.",
            )
        return Eligibility(False, True, False, f"Blocked: {tech.name} has no Florida {label} license on record.")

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
