"""Leakage signals (brief rule 7): simple flags for the owner, not accusations.

1. Repeat client went quiet: a customer had 2+ finished jobs with the same technician, their last job
   was with that technician, and they haven't requested anything for QUIET_DAYS. The classic sign of
   "next time, call me directly".
2. Cancelled, but looks completed: a job cancelled after the technician arrived (or after it was
   marked done). The work may have happened anyway, outside Rescue.

The owner marks each one reviewed (with a note). The key includes the latest job it's based on, so a
reviewed signal comes back only if something new happens.
"""

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Job, SignalReview, utcnow

QUIET_DAYS = 60
MIN_JOBS_TOGETHER = 2


def _reviewed(db: Session) -> dict[tuple[str, str], SignalReview]:
    return {(r.kind, r.key): r for r in db.scalars(select(SignalReview))}


def repeat_quiet(db: Session) -> list[dict]:
    now = utcnow()
    # Invented customers must never become a business signal. These two queries read the whole
    # job history to tell Ernesto something about real people, and a seeded demo customer would
    # show up as a real one who went quiet.
    jobs = db.scalars(select(Job).where(Job.customer_phone.is_not(None), Job.demo.is_(False))
                      .order_by(Job.created_at)).all()
    by_phone: dict[str, list[Job]] = {}
    for j in jobs:
        by_phone.setdefault(j.customer_phone, []).append(j)
    out = []
    for phone, js in by_phone.items():
        latest = max(js, key=lambda j: j.created_at)
        if latest.created_at > now - timedelta(days=QUIET_DAYS):
            continue                                         # still requesting through Rescue
        done = [j for j in js if j.status == "done" and j.technician_name]
        if not done:
            continue
        last_done = max(done, key=lambda j: j.done_at or j.created_at)
        tech_key = (last_done.technician_id, last_done.technician_name)
        together = [j for j in done if (j.technician_id, j.technician_name) == tech_key]
        if len(together) < MIN_JOBS_TOGETHER:
            continue
        out.append({
            "key": f"{phone}:{last_done.technician_id or last_done.technician_name}:{last_done.id}",
            "customer_name": last_done.customer_name, "customer_phone": phone,
            "technician_id": last_done.technician_id, "technician_name": last_done.technician_name,
            "jobs_together": len(together), "jobs": [j.code for j in together],
            "last_job_code": last_done.code,
            "last_job_at": (last_done.done_at or last_done.created_at).isoformat(),
            "days_quiet": (now - latest.created_at).days,
        })
    out.sort(key=lambda r: -r["days_quiet"])
    return out


def _reached_site(job: Job):
    """When the technician first reached the site, from the activity log (it keeps every status change,
    even after a job is reopened and its timestamps are cleared). None if they never arrived or finished."""
    hits = [e.at for e in job.events if e.kind == "status" and (
        e.detail.startswith(("Technician: Arrived", "Technician: Done"))
        or e.detail.split(".")[0].endswith(("→ Arrived", "→ Done")))]
    times = [t for t in hits + [job.arrived_at, job.done_at] if t]
    return min(times) if times else None


def cancelled_after_arrival(db: Session) -> list[dict]:
    out = []
    for j in db.scalars(select(Job).where(Job.status == "cancelled", Job.demo.is_(False))
                        .order_by(Job.cancelled_at.desc())).all():
        reached = _reached_site(j)
        if not reached:
            continue
        on_site = max(0, int((j.cancelled_at - reached).total_seconds() // 60)) if j.cancelled_at else None
        cancelled_by = next((e.actor for e in reversed(j.events) if e.kind == "status" and "Cancelled" in (e.detail or "")), None)
        out.append({
            "key": str(j.id), "job_id": j.id, "code": j.code, "customer_name": j.customer_name, "customer_phone": j.customer_phone,
            "technician_name": j.technician_name, "arrived_at": reached.isoformat(),
            "was_marked_done": any(e.kind == "status" and ("Done" in (e.detail or "")) for e in j.events),
            "cancelled_at": j.cancelled_at.isoformat() if j.cancelled_at else None,
            "minutes_on_site": on_site, "reason": j.cancel_reason, "cancelled_by": cancelled_by,
        })
    return out


def overview(db: Session) -> dict:
    reviewed = _reviewed(db)

    def mark(kind, rows):
        for r in rows:
            rev = reviewed.get((kind, r["key"]))
            r["reviewed"] = {"by": rev.reviewed_by, "at": rev.reviewed_at.isoformat(), "note": rev.note} if rev else None
        return rows

    quiet = mark("repeat_quiet", repeat_quiet(db))
    cancelled = mark("cancelled_after_arrival", cancelled_after_arrival(db))
    open_count = sum(1 for r in quiet + cancelled if not r["reviewed"])
    return {"repeat_quiet": quiet, "cancelled_after_arrival": cancelled, "open": open_count,
            "quiet_days": QUIET_DAYS, "min_jobs": MIN_JOBS_TOGETHER}
