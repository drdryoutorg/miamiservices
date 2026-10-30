"""Job state changes, shared by the dispatch board and the technician view."""

from fastapi import HTTPException

from .models import FLOW, Job, JobEvent, utcnow

STATUS_LABELS = {
    "new": "New",
    "assigned": "Assigned",
    "en_route": "On the way",
    "arrived": "Arrived",
    "done": "Done",
    "cancelled": "Cancelled",
}

# What a technician may do from each status (one step forward only).
TECH_NEXT = {"assigned": "en_route", "en_route": "arrived", "arrived": "done"}


def apply_status(job: Job, status: str, reason: str | None = None) -> None:
    now = utcnow()
    if status == "cancelled":
        job.cancelled_at = now
        job.cancel_reason = (reason or "").strip() or None
    else:
        if status != "new" and job.technician_id is None:
            raise HTTPException(status_code=409, detail="Assign a technician first.")
        job.cancelled_at = None
        job.cancel_reason = None
        position = FLOW.index(status)
        for index, step in enumerate(FLOW[1:], start=1):
            field = f"{step}_at"
            if index <= position and getattr(job, field) is None:
                setattr(job, field, now)
            elif index > position:
                setattr(job, field, None)
    job.status = status
    job.updated_at = now
    if status != "en_route" and job.technician_id:
        from sqlalchemy.orm import object_session
        from .location import forget_if_idle
        session = object_session(job)
        if session is not None:
            forget_if_idle(session, job.technician_id, except_job=job.id)


def log(job: Job, actor: str, kind: str, detail: str) -> None:
    job.events.append(JobEvent(actor=actor, kind=kind, detail=detail))
