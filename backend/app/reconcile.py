"""Keeping our payment records in step with PayPal, without trusting webhook delivery.

PayPal's webhook tells us about refunds and late completions instantly, but an event can be dropped
(a refund made through PayPal's API was seen to send none). So we also ask PayPal directly:

  - on view: opening a job (or a customer opening their tracking page) re-checks that job's payments
    in the background, if they weren't checked in the last CHECK_ON_VIEW_SECONDS;
  - on a schedule (the paypal-sync service, `python -m app.cli reconcile-payments --loop 60`):
    every minute for payments up to 7 days old, every 10 minutes up to 30 days, every 6 hours up to
    180 days (PayPal's refund window).

What a check can change:
  completed/pending -> refunded (job shows Refunded, tip taken back), partially_refunded (flagged),
  failed (declined), completed (a pending payment cleared);
  created (checkout started) -> completed, if the customer approved in PayPal but closed the page
  before our capture (we finish the capture they approved) or PayPal already captured it;
  created -> failed, if PayPal voided the checkout or has dropped it altogether (404: it expires
  the ones nobody approved). Either way it can never complete, so we stop asking about it. Any
  other answer from PayPal (5xx, a rate limit, no answer at all) is temporary and changes nothing.

Every change is logged on the job. No database transaction is held open while calling PayPal, and
a database lock keeps two checkers from working at the same time.
"""

import logging
import time
from datetime import timedelta

from sqlalchemy import or_, select, text

from . import billing, payments
from .db import SessionLocal
from .jobs import log
from .models import Job, Payment, Refund, utcnow

logger = logging.getLogger("reconcile")

SCHEDULE = [(7, 60), (30, 600), (180, 6 * 3600)]   # (payment age in days, seconds between checks)
CREATED_WINDOW = timedelta(days=3)                 # unfinished checkouts are worth finishing for 3 days
CHECK_ON_VIEW_SECONDS = 30
LOCK = 424248


def _interval(age: timedelta) -> int | None:
    for days, seconds in SCHEDULE:
        if age <= timedelta(days=days):
            return seconds
    return None                                     # too old to change


def due(db, now=None, limit: int = 200) -> list[int]:
    now = now or utcnow()
    rows = db.execute(select(Payment.id, Payment.status, Payment.created_at, Payment.completed_at, Payment.checked_at).where(
        or_(Payment.status.in_(("completed", "pending", "partially_refunded")),
            # refunded, but with no refund details yet (recorded before refunds were itemized) or one still pending
            (Payment.status == "refunded") & (~Payment.refunds.any(Refund.status == "COMPLETED") | Payment.refunds.any(Refund.status == "PENDING")),
            (Payment.status == "created") & (Payment.created_at > now - CREATED_WINDOW)))).all()
    out = []
    for pid, status, created, completed, checked in rows:
        if status == "created":
            wait = 60
        else:
            wait = _interval(now - (completed or created))
            if wait is None:
                continue
        if checked is None or (now - checked).total_seconds() >= wait:
            out.append((checked or created, pid))
    return [pid for _, pid in sorted(out)][:limit]  # least recently checked first


def check_payment(payment_id: int) -> str | None:
    """Ask PayPal about one payment and record any change. Returns a description of the change, or None."""
    with SessionLocal() as db:
        pay = db.get(Payment, payment_id)
        if not pay:
            return None
        status, capture_id, order_id, created = pay.status, pay.capture_id, pay.order_id, pay.created_at
        db.commit()                                 # nothing open while we talk to PayPal
    change = None
    try:
        if status in ("completed", "pending", "partially_refunded", "refunded") and capture_id:
            cap = payments.get_capture(capture_id)
            if cap:
                state = cap.get("status")
                refunds = None
                if state in ("REFUNDED", "PARTIALLY_REFUNDED"):
                    order, _ = payments.get_order(order_id)     # its details list every refund (id, amount)
                    refunds = billing.refunds_in_order(order) if order else None
                change = _apply_capture_status(payment_id, capture_id, state, refunds)
        elif status == "created" and order_id and utcnow() - created <= CREATED_WINDOW:
            order, http_status = payments.get_order(order_id)
            state = (order or {}).get("status")
            if state == "APPROVED" and _job_closed(payment_id):
                change = _set_status(payment_id, "failed",
                                     "A PayPal checkout wasn't completed: the job was closed after a full refund.")
            elif state == "APPROVED":                 # approved in PayPal, page closed before our capture
                result = payments.capture_order(order_id)
                change = _record(order_id, result)
            elif state == "COMPLETED":              # captured, but we never heard back
                change = _record(order_id, payments.parse_order(order))
            elif state == "VOIDED":
                change = _set_status(payment_id, "failed", "PayPal voided this checkout.")
            elif http_status == 404:                # PayPal expires checkouts nobody approved
                change = _set_status(payment_id, "failed",
                                     "This checkout expired in PayPal before the customer paid, so it can no "
                                     "longer be completed. The customer can start a new payment at any time.")
            # anything else (5xx, a rate limit, no answer) is temporary: leave it and try again later
    except Exception as exc:  # noqa: BLE001 - one payment must never stop the rest
        logger.warning("Checking payment %s with PayPal failed: %s", payment_id, exc)
    with SessionLocal() as db:
        pay = db.get(Payment, payment_id)
        if pay:
            pay.checked_at = utcnow()
            db.commit()
    return change


def _job_closed(payment_id: int) -> bool:
    with SessionLocal() as db:
        pay = db.get(Payment, payment_id)
        closed = bool(pay) and billing.closed_by_refund(db.get(Job, pay.job_id))
        db.commit()
        return closed


def _record(order_id: str, result: dict) -> str | None:
    with SessionLocal() as db:
        before = db.scalar(select(Payment.status).where(Payment.order_id == order_id))
        pay, problem = billing.apply_capture(db, order_id, result, actor="PayPal (check)")
        if pay and pay.status != before:
            return f"{order_id}: {before} -> {pay.status}" + (f" ({problem})" if problem else "")
    return None


def _set_status(payment_id: int, status: str, note: str) -> str | None:
    with SessionLocal() as db:
        pay = db.get(Payment, payment_id)
        if not pay or pay.status == status:
            return None
        before, pay.status = pay.status, status
        log(db.get(Job, pay.job_id), "PayPal (check)", "payment_problem", note)
        db.commit()
        return f"payment {payment_id}: {before} -> {status}"


def _apply_capture_status(payment_id: int, capture_id: str, state: str | None, refunds: list[dict] | None = None) -> str | None:
    with SessionLocal() as db:
        pay = db.get(Payment, payment_id)
        if not pay:
            return None
        job = db.get(Job, pay.job_id)
        money = payments.money(pay.amount_cents)
        if state in ("REFUNDED", "PARTIALLY_REFUNDED"):
            before = (pay.status, billing.refunded_cents(pay))
            if refunds:                                  # PayPal's list: each refund with its own id and amount
                billing.sync_refunds(db, pay, refunds, actor="PayPal (check)")
            elif state == "REFUNDED" and billing.net_cents(pay) > 0:
                # PayPal says fully refunded but gave no list (rare): record what's left as one refund.
                billing.record_refund(db, pay, f"{capture_id}-unlisted", billing.net_cents(pay), "COMPLETED", None, "PayPal (check)")
            elif state == "PARTIALLY_REFUNDED" and not pay.refunds and pay.status != "partially_refunded":
                pay.status = "partially_refunded"
                log(job, "PayPal (check)", "payment",
                    f"Part of the ${money} payment was refunded in PayPal (transaction {capture_id}), but PayPal didn't "
                    f"list the amount. Check it in PayPal before paying out the tip.")
            db.commit()
            after = (pay.status, billing.refunded_cents(pay))
            if after != before:
                return f"{capture_id}: {after[0].replace('_', ' ')}, ${payments.money(after[1])} refunded"
            return None
        if state == "COMPLETED" and pay.status == "pending":
            pay.status, pay.completed_at = "completed", utcnow()
            log(job, "PayPal (check)", "payment", f"The pending PayPal payment of ${money} has cleared (transaction {capture_id}).")
            db.commit()
            return f"{capture_id}: pending -> completed"
        if state in ("DECLINED", "FAILED") and pay.status != "failed":
            pay.status = "failed"
            log(job, "PayPal (check)", "payment_problem",
                f"PayPal now says the ${money} payment {state.lower()} (transaction {capture_id}). It no longer counts as paid.")
            db.commit()
            return f"{capture_id}: {state.lower()}"
    return None


def run_once(limit: int = 200) -> list[str]:
    """One pass over everything that's due. Skips if another checker holds the lock.

    The lock lives on its own connection for the whole pass. (A session's connection goes back to
    the pool on commit, so a lock taken through a session could be "released" on a different
    connection and stay held forever.) That connection runs in autocommit, so no transaction is
    left open while we talk to PayPal."""
    if not payments.enabled():
        return []
    from .db import engine
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as lock:
        if not lock.execute(text("SELECT pg_try_advisory_lock(:k)"), {"k": LOCK}).scalar():
            return []
        try:
            with SessionLocal() as db:
                ids = due(db, limit=limit)
                db.commit()
            return [c for c in (check_payment(pid) for pid in ids) if c]
        finally:
            lock.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": LOCK})


def check_job(job_id: int, force: bool = False) -> list[str]:
    """On view: re-check this job's live payments if they weren't checked very recently (or now, if forced)."""
    if not payments.enabled():
        return []
    now = utcnow() + (timedelta(days=1) if force else timedelta())
    with SessionLocal() as db:
        ids = [p.id for p in db.scalars(select(Payment).where(Payment.job_id == job_id))
               if p.status in ("completed", "pending", "partially_refunded", "created")
               and (p.checked_at is None or (now - p.checked_at).total_seconds() >= CHECK_ON_VIEW_SECONDS)]
        db.commit()
    return [c for c in (check_payment(pid) for pid in ids) if c]


def loop(every_seconds: int = 60) -> None:
    logger.info("PayPal reconciliation every %ss", every_seconds)
    while True:
        try:
            for change in run_once():
                logger.info("Reconciled: %s", change)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Reconciliation pass failed: %s", exc)
        time.sleep(every_seconds)
