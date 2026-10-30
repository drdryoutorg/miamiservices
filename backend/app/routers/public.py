from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import address as addr
from .. import location, push
from ..config import settings
from ..db import get_db
from ..jobs import log
from ..models import Job, Service
from ..ratelimit import limit
from ..schemas import AddressCheckIn, RequestIn
from ..serializers import iso, photo_url, service_out
from ..trades import TRADES
from ..utils import check_street, normalize_phone

router = APIRouter(prefix="/api", tags=["public"])


@router.get("/config")
def config():
    return {
        "company_name": settings.company_name,
        "company_phone": settings.company_phone,
        "whatsapp_mode": settings.whatsapp_mode,
        "address_strict": settings.address_strict,
        "push_key": settings.vapid_public_key if push.enabled() else None,
        "maps_key": settings.google_maps_browser_key or None,
        "international_phones": settings.allow_international_phones,
        "trades": TRADES,
    }


@router.get("/services")
def services(db: Session = Depends(get_db)):
    rows = db.scalars(select(Service).where(Service.active).order_by(Service.sort_order, Service.id)).all()
    return [service_out(s) for s in rows]


@router.post("/address/check")
def address_check(data: AddressCheckIn, request: Request):
    """The form calls this before sending, so customers can fix a typo or an out-of-area ZIP."""
    limit(request, "address", 30, 600, "Too many address checks. Send your request or call us.")
    return addr.check(check_street(data.street), data.zip_code)


def set_address(job: Job, street: str, unit: str, zip_raw: str, customer: bool) -> None:
    """Fill the job's address fields and run the checks. Customers outside the service area are
    refused with a clear message; dispatchers may enter any address, but it is flagged."""
    zip_code = addr.clean_zip(zip_raw)
    if not zip_code:
        raise HTTPException(status_code=422, detail="Enter a 5-digit ZIP code.")
    notes = []
    if not addr.in_service_area(zip_code):
        if customer:
            raise HTTPException(status_code=422, detail="out_of_area")
        notes.append(f"ZIP {zip_code} is outside the service area.")
    street, unit = check_street(street), (unit or "").strip()
    result = addr.census_lookup(street, zip_code)
    if customer and result.verified is False and settings.address_strict:
        raise HTTPException(status_code=422, detail="address_not_found")
    found_in = addr.matched_zip(result)
    if found_in and not addr.in_service_area(found_in):
        if customer:
            raise HTTPException(status_code=422, detail="out_of_area")
        notes.append(f"The address is in ZIP {found_in}, outside the service area.")
    notes.insert(0, result.note)
    job.street, job.unit, job.zip_code = street, unit, zip_code
    job.address = addr.format_address(street, unit, zip_code, result.city_line)
    job.address_verified = result.verified
    job.address_note = " ".join(notes)[:300]
    job.lat, job.lon = result.lat, result.lon


def create_job(db: Session, data, source: str, actor: str) -> Job:
    service = db.scalar(select(Service).where(Service.code == data.service_code, Service.active))
    if not service:
        raise HTTPException(status_code=422, detail="Choose a service from the list.")
    job = Job(
        customer_name=data.name.strip(),
        customer_phone=normalize_phone(data.phone),
        service_id=service.id,
        trade=service.trade,
        description=(data.description or "").strip(),
        language=data.language,
        source=source,
        dispatcher_notes=getattr(data, "dispatcher_notes", "") or "",
    )
    job.service = service
    set_address(job, data.street, data.unit, data.zip_code, customer=(source == "web"))
    db.add(job)
    db.flush()
    job.code = f"MR-{1000 + job.id}"
    log(job, actor, "created", f"Request received ({'web form' if source == 'web' else 'phone'}).")
    return job


@router.post("/requests", status_code=201)
def submit_request(data: RequestIn, request: Request, bg: BackgroundTasks, db: Session = Depends(get_db)):
    limit(request, "request", 6, 600, "Too many requests from this device. Call us instead.")
    if data.website:
        # Bot filled the hidden field. Pretend success, store nothing.
        return {"code": "MR-0000", "tracking_token": "x"}
    job = create_job(db, data, "web", "Customer")
    db.commit()
    bg.add_task(push.notify_new_request, job.id)
    return {"code": job.code, "tracking_token": job.tracking_token}


@router.get("/track/{token}")
def track(token: str, db: Session = Depends(get_db)):
    job = db.scalar(select(Job).where(Job.tracking_token == token))
    if not job:
        raise HTTPException(status_code=404, detail="We couldn't find this request.")
    tech = job.technician if job.status not in ("new",) else None
    live = location.snapshot(db, job)
    there = location.destination(job) if live else None
    out = {
        "code": job.code,
        "status": job.status,
        "language": job.language,
        "service": service_out(job.service),
        "trade": job.trade,
        "customer_first_name": job.customer_name.split(" ")[0],
        "technician": ({"name": tech.name, "trades": tech.trades or [], "photo_url": photo_url(tech)} if tech
                       else {"name": job.technician_name, "trades": [], "photo_url": None}
                       if job.status != "new" and job.technician_name else None),
        "created_at": iso(job.created_at),
        "assigned_at": iso(job.assigned_at),
        "en_route_at": iso(job.en_route_at),
        "arrived_at": iso(job.arrived_at),
        "done_at": iso(job.done_at),
        "cancelled_at": iso(job.cancelled_at),
        "company_phone": settings.company_phone,
        "company_name": settings.company_name,
        "location": live,
        "destination": there,
    }
    job_id = job.id
    db.commit()  # done with the database before (maybe) asking Google
    out["eta"] = location.eta(job_id, live, there)
    return out


@router.get("/media/{name}")
def media(name: str):
    if "/" in name or "\\" in name or name.startswith("."):
        raise HTTPException(status_code=404)
    path = Path(settings.upload_dir) / name
    if not path.is_file():
        raise HTTPException(status_code=404)
    return FileResponse(path, headers={"Cache-Control": "public, max-age=86400"})
