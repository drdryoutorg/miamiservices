"""Technician view. Each technician opens a private link; no app or password."""

from datetime import timedelta
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..jobs import STATUS_LABELS, TECH_NEXT, apply_status, log
from ..models import ACTIVE_ASSIGNED, ApnsDevice, Job, Technician, utcnow
from .. import push
from .. import location
from ..ratelimit import limit
from .. import apns, billing, dispatch, pairing, reviews
from ..models import AuditLog, Favorite
from ..schemas import ApnsDeviceIn, AvailabilityIn, LocationIn, PairIn, PushEndpointIn, PushSubIn, TechStatusIn
from ..serializers import iso, photo_url, service_out

router = APIRouter(prefix="/api/tech", tags=["technician"])


def tech_from_token(token: str, db: Session) -> Technician:
    tech = db.scalar(select(Technician).where(Technician.access_token == token))
    if not tech or not tech.active:
        raise HTTPException(status_code=404, detail="This link is no longer active. Ask dispatch for a new one.")
    return tech


@router.post("/pair")
def pair(data: PairIn, request: Request, db: Session = Depends(get_db)):
    """Trade a one-time setup code for the technician's private token, which the app then keeps.

    The code is short because someone reads it down a phone line, so the rate limit is what makes
    guessing hopeless rather than the length of the code. Every failure answers the same way: a
    caller learns whether the code they hold works, and nothing else.
    """
    limit(request, "pair", 10, 600, "Too many tries. Ask dispatch for a new code.")
    tech = pairing.redeem(db, data.code)
    if not tech:
        raise HTTPException(status_code=404, detail="That code is wrong or has expired. Ask dispatch for a new one.")
    db.commit()
    return {"token": tech.access_token, "name": tech.name}


def tech_job(j: Job) -> dict:
    q = quote(j.address)
    return {
        "id": j.id,
        "code": j.code,
        "status": j.status,
        "next_status": TECH_NEXT.get(j.status),
        "customer_name": j.customer_name,
        "customer_phone": j.customer_phone,
        "address": j.address,
        "apple_maps_url": f"https://maps.apple.com/?daddr={q}",
        "google_maps_url": f"https://www.google.com/maps/dir/?api=1&destination={q}",
        "service": service_out(j.service),
        "trade": j.trade,
        "description": j.description,
        "dispatcher_notes": j.dispatcher_notes,
        "assigned_at": iso(j.assigned_at),
        "done_at": iso(j.done_at),
    }


@router.get("/{token}")
def my_jobs(token: str, db: Session = Depends(get_db)):
    tech = tech_from_token(token, db)
    since = utcnow() - timedelta(hours=18)
    jobs = db.scalars(
        select(Job).where(
            Job.technician_id == tech.id,
            or_(Job.status.in_(ACTIVE_ASSIGNED), and_(Job.status == "done", Job.done_at >= since)),
        ).order_by(Job.assigned_at)
    ).all()
    return {
        "technician": {"name": tech.name, "photo_url": photo_url(tech), "trades": tech.trades or [],
                       "available": tech.available, "areas": tech.areas or []},
        "reputation": reviews.for_technician(db, tech.id),
        "tips": billing.tips_for(db, tech.id),
        "favorites": db.scalar(select(func.count()).select_from(Favorite).where(Favorite.technician_id == tech.id)) or 0,
        "company_phone": settings.company_phone,
        "jobs": [tech_job(j) for j in jobs],
    }


@router.post("/{token}/jobs/{job_id}/status")
def update_status(token: str, job_id: int, data: TechStatusIn, bg: BackgroundTasks, db: Session = Depends(get_db)):
    tech = tech_from_token(token, db)
    job = db.get(Job, job_id)
    if not job or job.technician_id != tech.id:
        raise HTTPException(status_code=404, detail="This job is no longer assigned to you.")
    if job.status == data.status:
        return tech_job(job)  # double tap: nothing to do
    if TECH_NEXT.get(job.status) != data.status:
        raise HTTPException(
            status_code=409,
            detail=f"This job is {STATUS_LABELS[job.status]}. Refresh to see the latest.",
        )
    apply_status(job, data.status)
    log(job, tech.name, "status", f"Technician: {STATUS_LABELS[data.status]}.")
    db.commit()
    if data.status == "done":  # they're free: a waiting job may be theirs now
        assigned = dispatch.run_waiting(db)
        db.commit()
        dispatch.announce(bg, assigned)
    return tech_job(job)


def _extra_hosts() -> tuple[str, ...]:
    return tuple(h.strip() for h in settings.push_test_hosts.split(",") if h.strip())


@router.post("/{token}/push")
def tech_subscribe(token: str, data: PushSubIn, request: Request, db: Session = Depends(get_db)):
    """This phone wants notifications for this technician's new jobs."""
    tech = tech_from_token(token, db)
    data.check_endpoint(_extra_hosts())
    push.save_subscription(db, data.model_dump(), technician_id=tech.id,
                           user_agent=request.headers.get("user-agent", ""))
    db.commit()
    return {"ok": True}


@router.post("/{token}/apns")
def tech_register_apns(token: str, data: ApnsDeviceIn, db: Session = Depends(get_db)):
    """This iPhone running the technician app wants job alerts.

    Called by the page, not by native code, and that is the point. The app's native half gets a
    token from Apple and has no idea whose phone it is on -- the technician's credential lives
    here, in the page's own storage. Having the page register the device keeps exactly one
    credential in the system, so "New private link" still cuts off a lost phone in one click.
    """
    tech = tech_from_token(token, db)
    row = db.scalar(select(ApnsDevice).where(ApnsDevice.device_token == data.device_token))
    if not row:
        row = ApnsDevice(device_token=data.device_token)
        db.add(row)
    # Reassigned rather than refused if the same handset is paired to someone else later: a
    # shared company phone passed between technicians must alert whoever is signed in now.
    row.technician_id = tech.id
    row.last_seen_at = utcnow()
    db.commit()
    return {"ok": True}


@router.delete("/{token}/push")
def tech_unsubscribe(token: str, data: PushEndpointIn, db: Session = Depends(get_db)):
    tech = tech_from_token(token, db)
    from ..models import PushSubscription
    row = db.scalar(select(PushSubscription).where(PushSubscription.endpoint == data.endpoint,
                                                   PushSubscription.technician_id == tech.id))
    if row:
        db.delete(row)
        db.commit()
    return {"ok": True}


@router.post("/{token}/push/test")
def tech_push_test(token: str, db: Session = Depends(get_db)):
    tech = tech_from_token(token, db)
    return {"phones": push.send_test(technician_id=tech.id)}


@router.get("/{token}/manifest.webmanifest")
def tech_manifest(token: str, db: Session = Depends(get_db)):
    """Lets the technician add their own jobs page to the Home Screen (needed for iPhone notifications)."""
    tech_from_token(token, db)
    return JSONResponse(
        {
            "name": "Miami Rescue 24/7: my jobs",
            "short_name": "My jobs",
            "start_url": f"/t/{token}",
            "scope": "/",
            "display": "standalone",
            "background_color": "#171B21",
            "theme_color": "#171B21",
            "icons": [
                {"src": "/icon-192.png", "sizes": "192x192", "type": "image/png"},
                {"src": "/icon-512.png", "sizes": "512x512", "type": "image/png"},
            ],
        },
        media_type="application/manifest+json",
    )


@router.post("/{token}/location")
def tech_location(token: str, data: LocationIn, request: Request, db: Session = Depends(get_db)):
    """The technician's phone sends its position while a job is On the way (never otherwise)."""
    tech = tech_from_token(token, db)
    limit(request, f"location-{tech.id}", 40, 60, "Too many location updates.")
    if not location.has_job_on_the_way(db, tech.id):
        raise HTTPException(status_code=409, detail="Location is shared only while you're on the way to a job.")
    location.save(db, tech.id, data.lat, data.lon, data.accuracy, data.heading)
    db.commit()
    return {"ok": True}



@router.post("/{token}/availability")
def set_availability(token: str, data: AvailabilityIn, bg: BackgroundTasks, db: Session = Depends(get_db)):
    """The technician's own switch: available for new jobs, or off duty (no auto-assigned jobs)."""
    tech = tech_from_token(token, db)
    if tech.available != data.available:
        tech.available = data.available
        db.add(AuditLog(actor=tech.name, action="tech_changed", technician_id=tech.id,
                        detail="Set themselves " + ("available for jobs." if data.available else "off duty.")))
        db.commit()
        if data.available:
            assigned = dispatch.run_waiting(db)
            db.commit()
            dispatch.announce(bg, assigned)
    return {"available": tech.available}
