from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import address as addr
from .. import billing, location, payments, push
from ..config import settings
from ..db import get_db
from ..jobs import log
from ..models import Job, Service
from ..ratelimit import limit
from ..schemas import CaptureIn, AddressCheckIn, RequestIn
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
        "paypal_client_id": payments.client_id() if payments.enabled() else None,
        "paypal_mode": payments.mode(),
        "areas": list(addr._area_data().get("areas", {})),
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
    from .. import dispatch
    placed = dispatch.try_assign(db, job)
    db.commit()
    if placed:
        dispatch.announce(bg, [job.id])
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
        "payment": billing.view(job),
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



# ---------- Paying on the tracking page ----------

def _job_by_token(db: Session, token: str) -> Job:
    job = db.scalar(select(Job).where(Job.tracking_token == token))
    if not job:
        raise HTTPException(status_code=404, detail="We couldn't find this request.")
    return job


@router.post("/track/{token}/pay/order")
def pay_order(token: str, request: Request, db: Session = Depends(get_db)):
    """Start a PayPal payment for the job's price (the amount comes from our records, not the browser)."""
    from ..ratelimit import limit
    limit(request, f"pay-{token[:16]}", 15, 600, "Too many payment attempts. Please wait a few minutes or call us.")
    job = _job_by_token(db, token)
    if job.status != "done":
        raise HTTPException(status_code=409, detail="You can pay once the job is done.")
    if billing.status(job) in ("paid", "pending"):
        raise HTTPException(status_code=409, detail="This job has already been paid.")
    if not payments.enabled():
        raise HTTPException(status_code=503, detail="Online payment isn't available right now. Please call us to pay.")
    amount = billing.amount_due(job)
    if not amount:
        raise HTTPException(status_code=409, detail="There's no price for this job yet. Please call us.")
    job_id, code = job.id, job.code
    description = f"{settings.company_name or 'Miami Rescue 24/7'} {code}: {job.service.name_en if job.service else job.trade}"
    db.commit()  # done with the database before talking to PayPal
    order_id = payments.create_order(job_id, code, description, amount)
    from ..models import Payment
    db.add(Payment(job_id=job_id, mode=payments.mode(), order_id=order_id, amount_cents=amount))
    db.commit()
    return {"order_id": order_id}


@router.post("/track/{token}/pay/capture")
def pay_capture(token: str, data: CaptureIn, db: Session = Depends(get_db)):
    """The customer approved in PayPal: capture it and check PayPal's answer before marking it paid."""
    from ..models import Payment
    job = _job_by_token(db, token)
    pay = db.scalar(select(Payment).where(Payment.order_id == data.order_id, Payment.job_id == job.id))
    if not pay:
        raise HTTPException(status_code=404, detail="We couldn't find this payment.")
    if pay.status not in ("completed", "pending"):
        order_id = pay.order_id
        db.commit()  # done with the database before talking to PayPal
        result = payments.capture_order(order_id)
        _, problem = billing.apply_capture(db, order_id, result, actor="Customer (PayPal)")
        if problem:
            raise HTTPException(status_code=409, detail="We couldn't confirm the payment. Please call us and we'll sort it out.")
    db.expire_all()
    return billing.view(_job_by_token(db, token))


@router.post("/paypal/webhook")
async def paypal_webhook(request: Request):
    """PayPal tells us about completed payments and refunds. Only events PayPal vouches for count."""
    import json as _json
    from starlette.concurrency import run_in_threadpool
    try:
        event = _json.loads(await request.body())
    except ValueError:
        raise HTTPException(status_code=400, detail="Not JSON.")
    ok = await run_in_threadpool(payments.verify_webhook, request.headers, event)
    if not ok:
        raise HTTPException(status_code=400, detail="Webhook not verified.")
    await run_in_threadpool(_handle_webhook, event)
    return {"ok": True}


def _handle_webhook(event: dict) -> None:
    from ..db import SessionLocal
    from ..models import Payment
    kind, res = event.get("event_type", ""), event.get("resource") or {}
    with SessionLocal() as db:
        if kind == "PAYMENT.CAPTURE.COMPLETED" or kind == "PAYMENT.CAPTURE.PENDING":
            order_id = ((res.get("supplementary_data") or {}).get("related_ids") or {}).get("order_id")
            pay = db.scalar(select(Payment).where(Payment.order_id == order_id)) if order_id else None
            if pay:
                amount = res.get("amount") or {}
                billing.apply_capture(db, pay.order_id, {
                    "capture_id": res.get("id"), "capture_status": res.get("status"),
                    "currency": amount.get("currency_code"),
                    "amount_cents": payments.cents(amount["value"]) if amount.get("value") else None,
                    "custom_id": res.get("custom_id"), "payer_email": None,
                }, actor="PayPal")
        elif kind in ("PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED"):
            capture_id = res.get("id") if kind.endswith("REVERSED") else next(
                (l["href"].rstrip("/").rsplit("/", 1)[-1] for l in res.get("links", []) if l.get("rel") == "up"), None)
            if capture_id:
                billing.apply_refund(db, capture_id)
        elif kind == "PAYMENT.CAPTURE.DENIED":
            pay = db.scalar(select(Payment).where(Payment.capture_id == res.get("id")))
            if pay and pay.status != "failed":
                pay.status = "failed"
                db.commit()
