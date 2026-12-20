"""Dispatch board API (login required)."""

import secrets
from datetime import timedelta
from io import BytesIO
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Request, UploadFile
from PIL import Image, ImageOps
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..jobs import STATUS_LABELS, apply_status, log
from ..licensing import assert_active_jobs_still_covered, check, normalize_license
from ..models import (
    ACTIVE_ASSIGNED, AuditLog, CompanyLicense, Job, JourneymanCard, License, Service, Technician, User, new_token, utcnow,
)
from .. import dbpr, pairing, push
from ..notify import send_assignment_messages
from ..routers.public import create_job, set_address
from ..schemas import (
    PushEndpointIn, PushSubIn,
    AssignIn, JobUpdateIn, LicenseIn, NoteIn, StaffJobIn, StatusIn,
    AmountIn, FollowUpIn, SignalReviewIn, TipPayoutIn, VisibilityIn, AvailabilityIn, DispatchSettingsIn, CardIn, CompanyLicenseIn, CoverageIn, PasswordIn, TechnicianIn, TechnicianUpdateIn, VerifyIn, WhatsappLogIn,
)
from .. import dispatch
from ..security import confirm_password, current_owner, current_user
from ..serializers import company_license_out, iso, job_detail, job_out, tech_out
from ..trades import DBPR_LOOKUP_URL, LICENSE_TYPES, trade_label
from ..utils import normalize_phone

router = APIRouter(prefix="/api", tags=["dispatch"])


def active_counts(db: Session) -> dict[int, int]:
    rows = db.execute(
        select(Job.technician_id, func.count())
        .where(Job.technician_id.is_not(None), Job.status.in_(ACTIVE_ASSIGNED))
        .group_by(Job.technician_id)
    ).all()
    return {tech_id: count for tech_id, count in rows}


def get_job(db: Session, job_id: int) -> Job:
    job = db.get(Job, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    return job


def detail(db: Session, job: Job) -> dict:
    db.refresh(job)
    # The assign dropdown. A demo technician must not be offerable, or a dispatcher picks one
    # by accident and a real customer's job goes to a phone belonging to an App Store reviewer.
    techs = db.scalars(select(Technician)
                       .where(Technician.active, Technician.demo.is_(False))
                       .order_by(Technician.name)).all()
    return job_detail(job, list(techs), active_counts(db))


# ---------- Jobs ----------

@router.get("/jobs")
def list_jobs(days: int = 2, q: str = "", user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Open jobs, plus jobs closed in the last `days` days."""
    since = utcnow() - timedelta(days=max(0, min(days, 90)))
    stmt = select(Job).where(
        Job.demo.is_(False),
        or_(Job.status.not_in(("done", "cancelled")), Job.updated_at >= since),
    )
    if q.strip():
        term = f"%{q.strip()}%"
        # Repeated, not appended, because this branch replaces the statement rather than
        # narrowing it -- invented jobs must stay off the board when someone searches too.
        stmt = select(Job).where(Job.demo.is_(False), or_(
            Job.code.ilike(term), Job.customer_name.ilike(term),
            Job.customer_phone.ilike(term), Job.address.ilike(term),
        ))
    rows = db.scalars(stmt.order_by(Job.created_at.desc()).limit(500)).all()
    return [job_out(j) for j in rows]


@router.post("/jobs", status_code=201)
def create_staff_job(data: StaffJobIn, bg: BackgroundTasks, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = create_job(db, data, "phone", user.name)
    db.commit()
    if dispatch.try_assign(db, job):
        db.commit()
        dispatch.announce(bg, [job.id])
    else:
        db.commit()  # keeps the reason it couldn't be placed yet
    return detail(db, job)


@router.get("/jobs/{job_id}")
def read_job(job_id: int, bg: BackgroundTasks, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = get_job(db, job_id)
    if job.payments:                       # re-check with PayPal in the background (webhooks can be dropped)
        from .. import reconcile
        bg.add_task(reconcile.check_job, job.id)
    return detail(db, job)


@router.post("/jobs/{job_id}/payments/check")
def check_payments_now(job_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """'Check with PayPal now': ask PayPal about this job's payments right away."""
    from .. import reconcile
    job = get_job(db, job_id)
    db.commit()                            # nothing open while we talk to PayPal
    reconcile.check_job(job.id, force=True)
    db.expire_all()
    return detail(db, get_job(db, job_id))


@router.patch("/jobs/{job_id}")
def update_job(job_id: int, data: JobUpdateIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = get_job(db, job_id)
    changes = []
    if data.service_code is not None and data.service_code != job.service.code:
        service = db.scalar(select(Service).where(Service.code == data.service_code))
        if not service:
            raise HTTPException(status_code=422, detail="Unknown service.")
        if job.technician and job.status in ACTIVE_ASSIGNED:
            result = check(job.technician, service.trade)
            if result.hard_block:
                log(job, user.name, "blocked", f"Service change to {service.name_en} refused. {result.reason}")
                db.commit()
                raise HTTPException(status_code=409, detail=result.reason + " Reassign the job first.")
        job.service_id, job.service, job.trade = service.id, service, service.trade
        changes.append(f"service → {service.name_en}")
    if data.name is not None:
        job.customer_name = data.name.strip()
        changes.append("name")
    if data.phone is not None:
        job.customer_phone = normalize_phone(data.phone)
        changes.append("phone")
    if data.street is not None or data.unit is not None or data.zip_code is not None:
        set_address(
            job,
            data.street if data.street is not None else (job.street or job.address),
            data.unit if data.unit is not None else (job.unit or ""),
            data.zip_code if data.zip_code is not None else (job.zip_code or ""),
            customer=False,
        )
        changes.append("address")
    if data.description is not None:
        job.description = data.description.strip()
        changes.append("description")
    if data.language is not None:
        job.language = data.language
        changes.append("language")
    if data.dispatcher_notes is not None:
        job.dispatcher_notes = data.dispatcher_notes.strip()
        changes.append("notes for technician")
    if changes:
        job.updated_at = utcnow()
        log(job, user.name, "edited", "Updated " + ", ".join(changes) + ".")
    db.commit()
    return detail(db, job)


@router.post("/jobs/{job_id}/assign")
def assign(job_id: int, data: AssignIn, bg: BackgroundTasks,
           user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = get_job(db, job_id)
    if job.status in ("done", "cancelled"):
        raise HTTPException(status_code=409, detail="This job is closed. Reopen it before assigning.")
    tech = db.get(Technician, data.technician_id)
    if not tech:
        raise HTTPException(status_code=404, detail="Technician not found.")

    result = check(tech, job.trade)
    if result.hard_block:
        log(job, user.name, "blocked", f"Assignment to {tech.name} refused. {result.reason}")
        db.commit()
        raise HTTPException(status_code=409, detail=result.reason)
    if result.needs_confirm and not data.allow_trade_mismatch:
        raise HTTPException(status_code=409, detail=result.reason + " Confirm to assign anyway.")

    previous = job.technician
    job.technician_id, job.technician = tech.id, tech
    job.technician_name = tech.name
    job.notify_problem = None  # fresh messages go out for the new assignment
    dispatch.hold(job)  # decided by hand: auto-dispatch leaves it alone
    apply_status(job, "assigned")
    text = f"Assigned to {tech.name}"
    if previous and previous.id != tech.id:
        text += f" (reassigned from {previous.name})"
    text += ". Trade not on file, confirmed by dispatcher." if result.needs_confirm else "."
    log(job, user.name, "assigned", text)
    db.commit()
    if settings.whatsapp_mode == "twilio":
        bg.add_task(send_assignment_messages, job.id)
    bg.add_task(push.notify_assignment, job.id)
    return detail(db, job)


@router.post("/jobs/{job_id}/unassign")
def unassign(job_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = get_job(db, job_id)
    if job.status not in ACTIVE_ASSIGNED:
        raise HTTPException(status_code=409, detail="Only open, assigned jobs can be unassigned.")
    name = job.technician.name if job.technician else "technician"
    job.technician_id, job.technician = None, None
    job.technician_name = None
    dispatch.hold(job)  # unassigned by hand: auto-dispatch won't just put someone back on it
    apply_status(job, "new")
    log(job, user.name, "unassigned", f"Removed {name}. Job is back to New, held for manual assignment.")
    db.commit()
    return detail(db, job)


@router.post("/jobs/{job_id}/status")
def set_status(job_id: int, data: StatusIn, bg: BackgroundTasks, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = get_job(db, job_id)
    if data.status == "new" and job.technician_id:
        raise HTTPException(status_code=409, detail="Unassign the technician to move the job back to New.")
    if data.status in ACTIVE_ASSIGNED and job.technician:
        # Reopening or moving a job keeps the license rule in force.
        result = check(job.technician, job.trade)
        if result.hard_block:
            raise HTTPException(status_code=409, detail=result.reason + " Assign a licensed technician.")
    old = job.status
    apply_status(job, data.status, data.reason)
    detail_text = f"Status {STATUS_LABELS[old]} → {STATUS_LABELS[data.status]}"
    if data.status == "cancelled" and data.reason:
        detail_text += f". Reason: {data.reason.strip()}"
    log(job, user.name, "status", detail_text + ".")
    db.commit()
    assigned = dispatch.run_waiting(db) if data.status in ("done", "cancelled", "new") else []
    if assigned:
        db.commit()
        dispatch.announce(bg, assigned)
    return detail(db, job)


@router.post("/jobs/{job_id}/address-confirmed")
def confirm_address(job_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Dispatcher confirmed the address with the customer (e.g. by phone)."""
    job = get_job(db, job_id)
    job.address_verified = True
    job.address_note = f"Confirmed with the customer by {user.name}."
    log(job, user.name, "address", "Address confirmed with the customer.")
    db.commit()
    return detail(db, job)


@router.post("/jobs/{job_id}/notify-handled")
def notify_handled(job_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Dispatcher dealt with a failed WhatsApp message (called the person, sent it manually)."""
    job = get_job(db, job_id)
    if job.notify_problem:
        log(job, user.name, "note", f"Handled: {job.notify_problem}.")
        job.notify_problem = None
        db.commit()
    return detail(db, job)


@router.delete("/jobs/{job_id}")
def delete_job(job_id: int, data: PasswordIn, request: Request,
               user: User = Depends(current_owner), db: Session = Depends(get_db)):
    """Owner only, password required, and only for cancelled jobs. The deletion is kept in the
    audit trail (who, which job, which customer) even though the job itself is gone."""
    confirm_password(user, data.password, request)
    job = get_job(db, job_id)
    if job.status != "cancelled":
        raise HTTPException(status_code=409, detail="Only cancelled jobs can be deleted.")
    if job.payments:
        raise HTTPException(status_code=409, detail="This job has payment records, so it's kept for the books. It stays in Closed.")
    if job.review is not None:
        raise HTTPException(status_code=409, detail="This job has a customer rating, so it's kept with the technician's record. It stays in Closed.")
    db.add(AuditLog(actor=user.name, action="job_deleted", technician_id=None,
                    detail=f"Deleted cancelled job {job.code} ({job.customer_name}, {job.address})."))
    db.delete(job)
    db.commit()
    return {"ok": True}


@router.post("/jobs/{job_id}/notes")
def add_note(job_id: int, data: NoteIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = get_job(db, job_id)
    log(job, user.name, "note", data.text.strip())
    db.commit()
    return detail(db, job)


@router.post("/jobs/{job_id}/whatsapp-log")
def whatsapp_log(job_id: int, data: WhatsappLogIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = get_job(db, job_id)
    who = "customer" if data.target == "customer" else (job.technician.name if job.technician else "technician")
    log(job, user.name, "whatsapp_manual", f"Opened WhatsApp to send the message to {who}.")
    db.commit()
    return detail(db, job)


# ---------- Phone notifications for dispatchers ----------

@router.post("/push")
def dispatcher_subscribe(data: PushSubIn, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """This phone or computer wants a notification for every new request."""
    from .tech import _extra_hosts
    data.check_endpoint(_extra_hosts())
    push.save_subscription(db, data.model_dump(), user_id=user.id, user_agent=request.headers.get("user-agent", ""))
    db.commit()
    return {"ok": True}


@router.delete("/push")
def dispatcher_unsubscribe(data: PushEndpointIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from ..models import PushSubscription
    row = db.scalar(select(PushSubscription).where(PushSubscription.endpoint == data.endpoint,
                                                   PushSubscription.user_id == user.id))
    if row:
        db.delete(row)
        db.commit()
    return {"ok": True}


@router.post("/push/test")
def dispatcher_push_test(user: User = Depends(current_user)):
    return {"phones": push.send_test(user_id=user.id)}


# ---------- Technicians ----------

@router.get("/technicians")
def list_technicians(user: User = Depends(current_user), db: Session = Depends(get_db)):
    counts = active_counts(db)
    techs = db.scalars(select(Technician).order_by(Technician.active.desc(), Technician.name)).all()
    states = dbpr.states_for(db, [lic.number for t in techs for lic in t.licenses]
                             + [cl.number for t in techs for cl in t.company_licenses])
    favs = favorite_counts(db)
    return {
        "technicians": [tech_out(t, counts.get(t.id, 0), states, favs.get(t.id, 0)) for t in techs],
        "license_types": LICENSE_TYPES,
        "dbpr_url": DBPR_LOOKUP_URL,
        "dbpr": dbpr.status(db),
        "can_verify": user.role == "owner",
    }


def audit(db: Session, user: User, action: str, tech: Technician | None, detail: str) -> None:
    db.add(AuditLog(actor=user.name, action=action, technician_id=tech.id if tech else None, detail=detail))


def describe(lic: License) -> str:
    return f"{trade_label(lic.trade)} {lic.license_type} {lic.number}, expires {lic.expires_on.isoformat()}"


def unique_number(db: Session, number: str, exclude_id: int | None = None) -> None:
    other = db.scalar(select(License).where(License.number == number, License.id != (exclude_id or 0)))
    if other:
        owner = db.get(Technician, other.technician_id)
        raise HTTPException(
            status_code=409,
            detail=f"License {number} is already on record for {owner.name if owner else 'another technician'}. "
                   f"One license belongs to one person.",
        )


def get_tech(db: Session, tech_id: int) -> Technician:
    tech = db.get(Technician, tech_id)
    if not tech:
        raise HTTPException(status_code=404, detail="Technician not found.")
    return tech


def favorite_counts(db: Session) -> dict[int, int]:
    from sqlalchemy import func
    from ..models import Favorite
    return dict(db.execute(select(Favorite.technician_id, func.count()).group_by(Favorite.technician_id)).all())


def tech_response(db: Session, tech: Technician) -> dict:
    db.refresh(tech)
    states = dbpr.states_for(db, [lic.number for lic in tech.licenses] + [cl.number for cl in tech.company_licenses])
    return tech_out(tech, active_counts(db).get(tech.id, 0), states, favorite_counts(db).get(tech.id, 0))


@router.post("/technicians", status_code=201)
def create_technician(data: TechnicianIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    tech = Technician(name=data.name.strip(), phone=normalize_phone(data.phone), trades=sorted(set(data.trades)),
                      areas=data.areas)
    db.add(tech)
    db.flush()
    audit(db, user, "tech_added", tech, f"Added {tech.name} ({tech.phone}), trades: {', '.join(tech.trades)}.")
    db.commit()
    return tech_response(db, tech)


@router.patch("/technicians/{tech_id}")
def update_technician(tech_id: int, data: TechnicianUpdateIn, bg: BackgroundTasks,
                      user: User = Depends(current_user), db: Session = Depends(get_db)):
    tech = get_tech(db, tech_id)
    changes = []
    if data.name is not None and data.name.strip() != tech.name:
        changes.append(f"name {tech.name} → {data.name.strip()}")
        tech.name = data.name.strip()
    if data.phone is not None and normalize_phone(data.phone) != tech.phone:
        changes.append(f"phone {tech.phone} → {normalize_phone(data.phone)}")
        tech.phone = normalize_phone(data.phone)
    if data.trades is not None and sorted(set(data.trades)) != sorted(tech.trades or []):
        changes.append(f"trades → {', '.join(sorted(set(data.trades)))}")
        tech.trades = sorted(set(data.trades))
    if data.active is False and tech.active:
        if active_counts(db).get(tech.id):
            raise HTTPException(status_code=409, detail=f"{tech.name} still has open jobs. Reassign or close them first.")
    if data.active is not None and data.active != tech.active:
        changes.append("reactivated" if data.active else "deactivated")
        tech.active = data.active
    if data.areas is not None and data.areas != sorted(tech.areas or []):
        changes.append(f"areas → {', '.join(data.areas) or 'none'}")
        tech.areas = data.areas
    if data.available is not None and data.available != tech.available:
        changes.append("available for jobs" if data.available else "off duty")
        tech.available = data.available
    if changes:
        audit(db, user, "tech_changed", tech, "; ".join(changes) + ".")
    db.commit()
    if changes:
        _redispatch(db, bg)
    return tech_response(db, tech)


@router.post("/technicians/{tech_id}/photo")
async def upload_photo(tech_id: int, file: UploadFile = File(...),
                       user: User = Depends(current_user), db: Session = Depends(get_db)):
    tech = get_tech(db, tech_id)
    raw = await file.read()
    if len(raw) > 15 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Photo is larger than 15 MB.")
    try:
        img = ImageOps.exif_transpose(Image.open(BytesIO(raw))).convert("RGB")
    except Exception:
        raise HTTPException(status_code=422, detail="That file isn't a photo we can read. Use JPG or PNG.")
    img = ImageOps.fit(img, (512, 512), method=Image.Resampling.LANCZOS)
    folder = Path(settings.upload_dir)
    folder.mkdir(parents=True, exist_ok=True)
    name = f"tech-{tech.id}-{secrets.token_hex(6)}.jpg"
    img.save(folder / name, "JPEG", quality=85)
    if tech.photo:
        (folder / tech.photo).unlink(missing_ok=True)
    tech.photo = name
    audit(db, user, "photo", tech, "Photo changed.")
    db.commit()
    return tech_response(db, tech)


@router.post("/technicians/{tech_id}/link")
def regenerate_link(tech_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """New private link for the technician. The old link stops working immediately.

    This is also how a phone is cut off: the app holds the same token the link does, so rotating it
    logs the app out too. Any setup code still in the air is dropped at the same time, otherwise
    revoking a lost phone could be undone by a code someone had already written down.
    """
    tech = get_tech(db, tech_id)
    tech.access_token = new_token()
    pairing.clear(tech)
    audit(db, user, "link", tech, "New private link; the old one and any app signed in with it stopped working.")
    db.commit()
    return tech_response(db, tech)


@router.post("/technicians/{tech_id}/pairing-code")
def app_setup_code(tech_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """A short code the technician types once to set the phone app up.

    Replaces any code they already had, so a code that went astray stops working the moment a
    second one is issued.
    """
    tech = get_tech(db, tech_id)
    if tech.demo:
        # Issuing here would hand back a fifteen-minute code and quietly replace the standing one,
        # locking App Review out of the app with nothing on screen to say why.
        raise HTTPException(
            status_code=400,
            detail="This is the demo technician for App Review. Its code is a standing one and is "
                   "set on the server. Use \"New private link\" to revoke access instead.",
        )
    code, expires_at = pairing.issue(db, tech)
    audit(db, user, "pairing", tech, f"Issued; good for {int(pairing.VALID_FOR.total_seconds() // 60)} minutes.")
    db.commit()
    return {"code": pairing.format_code(code), "expires_at": iso(expires_at), "minutes": int(pairing.VALID_FOR.total_seconds() // 60)}


@router.post("/technicians/{tech_id}/licenses", status_code=201)
def add_license(tech_id: int, data: LicenseIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    tech = get_tech(db, tech_id)
    code, number = normalize_license(data.trade, data.license_type, data.number, data.expires_on)
    unique_number(db, number)
    expires_on = dbpr.vet(db, data.trade, code, number, data.expires_on)
    lic = License(trade=data.trade, license_type=code, number=number, expires_on=expires_on)
    tech.licenses.append(lic)
    if data.trade not in (tech.trades or []):
        tech.trades = sorted(set((tech.trades or []) + [data.trade]))
    audit(db, user, "license_added", tech, f"Added {describe(lic)}. Not verified yet.")
    db.commit()
    return tech_response(db, tech)


def get_license(db: Session, tech: Technician, license_id: int) -> License:
    lic = db.get(License, license_id)
    if not lic or lic.technician_id != tech.id:
        raise HTTPException(status_code=404, detail="License not found.")
    return lic


@router.put("/technicians/{tech_id}/licenses/{license_id}")
def update_license(tech_id: int, license_id: int, data: LicenseIn,
                   user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Any change makes the license unverified again, so a date pushed forward or a number
    swapped can't be used until the owner checks it on DBPR."""
    tech = get_tech(db, tech_id)
    lic = get_license(db, tech, license_id)
    code, number = normalize_license(data.trade, data.license_type, data.number, data.expires_on)
    unique_number(db, number, exclude_id=lic.id)
    expires_on = dbpr.vet(db, data.trade, code, number, data.expires_on)
    before = describe(lic)
    lic.trade, lic.license_type, lic.number, lic.expires_on = data.trade, code, number, expires_on
    if describe(lic) == before:
        return tech_response(db, tech)  # nothing changed: keep the verification
    lic.verified_at, lic.verified_by = None, None
    assert_active_jobs_still_covered(db, tech)
    audit(db, user, "license_changed", tech, f"Changed {before} → {describe(lic)}. Needs verifying again.")
    db.commit()
    return tech_response(db, tech)


@router.post("/technicians/{tech_id}/licenses/{license_id}/verify")
def verify_license(tech_id: int, license_id: int, data: VerifyIn, bg: BackgroundTasks,
                   user: User = Depends(current_owner), db: Session = Depends(get_db)):
    """Owner only: confirms the license was checked on DBPR (active, right person, same expiry)."""
    if not data.confirmed:
        raise HTTPException(status_code=422, detail="Tick the box to confirm you checked it on DBPR.")
    tech = get_tech(db, tech_id)
    lic = get_license(db, tech, license_id)
    from ..licensing import today_local
    if lic.expires_on < today_local():
        raise HTTPException(status_code=409, detail="This license has expired. Update it with the renewed license from DBPR.")
    # Licenses entered before the format rules existed must be corrected before they can count.
    try:
        normalize_license(lic.trade, lic.license_type, lic.number, lic.expires_on)
    except HTTPException as exc:
        raise HTTPException(status_code=422, detail=f"Edit this license first: {exc.detail}")
    # The state's record is checked again here: the mirror may have moved on since it was entered.
    if dbpr.usable(db):
        reason = dbpr.problem(lic.trade, lic.license_type, lic.number, dbpr.find(db, lic.number))
        if reason:
            raise HTTPException(status_code=422, detail=reason)
    lic.verified_at, lic.verified_by = utcnow(), user.name
    audit(db, user, "license_verified", tech, f"Verified {describe(lic)} on DBPR.")
    db.commit()
    _redispatch(db, bg)
    return tech_response(db, tech)


@router.delete("/technicians/{tech_id}/licenses/{license_id}")
def delete_license(tech_id: int, license_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    tech = get_tech(db, tech_id)
    lic = get_license(db, tech, license_id)
    text = describe(lic)
    tech.licenses.remove(lic)
    assert_active_jobs_still_covered(db, tech)
    audit(db, user, "license_removed", tech, f"Removed {text}.")
    db.commit()
    return tech_response(db, tech)


@router.get("/technicians/{tech_id}/history")
def technician_history(tech_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    tech = get_tech(db, tech_id)
    rows = db.scalars(select(AuditLog).where(AuditLog.technician_id == tech.id).order_by(AuditLog.id.desc()).limit(200)).all()
    return [{"at": r.at.isoformat(), "actor": r.actor, "action": r.action, "detail": r.detail} for r in rows]


@router.delete("/technicians/{tech_id}")
def delete_technician(tech_id: int, data: PasswordIn, request: Request,
                      user: User = Depends(current_owner), db: Session = Depends(get_db)):
    """Owner only, password required, and only once the technician is deactivated. Their licenses,
    link and phone alerts go with them; past jobs keep their name; the audit trail keeps the record."""
    confirm_password(user, data.password, request)
    tech = get_tech(db, tech_id)
    if tech.active:
        raise HTTPException(status_code=409, detail="Deactivate the technician first.")
    photo = tech.photo
    audit(db, user, "tech_deleted", tech, f"Deleted {tech.name} ({tech.phone}) with {len(tech.licenses)} license(s).")
    db.flush()
    db.delete(tech)
    db.commit()
    if photo:
        (Path(settings.upload_dir) / photo).unlink(missing_ok=True)
    return {"ok": True}



# ---------- Company licenses (technicians who work under a company's license) ----------

def describe_company(cl: CompanyLicense) -> str:
    return f"{cl.company_name}'s {trade_label(cl.trade)} {cl.license_type} {cl.number}, expires {cl.expires_on.isoformat()}"


def get_company_license(db: Session, cl_id: int) -> CompanyLicense:
    cl = db.get(CompanyLicense, cl_id)
    if not cl:
        raise HTTPException(status_code=404, detail="Company license not found.")
    return cl


def company_response(db: Session, cl: CompanyLicense) -> dict:
    db.refresh(cl)
    return company_license_out(cl, dbpr.find(db, cl.number), with_techs=True)


def unique_company_number(db: Session, number: str, exclude_id: int | None = None) -> None:
    other = db.scalar(select(CompanyLicense).where(CompanyLicense.number == number, CompanyLicense.id != (exclude_id or 0)))
    if other:
        raise HTTPException(status_code=409,
                            detail=f"{number} is already on file for {other.company_name}. Add the technician to it instead.")


def covered_techs_still_ok(db: Session, cl: CompanyLicense) -> None:
    """A company license can't change in a way that leaves an open job without a valid license."""
    for tech in list(cl.technicians):
        assert_active_jobs_still_covered(db, tech)


@router.get("/company-licenses")
def list_company_licenses(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(CompanyLicense).order_by(CompanyLicense.company_name, CompanyLicense.trade)).all()
    states = dbpr.states_for(db, [cl.number for cl in rows])
    return {
        "company_licenses": [company_license_out(cl, states.get(cl.number), with_techs=True) for cl in rows],
        "license_types": LICENSE_TYPES,
        "dbpr_url": DBPR_LOOKUP_URL,
        "dbpr": dbpr.status(db),
        "can_verify": user.role == "owner",
    }


@router.post("/company-licenses", status_code=201)
def add_company_license(data: CompanyLicenseIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    code, number = normalize_license(data.trade, data.license_type, data.number, data.expires_on)
    unique_company_number(db, number)
    expires_on = dbpr.vet(db, data.trade, code, number, data.expires_on)
    cl = CompanyLicense(company_name=data.company_name.strip(), trade=data.trade, license_type=code,
                        number=number, expires_on=expires_on)
    db.add(cl)
    db.flush()
    audit(db, user, "company_license_added", None, f"Added {describe_company(cl)}. Not verified yet.")
    db.commit()
    return company_response(db, cl)


@router.put("/company-licenses/{cl_id}")
def update_company_license(cl_id: int, data: CompanyLicenseIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Any change makes it unverified again, for every technician it covers."""
    cl = get_company_license(db, cl_id)
    code, number = normalize_license(data.trade, data.license_type, data.number, data.expires_on)
    unique_company_number(db, number, exclude_id=cl.id)
    expires_on = dbpr.vet(db, data.trade, code, number, data.expires_on)
    before = describe_company(cl)
    cl.company_name, cl.trade, cl.license_type, cl.number, cl.expires_on = (
        data.company_name.strip(), data.trade, code, number, expires_on)
    if describe_company(cl) == before:
        return company_response(db, cl)
    cl.verified_at, cl.verified_by = None, None
    db.flush()
    covered_techs_still_ok(db, cl)
    audit(db, user, "company_license_changed", None, f"Changed {before} to {describe_company(cl)}. Needs verifying again.")
    db.commit()
    return company_response(db, cl)


@router.post("/company-licenses/{cl_id}/verify")
def verify_company_license(cl_id: int, data: VerifyIn, bg: BackgroundTasks, user: User = Depends(current_owner), db: Session = Depends(get_db)):
    """Owner only: the company license was checked on DBPR (active, the right company, same expiry)."""
    if not data.confirmed:
        raise HTTPException(status_code=422, detail="Tick the box to confirm you checked it on DBPR.")
    cl = get_company_license(db, cl_id)
    from ..licensing import today_local
    if cl.expires_on < today_local():
        raise HTTPException(status_code=409, detail="This license has expired. Update it with the renewed license from DBPR.")
    if dbpr.usable(db):
        reason = dbpr.problem(cl.trade, cl.license_type, cl.number, dbpr.find(db, cl.number))
        if reason:
            raise HTTPException(status_code=422, detail=reason)
    cl.verified_at, cl.verified_by = utcnow(), user.name
    audit(db, user, "company_license_verified", None, f"Verified {describe_company(cl)} on DBPR.")
    db.commit()
    _redispatch(db, bg)
    return company_response(db, cl)


@router.delete("/company-licenses/{cl_id}")
def delete_company_license(cl_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    cl = get_company_license(db, cl_id)
    text, techs = describe_company(cl), list(cl.technicians)
    cl.technicians.clear()
    db.flush()
    for tech in techs:
        assert_active_jobs_still_covered(db, tech)
        audit(db, user, "coverage_removed", tech, f"No longer covered by {text} (company license removed).")
    audit(db, user, "company_license_removed", None, f"Removed {text}.")
    db.delete(cl)
    db.commit()
    return {"ok": True}


@router.post("/technicians/{tech_id}/coverage", status_code=201)
def add_coverage(tech_id: int, data: CoverageIn, bg: BackgroundTasks, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """This technician works under that company license."""
    tech = get_tech(db, tech_id)
    cl = get_company_license(db, data.company_license_id)
    if cl not in tech.company_licenses:
        tech.company_licenses.append(cl)
        if cl.trade not in (tech.trades or []):
            tech.trades = sorted(set((tech.trades or []) + [cl.trade]))
        audit(db, user, "coverage_added", tech, f"Covered by {describe_company(cl)}.")
        db.commit()
        _redispatch(db, bg)
    return tech_response(db, tech)


@router.delete("/technicians/{tech_id}/coverage/{cl_id}")
def remove_coverage(tech_id: int, cl_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    tech = get_tech(db, tech_id)
    cl = get_company_license(db, cl_id)
    if cl in tech.company_licenses:
        tech.company_licenses.remove(cl)
        db.flush()
        assert_active_jobs_still_covered(db, tech)
        audit(db, user, "coverage_removed", tech, f"No longer covered by {describe_company(cl)}.")
        db.commit()
    return tech_response(db, tech)


# ---------- Journeyman cards (recorded and tracked; they don't unlock jobs on their own) ----------

@router.post("/technicians/{tech_id}/cards", status_code=201)
def add_card(tech_id: int, data: CardIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from datetime import timedelta as _td
    from ..licensing import today_local
    tech = get_tech(db, tech_id)
    if data.expires_on > today_local() + _td(days=1500):
        raise HTTPException(status_code=422, detail="Use the expiry date printed on the card.")
    number = data.number.strip().upper()
    if any(c.number == number and c.trade == data.trade for c in tech.cards):
        raise HTTPException(status_code=409, detail="That card is already on file for this technician.")
    card = JourneymanCard(county=data.county.strip(), trade=data.trade, number=number, expires_on=data.expires_on)
    tech.cards.append(card)
    audit(db, user, "card_added", tech,
          f"Added {card.county} {trade_label(card.trade)} journeyman card {card.number}, expires {card.expires_on.isoformat()}.")
    db.commit()
    return tech_response(db, tech)


@router.delete("/technicians/{tech_id}/cards/{card_id}")
def delete_card(tech_id: int, card_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    tech = get_tech(db, tech_id)
    card = next((c for c in tech.cards if c.id == card_id), None)
    if not card:
        raise HTTPException(status_code=404, detail="Card not found.")
    tech.cards.remove(card)
    audit(db, user, "card_removed", tech, f"Removed {card.county} {trade_label(card.trade)} journeyman card {card.number}.")
    db.commit()
    return tech_response(db, tech)



# ---------- Live map: technicians on the way ----------

@router.get("/locations")
def live_locations(user: User = Depends(current_user), db: Session = Depends(get_db)):
    from .. import location
    from ..serializers import photo_url
    jobs = db.scalars(select(Job).where(Job.status == "en_route", Job.demo.is_(False))
                      .order_by(Job.en_route_at)).all()
    rows = []
    for j in jobs:
        rows.append({
            "job": {"id": j.id, "code": j.code, "customer_name": j.customer_name, "address": j.address,
                    "area": job_out(j)["area"], "en_route_at": j.en_route_at.isoformat() if j.en_route_at else None},
            "technician": {"id": j.technician.id, "name": j.technician.name, "photo_url": photo_url(j.technician)} if j.technician else None,
            "location": location.snapshot(db, j),
            "destination": location.destination(j),
        })
    db.commit()  # done with the database before (maybe) asking Google
    for r in rows:
        r["eta"] = location.eta(r["job"]["id"], r["location"], r["destination"])
    return {"on_the_way": rows, "maps_key": settings.google_maps_browser_key or None}



# ---------- Auto-dispatch ----------

def _redispatch(db: Session, bg: BackgroundTasks) -> None:
    """Something changed that may let waiting jobs be placed: try them (only if auto-dispatch is on)."""
    assigned = dispatch.run_waiting(db)
    db.commit()
    if assigned:
        dispatch.announce(bg, assigned)


def dispatch_view(db: Session) -> dict:
    cfg = dispatch.get_settings(db)
    # Without this the demo technician, which has no areas on purpose, would sit in Ernesto's
    # settings page forever as a "technician without an area" he is being asked to go fix.
    techs = db.scalars(select(Technician).where(Technician.active, Technician.demo.is_(False))).all()
    return {**cfg, "technicians_without_area": sorted(t.name for t in techs if not t.areas),
            "technicians_off_duty": sorted(t.name for t in techs if not t.available)}


@router.get("/dispatch/settings")
def read_dispatch_settings(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return dispatch_view(db)


@router.put("/dispatch/settings")
def update_dispatch_settings(data: DispatchSettingsIn, bg: BackgroundTasks,
                             user: User = Depends(current_user), db: Session = Depends(get_db)):
    before = dispatch.get_settings(db)
    after = dispatch.save_settings(db, user.name, on=data.on, max_open_jobs=data.max_open_jobs)
    if after != before:
        parts = []
        if after["on"] != before["on"]:
            parts.append("turned auto-dispatch " + ("on" if after["on"] else "off"))
        if after["max_open_jobs"] != before["max_open_jobs"]:
            parts.append(f"open-job limit {before['max_open_jobs']} → {after['max_open_jobs']}")
        db.add(AuditLog(actor=user.name, action="dispatch_settings", technician_id=None, detail="; ".join(parts).capitalize() + "."))
    db.commit()
    _redispatch(db, bg)
    return dispatch_view(db)


@router.post("/jobs/{job_id}/auto")
def release_to_auto(job_id: int, bg: BackgroundTasks, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Undo the manual hold on a waiting job and let auto-dispatch place it now."""
    job = get_job(db, job_id)
    if job.status != "new":
        raise HTTPException(status_code=409, detail="Only jobs waiting for a technician can go back to auto-assign.")
    if not dispatch.get_settings(db)["on"]:
        raise HTTPException(status_code=409, detail="Auto-dispatch is off. Turn it on first.")
    job.auto_hold = False
    log(job, user.name, "note", "Released to auto-dispatch.")
    db.commit()
    if dispatch.try_assign(db, job):
        db.commit()
        dispatch.announce(bg, [job.id])
    else:
        db.commit()
    return detail(db, job)



# ---------- Price of a job ----------

@router.patch("/jobs/{job_id}/amount")
def set_amount(job_id: int, data: AmountIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Change what the customer pays for this job (or go back to the service's fixed price)."""
    from .. import billing, payments
    job = get_job(db, job_id)
    if billing.closed_by_refund(job):
        raise HTTPException(status_code=409, detail="This job was fully refunded and is closed. Open a new job to charge again.")
    if billing.status(job) in ("paid", "pending"):
        raise HTTPException(status_code=409, detail="This job is already paid. To charge a different amount, refund it in PayPal and open a new job.")
    before = billing.amount_due(job)
    job.amount_cents = int(data.amount_usd * 100) if data.amount_usd is not None else None
    after = billing.amount_due(job)
    if before != after:
        fmt = lambda c: f"${payments.money(c)}" if c else "no price"  # noqa: E731
        why = "" if data.amount_usd is not None else " (back to the service price)"
        log(job, user.name, "note", f"Amount changed from {fmt(before)} to {fmt(after)}{why}.")
    db.commit()
    return detail(db, job)



# ---------- Reviews (admin) ----------

def _review_row(r) -> dict:
    from .. import reviews
    job = r.job if hasattr(r, "job") else None
    return {**reviews.staff_view(r), "job": {"id": job.id, "code": job.code, "customer_name": job.customer_name,
                                               "customer_phone": job.customer_phone, "trade": job.trade} if job else None}


@router.get("/reviews")
def list_reviews(show: str = "all", technician_id: int | None = None,
                 user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Every rating with its job, customer and technician. show=call: 1-2 stars not yet followed up."""
    from .. import reviews
    from ..models import Review
    stmt = select(Review).order_by(Review.created_at.desc())
    if show == "call":
        stmt = stmt.where(Review.stars <= reviews.LOW_STARS, Review.followed_up_at.is_(None))
    elif show == "low":
        stmt = stmt.where(Review.stars <= reviews.LOW_STARS)
    if technician_id:
        stmt = stmt.where(Review.technician_id == technician_id)
    rows = db.scalars(stmt.limit(300)).all()
    jobs = {j.id: j for j in db.scalars(select(Job).where(Job.id.in_([r.job_id for r in rows])))} if rows else {}
    out = []
    for r in rows:
        r.job = jobs.get(r.job_id)
        out.append(_review_row(r))
    return {"reviews": out, "needs_call": reviews.needs_call(db), "tag_labels": reviews.TAG_LABELS}


@router.get("/reviews/summary")
def reviews_summary(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Per technician: average, count, low ratings and how often each tag comes up (patterns, not single ratings)."""
    from .. import reviews
    from ..models import Review
    by_tech: dict = {}
    for r in db.scalars(select(Review)).all():
        key = r.technician_id or f"name:{r.technician_name}"
        t = by_tech.setdefault(key, {"technician_id": r.technician_id, "name": r.technician_name, "stars": [], "tags": {}})
        t["stars"].append(r.stars)
        for tag in r.tags or []:
            t["tags"][tag] = t["tags"].get(tag, 0) + 1
    rows = [{"technician_id": t["technician_id"], "name": t["name"], "count": len(t["stars"]),
             "average": round(sum(t["stars"]) / len(t["stars"]), 1),
             "low": sum(1 for s in t["stars"] if s <= reviews.LOW_STARS), "tags": t["tags"]} for t in by_tech.values()]
    rows.sort(key=lambda r: (r["average"], -r["count"]))
    return {"technicians": rows, "tag_labels": reviews.TAG_LABELS}


@router.get("/reviews/attention")
def reviews_attention(user: User = Depends(current_user), db: Session = Depends(get_db)):
    from .. import reviews
    return {"needs_call": reviews.needs_call(db)}


@router.post("/reviews/{review_id}/follow-up")
def follow_up_review(review_id: int, data: FollowUpIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """A dispatcher called the customer about a low rating."""
    from ..models import Review
    r = db.get(Review, review_id)
    if not r:
        raise HTTPException(status_code=404, detail="Review not found.")
    r.followed_up_at, r.followed_up_by, r.follow_up_note = utcnow(), user.name, data.note.strip()
    job = db.get(Job, r.job_id)
    log(job, user.name, "note", "Called the customer about their rating." + (f" {r.follow_up_note}" if r.follow_up_note else ""))
    db.commit()
    r.job = job
    return _review_row(r)


@router.post("/reviews/{review_id}/visibility")
def review_visibility(review_id: int, data: VisibilityIn, user: User = Depends(current_owner), db: Session = Depends(get_db)):
    """Owner only: keep a review off the public card (its stars still count)."""
    from ..models import Review
    r = db.get(Review, review_id)
    if not r:
        raise HTTPException(status_code=404, detail="Review not found.")
    if r.hidden != data.hidden:
        r.hidden = data.hidden
        db.add(AuditLog(actor=user.name, action="review_visibility", technician_id=r.technician_id,
                        detail=("Hid" if data.hidden else "Showed") + f" a {r.stars}-star review on the public card."))
        db.commit()
    r.job = db.get(Job, r.job_id)
    return _review_row(r)



# ---------- Tips (100% to the technician): earned, paid out, owed ----------

@router.get("/technicians/{tech_id}/tips")
def technician_tips(tech_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from .. import billing
    get_tech(db, tech_id)
    return billing.tips_for(db, tech_id, with_payouts=True)


@router.post("/technicians/{tech_id}/tip-payouts", status_code=201)
def record_tip_payout(tech_id: int, data: TipPayoutIn, user: User = Depends(current_owner), db: Session = Depends(get_db)):
    """Owner only: record money handed to the technician from their tips (never more than they're owed)."""
    from .. import billing, payments
    from ..models import TipPayout
    tech = get_tech(db, tech_id)
    cents = int(data.amount_usd * 100)
    owed = billing.tips_for(db, tech_id)["owed_cents"]
    if cents > owed:
        raise HTTPException(status_code=409, detail=f"Only ${payments.money(owed)} in tips is owed to {tech.name}.")
    db.add(TipPayout(technician_id=tech.id, technician_name=tech.name, amount_cents=cents, note=data.note.strip(), recorded_by=user.name))
    audit(db, user, "tip_payout", tech, f"Paid out ${payments.money(cents)} in tips" + (f" ({data.note.strip()})." if data.note.strip() else "."))
    db.commit()
    return billing.tips_for(db, tech_id, with_payouts=True)



@router.get("/favorites/lookup")
def favorite_lookup(phone: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """For phone jobs: does this caller have a favorite technician? (Name only, for the dispatcher.)"""
    from ..models import Favorite
    from ..utils import normalize_phone
    try:
        number = normalize_phone(phone)
    except HTTPException:
        return {"favorite": None}
    fav = db.scalar(select(Favorite).where(Favorite.customer_phone == number))
    tech = db.get(Technician, fav.technician_id) if fav else None
    return {"favorite": {"id": tech.id, "name": tech.name, "active": tech.active} if tech else None}



# ---------- Leakage signals (owner only) ----------

@router.get("/signals")
def leakage_signals(user: User = Depends(current_owner), db: Session = Depends(get_db)):
    from .. import signals
    return signals.overview(db)


@router.get("/signals/count")
def leakage_signal_count(user: User = Depends(current_owner), db: Session = Depends(get_db)):
    from .. import signals
    return {"open": signals.overview(db)["open"]}


@router.post("/signals/review")
def review_signal(data: SignalReviewIn, user: User = Depends(current_owner), db: Session = Depends(get_db)):
    """The owner looked into a signal. It stays quiet unless something new happens."""
    from .. import signals
    from ..models import SignalReview
    rows = signals.overview(db)[data.kind]
    if not any(r["key"] == data.key for r in rows):
        raise HTTPException(status_code=404, detail="That signal isn't open any more.")
    existing = db.scalar(select(SignalReview).where(SignalReview.kind == data.kind, SignalReview.key == data.key))
    if not existing:
        db.add(SignalReview(kind=data.kind, key=data.key, note=data.note.strip(), reviewed_by=user.name))
        label = "repeat client who went quiet" if data.kind == "repeat_quiet" else "job cancelled after arrival"
        db.add(AuditLog(actor=user.name, action="signal_reviewed", technician_id=None,
                        detail=f"Reviewed a leakage signal ({label}, {data.key})." + (f" {data.note.strip()}" if data.note.strip() else "")))
        db.commit()
    return signals.overview(db)
