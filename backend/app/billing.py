"""What a job costs, the tip, and what's been paid (the database side of payments).

A job can be paid in one PayPal payment (service + tip) or in two (the service, then the tip if the
customer chose one after paying). The tip is always 100% the technician's.
"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import payments
from .jobs import log
from .models import Job, Payment, utcnow

SERVICE_KINDS = ("service", "service_tip")
COUNTED = ("completed", "pending", "partially_refunded")


def amount_due(job: Job) -> int | None:
    """Cents for the service: the dispatcher's amount for this job if set, otherwise the fixed price."""
    if job.amount_cents is not None:
        return job.amount_cents
    return job.service.price_cents if job.service else None


def _service_payment(job: Job) -> Payment | None:
    return next((p for p in job.payments if p.kind in SERVICE_KINDS and p.status in COUNTED), None)


def tip_paid_cents(job: Job) -> int:
    return sum(p.tip_cents or 0 for p in job.payments if p.status in COUNTED)


def tip_due(job: Job) -> int:
    return max(0, (job.tip_cents or 0) - tip_paid_cents(job))


def next_charge(job: Job) -> dict | None:
    """What the customer's next PayPal payment is for, or None if nothing is owed."""
    tip = tip_due(job)
    if not _service_payment(job):
        service = amount_due(job)
        if not service:
            return None
        return {"kind": "service_tip" if tip else "service", "service": service, "tip": tip, "total": service + tip}
    if tip:
        return {"kind": "tip", "service": 0, "tip": tip, "total": tip}
    return None


def status(job: Job) -> str:
    """The service's payment status (a tip on its own doesn't make the job paid)."""
    states = {p.status for p in job.payments if p.kind in SERVICE_KINDS}
    if "completed" in states or "partially_refunded" in states:
        return "paid"
    if "pending" in states:
        return "pending"
    if "refunded" in states:
        return "refunded"
    return "unpaid" if amount_due(job) else "no_price"


def paid_payment(job: Job) -> Payment | None:
    return _service_payment(job)


def view(job: Job) -> dict:
    """For the customer's tracking page (and their receipt)."""
    paid = _service_payment(job)
    due = next_charge(job) if job.status == "done" else None
    paid_total = sum(p.amount_cents for p in job.payments if p.status in COUNTED)
    return {
        "amount_cents": (paid.amount_cents - (paid.tip_cents or 0)) if paid else amount_due(job),
        "currency": "USD",
        "status": status(job),
        "paid_at": paid.completed_at.isoformat() if paid and paid.completed_at else None,
        "tip_cents": job.tip_cents or 0,
        "tip_paid_cents": tip_paid_cents(job),
        "paid_total_cents": paid_total,
        "due": due,
        "can_pay": bool(due) and payments.enabled(),
    }


def staff_view(job: Job) -> dict:
    """For the dispatcher: the same, plus where the amount comes from and every PayPal attempt."""
    return {
        **view(job),
        "amount_source": "job" if job.amount_cents is not None else "service",
        "service_price_cents": job.service.price_cents if job.service else None,
        "attempts": [{
            "order_id": p.order_id, "capture_id": p.capture_id, "status": p.status, "mode": p.mode, "kind": p.kind,
            "amount_cents": p.amount_cents, "tip_cents": p.tip_cents or 0, "payer_email": p.payer_email,
            "created_at": p.created_at.isoformat() if p.created_at else None,
            "completed_at": p.completed_at.isoformat() if p.completed_at else None,
            "checked_at": p.checked_at.isoformat() if p.checked_at else None,
        } for p in job.payments],
    }


def _describe(pay: Payment, job: Job) -> str:
    first = (job.technician_name or "the technician").split(" ")[0]
    if pay.kind == "tip":
        return f"Tip of ${payments.money(pay.amount_cents)} for {first}"
    if pay.tip_cents:
        return (f"${payments.money(pay.amount_cents)} (service ${payments.money(pay.amount_cents - pay.tip_cents)}"
                f" + tip ${payments.money(pay.tip_cents)} for {first})")
    return f"${payments.money(pay.amount_cents)}"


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
    what = _describe(pay, job)
    if pay.status == "completed":
        log(job, actor, "payment", f"Paid {what} by PayPal (transaction {pay.capture_id}).")
    else:
        log(job, actor, "payment", f"PayPal payment of {what} is pending (transaction {pay.capture_id}).")
    db.commit()
    return pay, None


def apply_refund(db: Session, capture_id: str, actor: str = "PayPal") -> Payment | None:
    pay = db.scalar(select(Payment).where(Payment.capture_id == capture_id))
    if not pay or pay.status == "refunded":
        return pay
    pay.status = "refunded"
    pay.refunded_at = utcnow()
    job = db.get(Job, pay.job_id)
    log(job, actor, "payment", f"Refunded {_describe(pay, job)} in PayPal (transaction {capture_id}).")
    db.commit()
    return pay


# ---------- Tips per technician (earned, paid out, owed) ----------

def tips_for(db: Session, tech_id: int, with_payouts: bool = False) -> dict:
    from sqlalchemy import func
    from .models import TipPayout
    rows = db.execute(
        select(Job.code, Payment.tip_cents, Payment.completed_at)
        .join(Payment, Payment.job_id == Job.id)
        .where(Job.technician_id == tech_id, Payment.status == "completed", Payment.tip_cents > 0)
        .order_by(Payment.completed_at.desc())).all()
    earned = sum(r.tip_cents for r in rows)
    paid_out = db.scalar(select(func.coalesce(func.sum(TipPayout.amount_cents), 0)).where(TipPayout.technician_id == tech_id)) or 0
    out = {"earned_cents": earned, "paid_out_cents": paid_out, "owed_cents": max(0, earned - paid_out),
           "jobs": [{"code": r.code, "tip_cents": r.tip_cents, "paid_at": r.completed_at.isoformat() if r.completed_at else None}
                    for r in rows]}
    if with_payouts:
        out["payouts"] = [{"amount_cents": p.amount_cents, "note": p.note, "paid_at": p.paid_at.isoformat(), "recorded_by": p.recorded_by}
                          for p in db.scalars(select(TipPayout).where(TipPayout.technician_id == tech_id).order_by(TipPayout.paid_at.desc()))]
    return out
