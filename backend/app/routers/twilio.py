"""Delivery reports from Twilio.

Twilio accepting a message only means it was queued. Whether it reached the phone is reported
here afterwards. The common failure in Miami is a customer whose number isn't on WhatsApp:
the job gets a red flag on the dispatch board so someone calls them.

Every request is checked against Twilio's signature, so nobody else can write to our jobs.
"""

import base64
import hashlib
import hmac
import logging

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from ..config import settings
from ..db import SessionLocal
from sqlalchemy import or_, select

from ..models import ACTIVE_ASSIGNED, Job, JobEvent, Technician, utcnow

router = APIRouter(prefix="/api/twilio", tags=["twilio"])

# Plain-English meaning of the WhatsApp errors a dispatcher can act on.
ERRORS = {
    "63003": "this number isn't on WhatsApp",
    "63024": "this number isn't on WhatsApp",
    "63016": "WhatsApp refused a free-text message (template missing or not approved)",
    "63018": "WhatsApp rate limit reached",
    "63032": "the person blocked or opted out of our messages",
    "63049": "WhatsApp chose not to deliver this message",
    "63051": "the WhatsApp sender isn't set up correctly",
    "21211": "the phone number is invalid",
    "21614": "the number can't receive messages",
}


def expected_signature(url: str, params: dict[str, list[str]]) -> str:
    payload = url + "".join(k + v for k in sorted(params) for v in sorted(params[k]))
    digest = hmac.new(settings.twilio_auth_token.encode(), payload.encode(), hashlib.sha1).digest()
    return base64.b64encode(digest).decode()


async def verified_form(request: Request):
    """The form Twilio posted, after checking Twilio's signature on it."""
    if not settings.twilio_auth_token:
        raise HTTPException(status_code=404)
    form = await request.form()
    params: dict[str, list[str]] = {}
    for key, value in form.multi_items():
        params.setdefault(key, []).append(str(value))
    # Twilio signs the public URL it called, which Caddy forwards to us as http://api:8000/...
    public_url = f"{settings.staff_base_url.rstrip('/')}{request.url.path}"
    if request.url.query:
        public_url += f"?{request.url.query}"
    given = request.headers.get("X-Twilio-Signature", "")
    if not hmac.compare_digest(given, expected_signature(public_url, params)):
        raise HTTPException(status_code=403, detail="Bad signature")
    return form


@router.post("/inbound")
async def inbound(request: Request):
    """Someone replied to our WhatsApp number. Attach it to their most recent job and flag it,
    so a reply like "gate code 4411" or "please cancel" is seen at night."""
    form = await verified_form(request)
    phone = str(form.get("From", "")).removeprefix("whatsapp:")
    body = str(form.get("Body", "")).strip()
    media = int(form.get("NumMedia", "0") or 0)
    text = body[:500] + (f" [+{media} photo/file, see Twilio Console]" if media else "")
    with SessionLocal() as db:
        tech = db.scalar(select(Technician).where(Technician.phone == phone))
        if tech:
            who = tech.name
            job = db.scalar(select(Job).where(Job.technician_id == tech.id, Job.status.in_(ACTIVE_ASSIGNED))
                            .order_by(Job.assigned_at.desc()))
        else:
            who = "Customer"
            job = db.scalar(select(Job).where(Job.customer_phone == phone)
                            .order_by(or_(Job.status.in_(("done", "cancelled")), False), Job.created_at.desc()))
        if job:
            db.add(JobEvent(job_id=job.id, actor=who, kind="whatsapp_in", detail=f"Replied on WhatsApp: {text}"))
            job.notify_problem = f"{who} replied on WhatsApp: {text}"[:200]
            job.updated_at = utcnow()
            db.commit()
        else:
            logging.getLogger("twilio").warning("WhatsApp from %s matched no job: %s", phone, text)
    # Empty TwiML: no automatic answer.
    return Response(content="<Response></Response>", media_type="application/xml")


@router.post("/status")
async def status(request: Request):
    form = await verified_form(request)

    status_value = form.get("MessageStatus", "")
    target = request.query_params.get("target", "customer")
    try:
        job_id = int(request.query_params.get("job", ""))
    except ValueError:
        return Response(status_code=204)
    sid = form.get("MessageSid", "")

    if status_value in ("failed", "undelivered"):
        code = str(form.get("ErrorCode", ""))
        reason = ERRORS.get(code, f"error {code}" if code else "no reason given")
        with SessionLocal() as db:
            job = db.get(Job, job_id)
            if job:
                job.notify_problem = f"WhatsApp to the {target} not delivered: {reason}"
                job.updated_at = utcnow()
                db.add(JobEvent(job_id=job_id, actor="System", kind="whatsapp_failed",
                                detail=f"WhatsApp to {target} was NOT delivered ({reason}). Call them or send it another way. {sid}"))
                db.commit()
    elif status_value in ("delivered", "read"):
        with SessionLocal() as db:
            if db.get(Job, job_id):
                db.add(JobEvent(job_id=job_id, actor="System", kind="whatsapp",
                                detail=f"WhatsApp to {target} {status_value}. {sid}"))
                db.commit()
    return Response(status_code=204)
