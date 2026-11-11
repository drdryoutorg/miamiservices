"""Partial and multiple refunds: each refund is recorded with PayPal's own refund id and amount, the
payment shows what was refunded and what's still paid, and nothing is counted twice."""
import json

import httpx
import pytest

from app import billing, payments, reconcile
from app.config import settings
from tests.test_pilot import add_license, job_id_by_code, make_request, make_tech
from tests.test_reconcile import SilentPayPal, forget_checks

HEADERS = {"paypal-auth-algo": "a", "paypal-cert-url": "b", "paypal-transmission-id": "c",
           "paypal-transmission-sig": "d", "paypal-transmission-time": "e"}


class RefundingPayPal(SilentPayPal):
    """Order details list every refund, like PayPal's; refunds can happen with or without a webhook."""

    def __init__(self):
        super().__init__()
        self.refunds = {}                                  # order id -> [refund, ...]

    def refund(self, order_id, cents, refund_id, status="COMPLETED"):
        self.refunds.setdefault(order_id, []).append({"id": refund_id, "status": status, "create_time": "2026-11-08T05:00:00Z",
                                                      "amount": {"currency_code": "USD", "value": payments.money(cents)}})
        total = sum(payments.cents(r["amount"]["value"]) for r in self.refunds[order_id] if r["status"] == "COMPLETED")
        paid = payments.cents(self.orders[order_id]["unit"]["amount"]["value"])
        self.capture_state[f"CAP-{order_id}"] = "REFUNDED" if total >= paid else "PARTIALLY_REFUNDED"
        return self.refunds[order_id][-1]

    def order_body(self, oid):
        body = super().order_body(oid)
        body["purchase_units"][0]["payments"]["refunds"] = self.refunds.get(oid, [])
        return body


@pytest.fixture()
def paypal(monkeypatch):
    fake = RefundingPayPal()
    monkeypatch.setattr(settings, "paypal_mode", "sandbox")
    monkeypatch.setattr(settings, "paypal_test_client_id", "test-client")
    monkeypatch.setattr(settings, "paypal_test_secret", "test-secret")
    monkeypatch.setattr(settings, "paypal_webhook_id", "WH-1")
    monkeypatch.setattr(payments.httpx, "request", fake)
    payments._token.update(value=None, expires=0, mode=None)
    return fake


def paid_job(staff, client, service="plumbing", tip=0, pay=True):
    tech = make_tech(staff, "Jose Perez", trades=("plumbing", "water"), phone="305 234 5671")
    add_license(staff, tech["id"], trade="plumbing", number="CFC1431122")
    job = make_request(client, service=service)
    jid = job_id_by_code(staff, job["code"])
    assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 200
    token = tech["link"].rsplit("/", 1)[1]
    for st in ("en_route", "arrived", "done"):
        client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": st})
    if tip:
        client.post(f"/api/track/{job['tracking_token']}/review", json={"stars": 5, "tags": [], "comment": "", "tip_cents": tip})
    if not pay:
        return jid, job["tracking_token"], None, tech
    order = client.post(f"/api/track/{job['tracking_token']}/pay/order").json()["order_id"]
    client.post(f"/api/track/{job['tracking_token']}/pay/capture", json={"order_id": order})
    return jid, job["tracking_token"], order, tech


def webhook(client, refund):
    event = {"event_type": "PAYMENT.CAPTURE.REFUNDED", "resource": {**refund, "links": [
        {"rel": "up", "href": f"https://api.sandbox.paypal.com/v2/payments/captures/{refund['_capture']}"}]}}
    event["resource"].pop("_capture")
    return client.post("/api/paypal/webhook", content=json.dumps(event), headers=HEADERS)


def ref(paypal, order, cents, refund_id):
    r = dict(paypal.refund(order, cents, refund_id))
    r["_capture"] = f"CAP-{order}"
    return r


def money_view(staff, jid):
    p = staff.get(f"/api/jobs/{jid}").json()["payment"]
    a = p["attempts"][0]
    return p, a


def test_the_reported_case_350_then_50_then_300(staff, client, paypal):
    """MR-1031: $350 paid, $50 refunded (board said 'Refunded $350'), then $300 (board added nothing)."""
    jid, tracking, order, _ = paid_job(staff, client)
    assert webhook(client, ref(paypal, order, 5000, "REF-50")).status_code == 200
    p, a = money_view(staff, jid)
    assert a["status"] == "partially_refunded" and p["status"] == "paid"
    assert (a["refunded_cents"], a["net_cents"]) == (5000, 30000)
    assert [(r["refund_id"], r["amount_cents"]) for r in a["refunds"]] == [("REF-50", 5000)]
    events = staff.get(f"/api/jobs/{jid}").json()["events"]
    assert events[-1]["detail"] == "Refunded $50.00 in PayPal (refund REF-50). $300.00 of $350.00 still paid."
    assert webhook(client, ref(paypal, order, 30000, "REF-300")).status_code == 200
    p, a = money_view(staff, jid)
    assert a["status"] == "refunded" and p["status"] == "refunded" and a["refunded_cents"] == 35000 and a["net_cents"] == 0
    events = staff.get(f"/api/jobs/{jid}").json()["events"]
    assert events[-1]["detail"] == "Refunded $300.00 in PayPal (refund REF-300). The $350.00 payment is now fully refunded."
    assert not any(f"transaction CAP-{order}" in e["detail"] and "Refunded" in e["detail"] for e in events)


def test_customer_receipt_shows_the_refund(staff, client, paypal):
    jid, tracking, order, _ = paid_job(staff, client)
    webhook(client, ref(paypal, order, 5000, "REF-50"))
    view = client.get(f"/api/track/{tracking}").json()["payment"]
    assert view["status"] == "paid" and view["refunded_cents"] == 5000 and view["paid_total_cents"] == 30000


def test_the_same_refund_twice_counts_once(staff, client, paypal):
    jid, _, order, _ = paid_job(staff, client)
    r = ref(paypal, order, 5000, "REF-50")
    webhook(client, r)
    webhook(client, dict(r, _capture=f"CAP-{order}"))           # PayPal retries the same event
    forget_checks()
    reconcile.run_once()                                         # and the check sees it too
    p, a = money_view(staff, jid)
    assert a["refunded_cents"] == 5000 and len(a["refunds"]) == 1
    assert sum("REF-50" in e["detail"] for e in staff.get(f"/api/jobs/{jid}").json()["events"]) == 1


def test_refunds_with_no_webhook_get_their_real_amounts(staff, client, paypal):
    jid, _, order, _ = paid_job(staff, client)
    paypal.refund(order, 5000, "REF-50")                         # e.g. refunded through PayPal's API: no event
    forget_checks()
    assert reconcile.run_once() == [f"CAP-{order}: partially refunded, $50.00 refunded"]
    p, a = money_view(staff, jid)
    assert (a["status"], a["refunded_cents"], a["net_cents"]) == ("partially_refunded", 5000, 30000)
    assert "Refunded $50.00 in PayPal (refund REF-50)" in staff.get(f"/api/jobs/{jid}").json()["events"][-1]["detail"]
    paypal.refund(order, 30000, "REF-300")
    forget_checks()
    assert reconcile.run_once() == [f"CAP-{order}: refunded, $350.00 refunded"]
    p, a = money_view(staff, jid)
    assert a["status"] == "refunded" and [r["refund_id"] for r in a["refunds"]] == ["REF-50", "REF-300"]


def test_check_with_paypal_now_reads_partial_refunds(staff, client, paypal):
    jid, _, order, _ = paid_job(staff, client)
    paypal.refund(order, 12345, "REF-A")
    d = staff.post(f"/api/jobs/{jid}/payments/check").json()
    a = d["payment"]["attempts"][0]
    assert (a["status"], a["refunded_cents"], a["net_cents"]) == ("partially_refunded", 12345, 22655)


def test_tip_is_refunded_last(staff, client, paypal):
    jid, tracking, order, tech = paid_job(staff, client, tip=2000)          # $350 + $20 tip = $370
    tips = lambda: client.get(f"/api/tech/{tech['link'].rsplit('/', 1)[1]}").json()["tips"]["earned_cents"]  # noqa: E731
    assert tips() == 2000
    webhook(client, ref(paypal, order, 5000, "REF-50"))                    # from the service: tip untouched
    assert tips() == 2000
    webhook(client, ref(paypal, order, 31000, "REF-310"))                  # $360 refunded in total: $10 from the tip
    assert tips() == 1000
    assert "($10.00 of it from the tip)" in staff.get(f"/api/jobs/{jid}").json()["events"][-1]["detail"]
    webhook(client, ref(paypal, order, 1000, "REF-10"))                    # the rest
    assert tips() == 0
    assert client.get(f"/api/track/{tracking}").json()["payment"]["tip_paid_cents"] == 0


def test_pending_refund_counts_once_it_completes(staff, client, paypal):
    jid, _, order, _ = paid_job(staff, client)
    pending = ref(paypal, order, 5000, "REF-P", )
    pending["status"] = "PENDING"
    paypal.refunds[order][-1]["status"] = "PENDING"
    paypal.capture_state[f"CAP-{order}"] = "COMPLETED"
    webhook(client, pending)
    p, a = money_view(staff, jid)
    assert a["status"] == "completed" and a["refunded_cents"] == 0
    assert "refund of $50.00 is pending (refund REF-P)" in staff.get(f"/api/jobs/{jid}").json()["events"][-1]["detail"]
    paypal.refunds[order][-1]["status"] = "COMPLETED"
    paypal.capture_state[f"CAP-{order}"] = "PARTIALLY_REFUNDED"
    forget_checks()
    reconcile.run_once()
    p, a = money_view(staff, jid)
    assert a["status"] == "partially_refunded" and a["refunded_cents"] == 5000


def test_an_old_all_or_nothing_record_is_rebuilt_from_paypal(staff, client, paypal):
    """Payments marked refunded before refunds were itemized are re-read once, with each refund."""
    from app.db import SessionLocal
    from app.models import Payment
    jid, _, order, _ = paid_job(staff, client)
    paypal.refund(order, 5000, "REF-50")
    paypal.refund(order, 30000, "REF-300")
    with SessionLocal() as db:                                   # what the old code left behind for MR-1031
        db.query(Payment).one().status = "refunded"
        db.commit()
    forget_checks()
    reconcile.run_once()
    p, a = money_view(staff, jid)
    assert a["status"] == "refunded" and [(r["refund_id"], r["amount_cents"]) for r in a["refunds"]] == [("REF-50", 5000), ("REF-300", 30000)]
    events = [e["detail"] for e in staff.get(f"/api/jobs/{jid}").json()["events"]]
    assert any(e.startswith("Refund details re-read from PayPal") for e in events)
    assert events[-2].startswith("Refunded $50.00 in PayPal (refund REF-50). $300.00 of $350.00 still paid")
    forget_checks()
    assert reconcile.run_once() == []                            # itemized now: no more checks needed


def test_fully_refunded_with_no_list_is_still_settled(staff, client, paypal):
    jid, _, order, _ = paid_job(staff, client)
    paypal.capture_state[f"CAP-{order}"] = "REFUNDED"           # PayPal says refunded but lists nothing
    forget_checks()
    reconcile.run_once()
    p, a = money_view(staff, jid)
    assert a["status"] == "refunded" and a["refunds"][0]["refund_id"] == f"CAP-{order}-unlisted"


def test_board_tag_and_refunded_payment_never_count_as_tips_twice(staff, client, paypal):
    jid, _, order, _ = paid_job(staff, client)
    webhook(client, ref(paypal, order, 5000, "REF-50"))
    row = next(j for j in staff.get("/api/jobs?days=2").json() if j["id"] == jid)
    assert row["paid"] is True and row["refund"] == "partial"
    webhook(client, ref(paypal, order, 30000, "REF-300"))
    row = next(j for j in staff.get("/api/jobs?days=2").json() if j["id"] == jid)
    assert row["paid"] is False and row["refund"] == "full"
