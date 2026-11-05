"""What a job costs and whether it's paid (the database side of payments)."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import payments
from .jobs import log
from .models import Job, Payment, utcnow


def amount_due(job: Job) -> int | None:
    """Cents: the dispatcher's amount for this job if set, otherwise the service's fixed price."""
    if job.amount_cents is not None:
        return job.amount_cents
    return job.service.price_cents if job.service else None


def status(job: Job) -> str:
    states = {p.status for p in job.payments}
    if "completed" in states:
        return "paid"
    if "pending" in states:
        return "pending"
    if "refunded" in states:
        return "refunded"
    return "unpaid" if amount_due(job) else "no_price"


def paid_payment(job: Job) -> Payment | None:
    return next((p for p in job.payments if p.status in ("completed", "pending")), None)


def view(job: Job) -> dict:
    """For the customer's tracking page."""
    st = status(job)
    paid = paid_payment(job)
    return {
        "amount_cents": paid.amount_cents if paid else amount_due(job),
        "currency": "USD",
        "status": st,
        "paid_at": paid.completed_at.isoformat() if paid and paid.completed_at else None,
        "can_pay": job.status == "done" and st in ("unpaid", "refunded") and payments.enabled() and bool(amount_due(job)),
    }


def staff_view(job: Job) -> dict:
    """For the dispatcher: the same, plus where the amount comes from and every PayPal attempt."""
    return {
        **view(job),
        "amount_source": "job" if job.amount_cents is not None else "service",
        "service_price_cents": job.service.price_cents if job.service else None,
        "attempts": [{
            "order_id": p.order_id, "capture_id": p.capture_id, "status": p.status, "mode": p.mode,
            "amount_cents": p.amount_cents, "payer_email": p.payer_email,
            "created_at": p.created_at.isoformat() if p.created_at else None,
            "completed_at": p.completed_at.isoformat() if p.completed_at else None,
        } for p in job.payments],
    }


def apply_capture(db: Session, order_id: str, result: dict, actor: str) -> tuple[Payment | None, str | None]:
    """Record what PayPal said about a capture. Returns (payment, problem). Safe to call twice."""
    pay = db.scalar(select(Payment).where(Payment.order_id == order_id))
    if not pay:
        return None, "unknown order"
    if pay.status == "completed":
        return pay, None
    job = db.get(Job, pay.job_id)
    problem = payments.problem_with(result, pay.job_id, pay.amount_cents)
    if problem:
        pay.status = "failed"
        log(job, "PayPal", "payment_problem",
            f"Payment problem on PayPal order {order_id}: {problem} Check PayPal before charging or refunding.")
        db.commit()
        return pay, problem
    pay.capture_id = result.get("capture_id")
    pay.payer_email = result.get("payer_email") or pay.payer_email
    pay.status = "completed" if result["capture_status"] == "COMPLETED" else "pending"
    pay.completed_at = utcnow()
    amount = payments.money(pay.amount_cents)
    if pay.status == "completed":
        log(job, actor, "payment", f"Paid ${amount} by PayPal (transaction {pay.capture_id}).")
    else:
        log(job, actor, "payment", f"PayPal payment of ${amount} is pending (transaction {pay.capture_id}).")
    db.commit()
    return pay, None


def apply_refund(db: Session, capture_id: str, actor: str = "PayPal") -> Payment | None:
    pay = db.scalar(select(Payment).where(Payment.capture_id == capture_id))
    if not pay or pay.status == "refunded":
        return pay
    pay.status = "refunded"
    pay.refunded_at = utcnow()
    log(db.get(Job, pay.job_id), actor, "payment", f"Refunded ${payments.money(pay.amount_cents)} in PayPal (transaction {capture_id}).")
    db.commit()
    return pay
