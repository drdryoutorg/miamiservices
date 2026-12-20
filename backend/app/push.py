"""Web Push: notifications on technicians' and dispatchers' phones, even with the page closed.

Free and independent of Twilio. Each phone that taps "Turn on notifications" stores a
subscription; we send to it when something happens:
  - a job is assigned to a technician -> that technician's phones
  - a new request arrives            -> every dispatcher's phones

Sending happens after the response (FastAPI background task) and never inside a database
transaction (the API's connections are cut after 30 idle seconds in one).
Subscriptions the push service reports as gone (404/410) are deleted.
"""

import json
import logging

from pywebpush import WebPushException, webpush
from sqlalchemy import select

from . import apns
from .config import settings
from .db import SessionLocal
from .models import ApnsDevice, Job, PushSubscription, User, utcnow
from .notify import tech_url

log = logging.getLogger("push")


def enabled() -> bool:
    return bool(settings.vapid_public_key and settings.vapid_private_key)


def save_subscription(db, sub: dict, *, technician_id: int | None = None, user_id: int | None = None,
                      user_agent: str = "") -> PushSubscription:
    row = db.scalar(select(PushSubscription).where(PushSubscription.endpoint == sub["endpoint"]))
    if not row:
        row = PushSubscription(endpoint=sub["endpoint"])
        db.add(row)
    row.p256dh, row.auth = sub["keys"]["p256dh"], sub["keys"]["auth"]
    row.technician_id, row.user_id = technician_id, user_id
    row.user_agent = (user_agent or "")[:300]
    return row


def _send(rows: list[tuple[int, str, str, str]], payload: dict) -> None:
    """rows: (id, endpoint, p256dh, auth). No database transaction is open while sending."""
    body = json.dumps(payload)
    sent, gone = [], []
    for sub_id, endpoint, p256dh, auth in rows:
        try:
            webpush(
                subscription_info={"endpoint": endpoint, "keys": {"p256dh": p256dh, "auth": auth}},
                data=body,
                vapid_private_key=settings.vapid_private_key,
                vapid_claims={"sub": settings.vapid_subject},
                ttl=3600,
                headers={"Urgency": "high"},
                timeout=10,
            )
            sent.append(sub_id)
        except WebPushException as exc:
            status = getattr(exc.response, "status_code", None)
            if status in (404, 410):
                gone.append(sub_id)  # the phone unsubscribed or the app was removed
            else:
                log.warning("Push to subscription %s failed: %s", sub_id, exc)
        except Exception as exc:  # noqa: BLE001 - one bad phone must not stop the others
            log.warning("Push to subscription %s failed: %s", sub_id, exc)
    if sent or gone:
        with SessionLocal() as db:
            for row in db.scalars(select(PushSubscription).where(PushSubscription.id.in_(sent + gone))):
                if row.id in gone:
                    db.delete(row)
                else:
                    row.last_sent_at = utcnow()
            db.commit()


def _rows(stmt) -> list[tuple[int, str, str, str]]:
    with SessionLocal() as db:
        return [(r.id, r.endpoint, r.p256dh, r.auth) for r in db.scalars(stmt)]


def notify_assignment(job_id: int) -> None:
    """Background task: tell the assigned technician's phones about their new job."""
    # Either transport is reason enough to do the work. `enabled()` is Web Push only, and
    # gating on it alone meant clearing the VAPID keys would silently take the iPhone app's
    # alerts with it -- two unrelated settings, one of them switching off the other, with
    # nothing logged and nothing to see but technicians not being told about jobs.
    if not enabled() and not apns.enabled():
        return
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if not job or not job.technician:
            return
        service = job.service.name_en if job.service else job.trade
        payload = {
            "title": f"New job {job.code}",
            "body": f"{service}: {job.address}",
            "url": tech_url(job.technician.access_token),
            "tag": f"job-{job.id}",
        }
        tech_id = job.technician_id
    # Each transport guards itself from here, so one being switched off or misconfigured cannot
    # take the other down with it. `_send_apns` makes the same check for its own key.
    if enabled():
        _send(_rows(select(PushSubscription).where(PushSubscription.technician_id == tech_id)), payload)
    _send_apns(tech_id, payload)


def notify_new_request(job_id: int) -> None:
    """Background task: tell every dispatcher's phones that a request is waiting."""
    if not enabled():
        return
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if not job:
            return
        service = job.service.name_en if job.service else job.trade
        payload = {
            "title": f"New request {job.code}",
            "body": f"{service}: {job.customer_name}, {job.address}",
            "url": f"{settings.staff_base_url.rstrip('/')}/dispatch",
            "tag": f"request-{job.id}",
        }
    stmt = (select(PushSubscription).join(User, PushSubscription.user_id == User.id)
            .where(User.is_active))
    _send(_rows(stmt), payload)


def send_test(*, technician_id: int | None = None, user_id: int | None = None) -> int:
    """Send a test notification to one person's phones. Returns how many phones it went to."""
    if not enabled():
        return 0
    stmt = select(PushSubscription).where(
        PushSubscription.technician_id == technician_id if technician_id else PushSubscription.user_id == user_id)
    rows = _rows(stmt)
    _send(rows, {"title": "Miami Rescue 24/7", "body": "Notifications are working on this phone.",
                 "url": "", "tag": "test"})
    return len(rows)


def notify_low_rating(review_id: int) -> None:
    """Background task: a 1-2 star rating goes to every dispatcher's phone right away."""
    if not enabled():
        return
    from .models import Review
    from .reviews import label_tags
    with SessionLocal() as db:
        r = db.get(Review, review_id)
        if not r:
            return
        job = db.get(Job, r.job_id)
        details = ", ".join(x for x in (label_tags(r.tags), (r.comment or "")[:80]) if x)
        payload = {
            "title": f"Low rating: {r.stars} star{'s' if r.stars > 1 else ''} on {job.code}",
            "body": f"{r.technician_name}. {details}".strip(". ") + ". Call the customer today.",
            "url": f"{settings.staff_base_url.rstrip('/')}/dispatch",
            "tag": f"review-{r.id}",
        }
    stmt = (select(PushSubscription).join(User, PushSubscription.user_id == User.id).where(User.is_active))
    _send(_rows(stmt), payload)


def _send_apns(technician_id: int, payload: dict) -> None:
    """The same alert again, to any iPhone of theirs running the technician app.

    Both transports, not one or the other: Apple refuses Web Push inside the app's web view, so
    a technician with the iPhone app is reachable only here -- while the same technician's
    Android phone is reachable only through Web Push. Sending to both is what makes "a
    technician has phones" true rather than "a technician has one kind of phone".

    An iPhone that has the app *and* added the page to its Home Screen would get the alert
    twice. That is the rarer wrong answer than a technician silently missing a job.
    """
    if not apns.enabled():
        return
    with SessionLocal() as db:
        rows = list(db.scalars(select(ApnsDevice).where(ApnsDevice.technician_id == technician_id)))
        tokens = [r.device_token for r in rows]
    if not tokens:
        return

    # The path, not the whole URL: the app already knows which site it is, and a token is not
    # something to put in a notification payload that sits in the system's store.
    url = payload.get("url", "")
    path = url.split("/", 3)[-1] if "://" in url else url
    delivered, gone = apns.send(
        tokens,
        title=payload.get("title", ""),
        body=payload.get("body", ""),
        path=("/" + path) if path and not path.startswith("/") else path,
        collapse=payload.get("tag", ""),
    )
    if not (delivered or gone):
        return
    with SessionLocal() as db:
        for row in db.scalars(select(ApnsDevice).where(ApnsDevice.device_token.in_(delivered + gone))):
            if row.device_token in gone:
                db.delete(row)
            else:
                row.last_sent_at = utcnow()
        db.commit()
