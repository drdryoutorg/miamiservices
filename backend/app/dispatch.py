"""Automatic dispatch, with the dispatcher always able to step in.

When it's on, every new job (website or phone) is assigned straight away to the best technician:
  - who passes the Florida license rule and is listed for the job's trade (no "assign anyway" cases),
  - who covers the job's county and is marked available,
  - who has fewer open jobs than the limit (default: only free technicians, so an emergency
    never waits behind another job),
  then: free first, fewest open jobs, longest since their last assignment (spreads work fairly).

If nobody fits, the job waits in "Needs a technician" with the reason, and is retried whenever a
technician finishes a job, becomes available, gets a license verified, or the settings change.

Manual override: assigning, reassigning or unassigning by hand puts the job "on hold" for manual;
auto-dispatch never touches a held job until the dispatcher presses "Let auto-assign pick".
Every automatic assignment runs the same license check as a manual one and is logged on the job.
"""

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from .address import area_of
from .jobs import apply_status, log
from .licensing import check
from .models import ACTIVE_ASSIGNED, AppSetting, Job, Technician
from .trades import trade_label

KEY = "auto_dispatch"
DEFAULTS = {"on": False, "max_open_jobs": 1}
ACTOR = "Auto-dispatch"


def get_settings(db: Session) -> dict:
    row = db.get(AppSetting, KEY)
    return {**DEFAULTS, **(row.value if row else {})}


def save_settings(db: Session, user_name: str, **changes) -> dict:
    row = db.get(AppSetting, KEY) or AppSetting(key=KEY, value={})
    row.value = {**DEFAULTS, **(row.value or {}), **{k: v for k, v in changes.items() if v is not None}}
    row.updated_by = user_name
    db.add(row)
    return row.value


def _open_counts(db: Session) -> dict[int, int]:
    rows = db.execute(select(Job.technician_id, func.count()).where(Job.status.in_(ACTIVE_ASSIGNED))
                      .group_by(Job.technician_id)).all()
    return {tid: n for tid, n in rows if tid}


def _last_assigned(db: Session) -> dict[int, object]:
    rows = db.execute(select(Job.technician_id, func.max(Job.assigned_at)).group_by(Job.technician_id)).all()
    return {tid: at for tid, at in rows if tid}


def pick(db: Session, job: Job, cfg: dict) -> tuple[Technician | None, str]:
    """The technician auto-dispatch would choose, or None and the reason in plain words."""
    area = area_of(job.zip_code)
    if not area:
        return None, "The address isn't in a county we serve, so it needs a manual decision."
    label = trade_label(job.trade)
    # Demo technicians are excluded here rather than filtered later: this is the function that
    # decides who gets real work, so it is the one place the exclusion has to hold.
    techs = db.scalars(select(Technician).where(Technician.active, Technician.demo.is_(False))).all()
    covering = [t for t in techs if area in (t.areas or [])]
    if not covering:
        return None, f"No technician is set to cover {area}."
    on_duty = [t for t in covering if t.available]
    if not on_duty:
        return None, f"Every technician who covers {area} is off duty."
    qualified = [t for t in on_duty if check(t, job.trade).ok]
    if not qualified:
        return None, f"No available technician in {area} is licensed and listed for {label}."
    counts = _open_counts(db)
    limit = max(1, int(cfg.get("max_open_jobs", 1)))
    room = [t for t in qualified if counts.get(t.id, 0) < limit]
    if not room:
        return None, f"Every {label} technician in {area} is busy right now."
    last = _last_assigned(db)
    room.sort(key=lambda t: (counts.get(t.id, 0), last.get(t.id) is not None, last.get(t.id) or 0, t.name))
    return room[0], ""


def favorite_problem(db: Session, job: Job, tech: Technician | None, cfg: dict) -> str | None:
    """Why the customer's favorite can't take this job right now (same rules as everyone), or None."""
    if not tech or not tech.active:
        return "is no longer with Miami Rescue"
    area = area_of(job.zip_code)
    if not area or area not in (tech.areas or []):
        return f"doesn't cover {area or 'this address'}"
    if not tech.available:
        return "is off duty"
    if not check(tech, job.trade).ok:
        return f"isn't licensed and listed for {trade_label(job.trade)}"
    if _open_counts(db).get(tech.id, 0) >= max(1, int(cfg.get("max_open_jobs", 1))):
        return "is busy on another job"
    return None


def try_assign(db: Session, job: Job, cfg: dict | None = None) -> bool:
    """Assign this job automatically if auto-dispatch is on and the job is waiting. Returns True if it did."""
    cfg = cfg or get_settings(db)
    if not cfg["on"] or job.status != "new" or job.technician_id or job.auto_hold:
        return False
    # One dispatch decision at a time, so two jobs arriving together can't both take the same free technician.
    db.execute(text("SELECT pg_advisory_xact_lock(424247)"))
    db.refresh(job)
    if job.status != "new" or job.technician_id or job.auto_hold:
        return False
    favorite = db.get(Technician, job.favorite_technician_id) if job.favorite_technician_id else None
    favorite_skip = favorite_problem(db, job, favorite, cfg) if job.favorite_technician_id else None
    if job.favorite_technician_id and not favorite_skip:
        tech, reason = favorite, ""
    else:
        tech, reason = pick(db, job, cfg)
    if not tech:
        if job.dispatch_note != reason:
            job.dispatch_note = reason
        return False
    result = check(tech, job.trade)
    open_now = _open_counts(db).get(tech.id, 0)
    job.technician_id, job.technician = tech.id, tech
    job.technician_name = tech.name
    job.notify_problem = None
    job.auto_assigned, job.dispatch_note = True, None
    apply_status(job, "assigned")
    why = "free now" if open_now == 0 else f"{open_now} other open job{'s' if open_now > 1 else ''}"
    if job.favorite_technician_id and tech.id == job.favorite_technician_id:
        log(job, ACTOR, "assigned", f"Auto-assigned to the customer's favorite, {tech.name}: {why}. {result.reason}")
    else:
        if job.favorite_technician_id:
            log(job, ACTOR, "note", f"The customer's favorite, {job.favorite_name}, {favorite_skip}, so another verified technician was assigned.")
        log(job, ACTOR, "assigned", f"Auto-assigned to {tech.name}: {why}, covers {area_of(job.zip_code)}. {result.reason}")
    return True


def run_waiting(db: Session) -> list[int]:
    """Try every waiting job, oldest first. Returns the ids it assigned (for notifications)."""
    cfg = get_settings(db)
    if not cfg["on"]:
        return []
    waiting = db.scalars(select(Job).where(Job.status == "new", Job.technician_id.is_(None), Job.auto_hold.is_(False))
                         .order_by(Job.created_at)).all()
    return [j.id for j in waiting if try_assign(db, j, cfg)]


def hold(job: Job) -> None:
    """A dispatcher decided by hand: auto-dispatch leaves this job alone from now on."""
    job.auto_hold, job.auto_assigned, job.dispatch_note = True, False, None


def announce(bg, job_ids: list[int]) -> None:
    """After the transaction: push notification to the technician, WhatsApp too when Twilio is on."""
    from . import push
    from .config import settings
    from .notify import send_assignment_messages
    for job_id in job_ids:
        if settings.whatsapp_mode == "twilio":
            bg.add_task(send_assignment_messages, job_id)
        bg.add_task(push.notify_assignment, job_id)
