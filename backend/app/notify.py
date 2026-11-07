"""WhatsApp messages.

manual mode (default, no API keys): the dispatch board gets pre-filled wa.me links and the
dispatcher taps "Send via WhatsApp". twilio mode: messages go out automatically, and Twilio
reports back whether each one was actually delivered (see routers/twilio.py).

The Twilio calls never run inside a database transaction. The API's connections are cut after
30 idle seconds in a transaction (app/db.py), and a slow Twilio response must not cost us the
delivery record.
"""

import json
import logging
from urllib.parse import quote, urlencode

import httpx

from .config import settings
from .db import SessionLocal
from .models import Job, JobEvent, utcnow
from .trades import trade_label
from .utils import first_name

log = logging.getLogger("notify")


def tracking_url(job: Job) -> str:
    return f"{settings.public_base_url.rstrip('/')}/track/{job.tracking_token}"


def tech_url(token: str) -> str:
    return f"{settings.staff_base_url.rstrip('/')}/t/{token}"


def customer_variables(job: Job) -> dict[str, str]:
    lang = job.language if job.language in ("en", "es") else "en"
    tech = job.technician
    return {
        "1": first_name(job.customer_name),
        "2": first_name(tech.name) if tech else "",  # first name only, like the tracking page
        "3": trade_label(job.trade, lang),
        "4": job.code or "",
        "5": tracking_url(job),
    }


def customer_message(job: Job) -> str:
    v = customer_variables(job)
    if job.language == "es":
        return (
            f"{settings.company_name}: Hola {v['1']}, {v['2']} ({v['3']}) fue asignado a su "
            f"solicitud {v['4']}. Vea el estado aquí: {v['5']} Gracias por confiar en nosotros."
        )
    return (
        f"{settings.company_name}: Hi {v['1']}, {v['2']} ({v['3']}) has been assigned to your "
        f"request {v['4']}. Follow the status here: {v['5']} Thank you for choosing us."
    )


def tech_variables(job: Job) -> dict[str, str]:
    return {
        "1": job.code or "",
        "2": job.service.name_en if job.service else trade_label(job.trade),
        "3": job.address,
        "4": tech_url(job.technician.access_token) if job.technician else "",
    }


def tech_message(job: Job) -> str:
    v = tech_variables(job)
    return f"New job {v['1']}: {v['2']} at {v['3']}. Open your jobs: {v['4']} Drive safe."


def wa_link(phone: str, text: str) -> str:
    digits = "".join(ch for ch in phone if ch.isdigit())
    return f"https://wa.me/{digits}?text={quote(text)}"


def manual_links(job: Job) -> list[dict]:
    """Pre-filled WhatsApp links for the dispatcher (used in manual mode, and as a backup)."""
    if not job.technician:
        return []
    customer_text = customer_message(job)
    tech_text = tech_message(job)
    return [
        {
            "target": "customer",
            "label": "Send tracking link to customer",
            "to": job.customer_phone,
            "text": customer_text,
            "link": wa_link(job.customer_phone, customer_text),
        },
        {
            "target": "technician",
            "label": f"Send job to {job.technician.name}",
            "to": job.technician.phone,
            "text": tech_text,
            "link": wa_link(job.technician.phone, tech_text),
        },
    ]


def status_callback_url(job_id: int, target: str) -> str:
    """Where Twilio reports delivery. Must be the public address Twilio can reach."""
    return f"{settings.staff_base_url.rstrip('/')}/api/twilio/status?{urlencode({'job': job_id, 'target': target})}"


def twilio_ready() -> list[str]:
    """Names of missing Twilio settings (empty list = ready)."""
    needed = {
        "TWILIO_ACCOUNT_SID": settings.twilio_account_sid,
        "TWILIO_AUTH_TOKEN": settings.twilio_auth_token,
        "TWILIO_WHATSAPP_FROM": settings.twilio_whatsapp_from,
        "TWILIO_TEMPLATE_CUSTOMER_EN": settings.twilio_template_customer_en,
        "TWILIO_TEMPLATE_CUSTOMER_ES": settings.twilio_template_customer_es,
        "TWILIO_TEMPLATE_TECH": settings.twilio_template_tech,
    }
    return [name for name, value in needed.items() if not value]


def twilio_send(to: str, body: str, template_sid: str, variables: dict, callback: str | None = None) -> str:
    data = {"From": f"whatsapp:{settings.twilio_whatsapp_from}", "To": f"whatsapp:{to}"}
    if template_sid:
        data["ContentSid"] = template_sid
        data["ContentVariables"] = json.dumps(variables)
    else:
        data["Body"] = body
    if callback:
        data["StatusCallback"] = callback
    url = f"https://api.twilio.com/2010-04-01/Accounts/{settings.twilio_account_sid}/Messages.json"
    resp = httpx.post(url, data=data, auth=(settings.twilio_account_sid, settings.twilio_auth_token), timeout=15)
    if resp.status_code >= 400:
        try:
            info = resp.json()
            raise RuntimeError(f"Twilio error {info.get('code')}: {info.get('message')}")
        except ValueError:
            resp.raise_for_status()
    return resp.json().get("sid", "")


def send_assignment_messages(job_id: int) -> None:
    """Background task (twilio mode): message the customer and the technician."""
    # 1) Read everything we need, then end the transaction before talking to Twilio.
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if not job or not job.technician:
            return
        template = (
            settings.twilio_template_customer_es if job.language == "es" else settings.twilio_template_customer_en
        )
        sends = [
            ("customer", job.customer_phone, customer_message(job), template, customer_variables(job)),
            ("technician", job.technician.phone, tech_message(job), settings.twilio_template_tech, tech_variables(job)),
        ]
        db.rollback()  # read-only so far: release the connection's transaction

    # 2) Call Twilio with no transaction open, then record each result in its own short one.
    for target, to, body, sid, variables in sends:
        try:
            msg_sid = twilio_send(to, body, sid, variables, status_callback_url(job_id, target))
            event = JobEvent(job_id=job_id, actor="System", kind="whatsapp",
                             detail=f"WhatsApp to {target} ({to}) accepted by Twilio. {msg_sid}")
            problem = None
        except Exception as exc:  # noqa: BLE001 - every failure is recorded on the job
            log.exception("WhatsApp send failed")
            event = JobEvent(job_id=job_id, actor="System", kind="whatsapp_failed",
                             detail=f"WhatsApp to {target} ({to}) failed: {exc}. Use the manual Send via WhatsApp button.")
            problem = f"WhatsApp to the {target} failed"
        with SessionLocal() as db:
            db.add(event)
            if problem:
                job = db.get(Job, job_id)
                if job:
                    job.notify_problem = problem
                    job.updated_at = utcnow()
            db.commit()
