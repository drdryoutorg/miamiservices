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


# ---------- Refunds: amounts are calculated from PayPal's refunds, one row each ----------

def refunded_cents(p: Payment) -> int:
    """How much of this payment PayPal has refunded (completed refunds only)."""
    done = [r.amount_cents for r in p.refunds if r.status == "COMPLETED"]
    if done:
        return min(p.amount_cents, sum(done))
    return p.amount_cents if p.status == "refunded" else 0   # older records: refunded before refunds were itemized


def net_cents(p: Payment) -> int:
    return p.amount_cents - refunded_cents(p)


def tip_refunded_cents(p: Payment) -> int:
    """Refunds come out of the service first and the tip last, so the tip stays the technician's
    unless more than the service amount is refunded."""
    return max(0, refunded_cents(p) - (p.amount_cents - (p.tip_cents or 0)))


def tip_kept_cents(p: Payment) -> int:
    return (p.tip_cents or 0) - tip_refunded_cents(p)


def _service_payment(job: Job) -> Payment | None:
    return next((p for p in job.payments if p.kind in SERVICE_KINDS and p.status in COUNTED), None)


def tip_paid_cents(job: Job) -> int:
    return sum(tip_kept_cents(p) for p in job.payments if p.status in COUNTED)


def tip_charged_cents(job: Job) -> int:
    """Tip already charged, whether the technician kept it or it was later refunded. A refunded tip is
    settled, never asked for again."""
    return sum(p.tip_cents or 0 for p in job.payments if p.status in COUNTED + ("refunded",))


def tip_due(job: Job) -> int:
    return max(0, (job.tip_cents or 0) - tip_charged_cents(job))


def closed_by_refund(job: Job) -> bool:
    """Ernesto's rule: once the service payment is fully refunded, the job is closed. No new payment on
    it; if the customer wants the service again, a new job is opened."""
    return any(p.kind in SERVICE_KINDS and p.status == "refunded" for p in job.payments)


def next_charge(job: Job) -> dict | None:
    """What the customer's next PayPal payment is for, or None if nothing is owed (or the job is closed)."""
    if closed_by_refund(job):
        return None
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
    paid_total = sum(net_cents(p) for p in job.payments if p.status in COUNTED)
    refunded_total = sum(refunded_cents(p) for p in job.payments if p.status in COUNTED + ("refunded",))
    return {
        "amount_cents": (paid.amount_cents - (paid.tip_cents or 0)) if paid else amount_due(job),
        "currency": "USD",
        "status": status(job),
        "paid_at": paid.completed_at.isoformat() if paid and paid.completed_at else None,
        "tip_cents": job.tip_cents or 0,
        "tip_paid_cents": tip_paid_cents(job),
        "paid_total_cents": paid_total,
        "refunded_cents": refunded_total,
        "closed": closed_by_refund(job),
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
            "refunded_cents": refunded_cents(p), "net_cents": net_cents(p), "tip_refunded_cents": tip_refunded_cents(p),
            "refunds": [{"refund_id": r.refund_id, "amount_cents": r.amount_cents, "status": r.status,
                         "refunded_at": (r.refunded_at or r.recorded_at).isoformat()} for r in p.refunds],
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


def _settle(pay: Payment) -> None:
    """Set the payment's state from its completed refunds."""
    refunded = refunded_cents(pay)
    if refunded >= pay.amount_cents:
        pay.status = "refunded"
        pay.refunded_at = pay.refunded_at or utcnow()
    elif refunded > 0:
        pay.status = "partially_refunded"


def record_refund(db: Session, pay: Payment, refund_id: str, amount_cents: int, status: str = "COMPLETED",
                  refunded_at=None, actor: str = "PayPal") -> bool:
    """Record one PayPal refund (by PayPal's refund id) and log it on the job. Safe to call again with the
    same refund: it's counted once; a pending refund that completes later is updated. Returns True if
    anything changed. The caller commits."""
    from .models import Refund
    status = (status or "COMPLETED").upper()
    job = db.get(Job, pay.job_id)
    existing = next((r for r in pay.refunds if r.refund_id == refund_id), None)
    if existing:
        if existing.status == status:
            return False
        existing.status = status
        if status != "COMPLETED":
            return True
    else:
        pay.refunds.append(Refund(refund_id=refund_id, amount_cents=amount_cents, status=status, refunded_at=refunded_at))
        db.flush()
        if status == "PENDING":
            log(job, actor, "payment", f"PayPal refund of ${payments.money(amount_cents)} is pending (refund {refund_id}).")
            return True
        if status != "COMPLETED":
            log(job, actor, "payment", f"PayPal refund of ${payments.money(amount_cents)} {status.lower()} (refund {refund_id}).")
            return True
    amount = existing.amount_cents if existing else amount_cents
    _settle(pay)
    tip_note = f" (${payments.money(tip_refunded_cents(pay))} of it from the tip)" if tip_refunded_cents(pay) else ""
    if pay.status == "refunded":
        log(job, actor, "payment", f"Refunded ${payments.money(amount)} in PayPal (refund {refund_id}). "
                                   f"The ${payments.money(pay.amount_cents)} payment is now fully refunded{tip_note}.")
    else:
        log(job, actor, "payment", f"Refunded ${payments.money(amount)} in PayPal (refund {refund_id}). "
                                   f"${payments.money(net_cents(pay))} of ${payments.money(pay.amount_cents)} still paid{tip_note}.")
    return True


def refunds_in_order(order: dict) -> list[dict]:
    """PayPal lists every refund in the order's details (id, amount, status, time)."""
    out = []
    for unit in order.get("purchase_units") or []:
        for r in (unit.get("payments") or {}).get("refunds") or []:
            amount = (r.get("amount") or {}).get("value")
            if r.get("id") and amount:
                out.append({"id": r["id"], "cents": payments.cents(amount), "status": r.get("status", "COMPLETED"),
                            "at": r.get("create_time")})
    return out


def sync_refunds(db: Session, pay: Payment, refunds: list[dict], actor: str) -> int:
    """Bring this payment's refunds in line with PayPal's list. Returns how many changed. The caller commits."""
    from datetime import datetime
    legacy = pay.status == "refunded" and not pay.refunds
    if legacy and refunds:
        log(db.get(Job, pay.job_id), actor, "note",
            "Refund details re-read from PayPal: the entries below are each refund with its own amount and refund ID.")
        pay.status = "completed"                       # recalculated from the real refunds below
    changed = 0
    for r in refunds:
        at = None
        if r.get("at"):
            try:
                at = datetime.fromisoformat(r["at"].replace("Z", "+00:00"))
            except ValueError:
                at = None
        changed += record_refund(db, pay, r["id"], r["cents"], r["status"], at, actor)
    return changed


# ---------- Tips per technician (earned, paid out, owed) ----------

def tips_for(db: Session, tech_id: int, with_payouts: bool = False) -> dict:
    from sqlalchemy import func
    from .models import TipPayout
    pays = db.scalars(select(Payment).join(Job, Payment.job_id == Job.id)
                      .where(Job.technician_id == tech_id, Payment.status.in_(("completed", "partially_refunded")), Payment.tip_cents > 0)
                      .order_by(Payment.completed_at.desc())).all()
    jobs = {j.id: j.code for j in db.scalars(select(Job).where(Job.id.in_([p.job_id for p in pays])))} if pays else {}
    rows = [(jobs.get(p.job_id), tip_kept_cents(p), p.completed_at) for p in pays if tip_kept_cents(p) > 0]
    earned = sum(r[1] for r in rows)
    paid_out = db.scalar(select(func.coalesce(func.sum(TipPayout.amount_cents), 0)).where(TipPayout.technician_id == tech_id)) or 0
    out = {"earned_cents": earned, "paid_out_cents": paid_out, "owed_cents": max(0, earned - paid_out),
           "jobs": [{"code": code, "tip_cents": cents, "paid_at": at.isoformat() if at else None} for code, cents, at in rows]}
    if with_payouts:
        out["payouts"] = [{"amount_cents": p.amount_cents, "note": p.note, "paid_at": p.paid_at.isoformat(), "recorded_by": p.recorded_by}
                          for p in db.scalars(select(TipPayout).where(TipPayout.technician_id == tech_id).order_by(TipPayout.paid_at.desc()))]
    return out
