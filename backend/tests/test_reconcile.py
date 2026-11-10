"""Payments stay in step with PayPal even when webhooks never arrive (a refund made through
PayPal's API was seen to send no event)."""
from datetime import timedelta

import httpx
import pytest

from app import payments, reconcile
from app.config import settings
from tests.test_payments import FakePayPal
from tests.test_pilot import job_id_by_code, make_request, make_tech


class SilentPayPal(FakePayPal):
    """Like PayPal: things change on PayPal's side (refunds, approvals) without telling us."""

    def __init__(self):
        super().__init__()
        self.capture_state = {}
        self.dropped = set()       # orders PayPal has expired: gone for good (404)
        self.failing = set()       # orders PayPal can't answer about right now (500): temporary

    def __call__(self, method, url, **kw):
        path = url.split("paypal.com", 1)[1]
        req = httpx.Request(method, url)
        if path.startswith("/v2/payments/captures/") and method == "GET":
            cid = path.rsplit("/", 1)[1]
            return httpx.Response(200, json={"id": cid, "status": self.capture_state.get(cid, "COMPLETED")}, request=req)
        if path.startswith("/v2/checkout/orders/") and method == "GET":
            oid = path.split("/")[4]
            if oid in self.dropped:
                self.calls.append((method, path, None))
                return httpx.Response(404, json={"name": "RESOURCE_NOT_FOUND"}, request=req)
            if oid in self.failing:
                self.calls.append((method, path, None))
                return httpx.Response(500, json={"name": "INTERNAL_SERVER_ERROR"}, request=req)
            o = self.orders[oid]
            if o["status"] in ("CREATED", "APPROVED", "VOIDED"):
                self.calls.append((method, path, None))
                return httpx.Response(200, json={"id": oid, "status": o["status"]}, request=req)
        return super().__call__(method, url, **kw)


@pytest.fixture()
def paypal(monkeypatch):
    fake = SilentPayPal()
    monkeypatch.setattr(settings, "paypal_mode", "sandbox")
    monkeypatch.setattr(settings, "paypal_test_client_id", "test-client")
    monkeypatch.setattr(settings, "paypal_test_secret", "test-secret")
    monkeypatch.setattr(payments.httpx, "request", fake)
    payments._token.update(value=None, expires=0, mode=None)
    return fake


def done_job(staff, client):
    tech = make_tech(staff, "Jose Perez", trades=("water",), phone="305 234 5671")
    job = make_request(client, service="water-damage")
    jid = job_id_by_code(staff, job["code"])
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    token = tech["link"].rsplit("/", 1)[1]
    for st in ("en_route", "arrived", "done"):
        client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": st})
    return jid, job["tracking_token"], tech


def paid(client, tracking, tip=0):
    if tip:
        client.post(f"/api/track/{tracking}/review", json={"stars": 5, "tags": [], "comment": "", "tip_cents": tip})
    order = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": order})
    return order, f"CAP-{order}"


def forget_checks():
    """Pretend the last check was long ago, so everything is due again."""
    from app.db import SessionLocal
    from app.models import Payment
    with SessionLocal() as db:
        for p in db.query(Payment).all():
            p.checked_at = None
        db.commit()


def payment_ids():
    from app.db import SessionLocal
    from app.models import Payment
    with SessionLocal() as db:
        return [p.id for p in db.query(Payment).order_by(Payment.id).all()]


def payment_status(pid):
    from app.db import SessionLocal
    from app.models import Payment
    with SessionLocal() as db:
        return db.get(Payment, pid).status


def test_refund_without_any_webhook_is_caught(staff, client, paypal):
    jid, tracking, tech = done_job(staff, client)
    order, cap = paid(client, tracking, tip=2000)
    assert client.get(f"/api/tech/{tech['link'].rsplit('/', 1)[1]}").json()["tips"]["earned_cents"] == 2000
    paypal.capture_state[cap] = "REFUNDED"                       # refunded through PayPal's API: no event sent
    forget_checks()
    assert reconcile.run_once() == [f"{cap}: refunded, $2520.00 refunded"]
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["payment"]["status"] == "refunded"
    assert any(e["actor"] == "PayPal (check)" and "Refunded" in e["detail"] for e in d["events"])
    assert client.get(f"/api/tech/{tech['link'].rsplit('/', 1)[1]}").json()["tips"]["earned_cents"] == 0
    forget_checks()
    assert reconcile.run_once() == []                            # nothing new the second time


def test_opening_the_job_checks_right_away(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    _, cap = paid(client, tracking)
    paypal.capture_state[cap] = "REFUNDED"
    forget_checks()
    staff.get(f"/api/jobs/{jid}")                                # triggers the background check
    assert staff.get(f"/api/jobs/{jid}").json()["payment"]["status"] == "refunded"


def test_the_customers_page_checks_too(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    _, cap = paid(client, tracking)
    paypal.capture_state[cap] = "REFUNDED"
    forget_checks()
    client.get(f"/api/track/{tracking}")
    assert client.get(f"/api/track/{tracking}").json()["payment"]["status"] == "refunded"


def test_check_with_paypal_now(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    _, cap = paid(client, tracking)
    paypal.capture_state[cap] = "REFUNDED"                       # even if it was checked a second ago
    d = staff.post(f"/api/jobs/{jid}/payments/check").json()
    assert d["payment"]["status"] == "refunded" and d["payment"]["attempts"][0]["checked_at"]


def test_partial_refund_is_flagged_but_still_paid(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    _, cap = paid(client, tracking)
    paypal.capture_state[cap] = "PARTIALLY_REFUNDED"
    forget_checks()
    reconcile.run_once()
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["payment"]["status"] == "paid" and d["payment"]["attempts"][0]["status"] == "partially_refunded"
    assert "Part of the $2500.00 payment was refunded in PayPal" in d["events"][-1]["detail"]


def test_pending_payment_that_clears(staff, client, paypal):
    from app.db import SessionLocal
    from app.models import Payment
    jid, tracking, _ = done_job(staff, client)
    _, cap = paid(client, tracking)
    with SessionLocal() as db:
        db.query(Payment).one().status = "pending"
        db.commit()
    forget_checks()
    assert reconcile.run_once() == [f"{cap}: pending -> completed"]
    assert "has cleared" in staff.get(f"/api/jobs/{jid}").json()["events"][-1]["detail"]


def test_declined_payment_stops_counting(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    _, cap = paid(client, tracking)
    paypal.capture_state[cap] = "DECLINED"
    forget_checks()
    reconcile.run_once()
    assert staff.get(f"/api/jobs/{jid}").json()["payment"]["status"] != "paid"


def test_customer_approved_but_closed_the_page(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    order = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    paypal.orders[order]["status"] = "APPROVED"                  # approved in PayPal; our capture never ran
    forget_checks()
    changes = reconcile.run_once()
    assert changes == [f"{order}: created -> completed"]
    assert client.get(f"/api/track/{tracking}").json()["payment"]["status"] == "paid"
    assert any(c[1] == f"/v2/checkout/orders/{order}/capture" for c in paypal.calls)


def test_checkout_never_approved_stays_open(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    client.post(f"/api/track/{tracking}/pay/order")
    forget_checks()
    assert reconcile.run_once() == []
    assert client.get(f"/api/track/{tracking}").json()["payment"]["status"] == "unpaid"


def test_a_checkout_paypal_has_dropped_is_closed_and_left_alone(staff, client, paypal):
    """PayPal expires checkouts nobody approved (404). They can never complete, so stop asking."""
    jid, tracking, _ = done_job(staff, client)
    order = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    pid = payment_ids()[0]
    paypal.dropped.add(order)
    forget_checks()
    assert reconcile.run_once() == [f"payment {pid}: created -> failed"]
    d = staff.get(f"/api/jobs/{jid}").json()
    assert "expired in PayPal" in d["events"][-1]["detail"]
    assert d["payment"]["status"] == "unpaid"                    # still owed: the customer can pay again
    assert client.post(f"/api/track/{tracking}/pay/order").status_code == 200

    asked = len([c for c in paypal.calls if c[1] == f"/v2/checkout/orders/{order}"])
    forget_checks()
    assert reconcile.run_once() == []                            # nothing to say the second time
    assert len([c for c in paypal.calls if c[1] == f"/v2/checkout/orders/{order}"]) == asked  # and nothing asked


def test_paypal_being_down_never_closes_a_live_checkout(staff, client, paypal):
    """A 5xx is temporary. Only a 404 means the checkout is gone, so this one must survive."""
    jid, tracking, _ = done_job(staff, client)
    order = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    paypal.failing.add(order)
    forget_checks()
    assert reconcile.run_once() == []
    assert payment_status(payment_ids()[0]) == "created"         # still open, still being watched

    paypal.failing.discard(order)
    paypal.orders[order]["status"] = "APPROVED"                  # PayPal comes back; the customer had approved
    forget_checks()
    assert reconcile.run_once() == [f"{order}: created -> completed"]
    assert client.get(f"/api/track/{tracking}").json()["payment"]["status"] == "paid"


def test_schedule(staff, client, paypal):
    from app.db import SessionLocal
    from app.models import Payment, utcnow
    jid, tracking, _ = done_job(staff, client)
    paid(client, tracking)
    now = utcnow()
    with SessionLocal() as db:
        p = db.query(Payment).one()
        p.checked_at = now - timedelta(seconds=30)
        db.commit()
        assert reconcile.due(db) == []                           # recent payment, checked 30 s ago
        p.checked_at = now - timedelta(seconds=61)
        db.commit()
        assert reconcile.due(db) == [p.id]                       # every minute in the first week
        p.completed_at, p.checked_at = now - timedelta(days=20), now - timedelta(minutes=5)
        db.commit()
        assert reconcile.due(db) == []                           # every 10 minutes up to 30 days
        p.completed_at = now - timedelta(days=200)
        p.checked_at = None
        db.commit()
        assert reconcile.due(db) == []                           # past PayPal's refund window


def test_only_one_checker_at_a_time(staff, client, paypal):
    from sqlalchemy import text
    from app.db import engine
    jid, tracking, _ = done_job(staff, client)
    _, cap = paid(client, tracking)
    paypal.capture_state[cap] = "REFUNDED"
    forget_checks()
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as other:
        other.execute(text("SELECT pg_advisory_lock(:k)"), {"k": reconcile.LOCK})
        assert reconcile.run_once() == []                        # someone else is checking: skip
        other.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": reconcile.LOCK})
    assert reconcile.run_once() == [f"{cap}: refunded, $2500.00 refunded"]


def test_the_lock_is_always_released(staff, client, paypal):
    """Many passes in a row (each committing midway) must never leave the lock stuck."""
    from sqlalchemy import text
    from app.db import engine
    for _ in range(5):
        reconcile.run_once()
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as probe:
        held = probe.execute(text("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objid = :k"),
                             {"k": reconcile.LOCK}).scalar()
    assert held == 0


def test_command(staff, client, paypal, capsys):
    import sys
    from app import cli
    jid, tracking, _ = done_job(staff, client)
    paid(client, tracking)
    forget_checks()
    sys.argv = ["app.cli", "reconcile-payments"]
    cli.main()
    assert "Everything matches PayPal." in capsys.readouterr().out


def test_without_keys_nothing_runs():
    assert reconcile.run_once() == [] and reconcile.check_job(1) == []
