"""Paying on the tracking page with PayPal, against a stand-in PayPal that behaves like the real API."""
import json

import httpx
import pytest

from app import payments
from app.config import settings
from tests.test_pilot import job_id_by_code, make_request, make_tech


class FakePayPal:
    """Orders v2 + OAuth + webhook verification, enough to exercise every branch."""

    def __init__(self):
        self.orders, self.calls, self.paid_invoices = {}, [], set()
        self.capture_override = None      # e.g. a different amount, to test tampering
        self.verify = "SUCCESS"

    def __call__(self, method, url, **kw):
        path = url.split("paypal.com", 1)[1]
        self.calls.append((method, path, kw.get("json")))
        req = httpx.Request(method, url)
        if path == "/v1/oauth2/token":
            ok = kw["auth"] == ("test-client", "test-secret")
            return httpx.Response(200 if ok else 401, json={"access_token": "tok", "expires_in": 3600} if ok else {"error": "invalid_client"}, request=req)
        if path == "/v2/checkout/orders":
            oid = f"ORDER{len(self.orders) + 1}"
            self.orders[oid] = {"unit": kw["json"]["purchase_units"][0], "status": "CREATED"}
            return httpx.Response(201, json={"id": oid, "status": "CREATED"}, request=req)
        if path.endswith("/capture"):
            oid = path.split("/")[4]
            o = self.orders[oid]
            if o["status"] == "COMPLETED":
                return httpx.Response(422, json={"name": "UNPROCESSABLE_ENTITY", "details": [{"issue": "ORDER_ALREADY_CAPTURED"}]}, request=req)
            if o["unit"]["invoice_id"] in self.paid_invoices:
                return httpx.Response(422, json={"details": [{"issue": "DUPLICATE_INVOICE_ID"}]}, request=req)
            o["status"] = "COMPLETED"
            self.paid_invoices.add(o["unit"]["invoice_id"])
            return httpx.Response(201, json=self.order_body(oid), request=req)
        if path.startswith("/v2/checkout/orders/") and method == "GET":
            return httpx.Response(200, json=self.order_body(path.split("/")[4]), request=req)
        if path == "/v1/notifications/verify-webhook-signature":
            return httpx.Response(200, json={"verification_status": self.verify}, request=req)
        return httpx.Response(404, request=req)

    def order_body(self, oid):
        o = self.orders[oid]
        amount = dict(o["unit"]["amount"])
        if self.capture_override:
            amount.update(self.capture_override)
        return {"id": oid, "status": "COMPLETED", "payer": {"email_address": "buyer@example.com"},
                "purchase_units": [{**o["unit"], "payments": {"captures": [{
                    "id": f"CAP-{oid}", "status": "COMPLETED", "amount": amount, "custom_id": o["unit"]["custom_id"]}]}}]}


@pytest.fixture()
def paypal(monkeypatch):
    fake = FakePayPal()
    monkeypatch.setattr(settings, "paypal_mode", "sandbox")
    monkeypatch.setattr(settings, "paypal_test_client_id", "test-client")
    monkeypatch.setattr(settings, "paypal_test_secret", "test-secret")
    monkeypatch.setattr(settings, "paypal_webhook_id", "WH-1")
    monkeypatch.setattr(payments.httpx, "request", fake)
    payments._token.update(value=None, expires=0, mode=None)
    return fake


def done_job(staff, client, service="water-damage"):
    job = make_request(client, service=service)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff, "Ana", trades=("water",) if service == "water-damage" else ("mold",))
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"], "allow_trade_mismatch": True})
    token = tech["link"].rsplit("/", 1)[1]
    for st in ("en_route", "arrived", "done"):
        client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": st})
    return jid, job["tracking_token"], job["code"]


def pay(client, tracking):
    order = client.post(f"/api/track/{tracking}/pay/order")
    assert order.status_code == 200, order.text
    return client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": order.json()["order_id"]})


def test_full_payment(staff, client, paypal):
    jid, tracking, code = done_job(staff, client)
    t = client.get(f"/api/track/{tracking}").json()["payment"]
    assert t == {"amount_cents": 250000, "currency": "USD", "status": "unpaid", "paid_at": None, "can_pay": True,
                 "tip_cents": 0, "tip_paid_cents": 0, "paid_total_cents": 0, "refunded_cents": 0, "closed": False,
                 "due": {"kind": "service", "service": 250000, "tip": 0, "total": 250000}}
    r = pay(client, tracking)
    assert r.status_code == 200 and r.json()["status"] == "paid" and r.json()["can_pay"] is False
    sent = next(c[2] for c in paypal.calls if c[1] == "/v2/checkout/orders")["purchase_units"][0]
    assert sent["amount"]["currency_code"] == "USD" and sent["amount"]["value"] == "2500.00"
    assert sent["invoice_id"] == code and sent["custom_id"] == str(jid) and len(sent["items"]) == 1
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["payment"]["status"] == "paid" and d["payment"]["attempts"][0]["capture_id"] == "CAP-ORDER1"
    assert d["payment"]["attempts"][0]["payer_email"] == "buyer@example.com" and d["payment"]["attempts"][0]["mode"] == "sandbox"
    assert "Paid $2500.00 by PayPal (transaction CAP-ORDER1)." in d["events"][-1]["detail"]
    assert next(j for j in staff.get("/api/jobs?days=2").json() if j["id"] == jid)["paid"] is True


def test_prices_come_from_the_five_services(staff, client, paypal):
    prices = {s["code"]: s for s in client.get("/api/services").json()}
    assert set(prices) == {"ac-repair", "electrical", "plumbing", "water-damage", "mold"}
    jid, tracking, _ = done_job(staff, client, service="mold")
    assert client.get(f"/api/track/{tracking}").json()["payment"]["amount_cents"] == 240000


def test_cannot_pay_before_done_or_twice(staff, client, paypal):
    job = make_request(client, service="water-damage")
    r = client.post(f"/api/track/{job['tracking_token']}/pay/order")
    assert r.status_code == 409 and "once the job is done" in r.json()["detail"]
    jid, tracking, _ = done_job(staff, client)
    pay(client, tracking)
    r = client.post(f"/api/track/{tracking}/pay/order")
    assert r.status_code == 409 and "already been paid" in r.json()["detail"]


def test_capturing_twice_is_harmless(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    order = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    a = client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": order})
    b = client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": order})
    assert a.json()["status"] == b.json()["status"] == "paid"
    assert len([e for e in staff.get(f"/api/jobs/{jid}").json()["events"] if e["kind"] == "payment"]) == 1


def test_wrong_amount_from_paypal_is_not_counted(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    paypal.capture_override = {"value": "1.00"}
    r = pay(client, tracking)
    assert r.status_code == 409 and "couldn't confirm" in r.json()["detail"]
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["payment"]["status"] == "unpaid" and "Paid 1.00 instead of 2500.00" in d["events"][-1]["detail"]


def test_someone_elses_order_cannot_be_used(staff, client, paypal):
    _, tracking_a, _ = done_job(staff, client)
    _, tracking_b, _ = done_job(staff, client)
    order_a = client.post(f"/api/track/{tracking_a}/pay/order").json()["order_id"]
    assert client.post(f"/api/track/{tracking_b}/pay/capture", json={"order_id": order_a}).status_code == 404


def test_dispatcher_changes_the_amount(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    d = staff.patch(f"/api/jobs/{jid}/amount", json={"amount_usd": "1875.50"}).json()
    assert d["payment"]["amount_cents"] == 187550 and d["payment"]["amount_source"] == "job"
    assert "Amount changed from $2500.00 to $1875.50." in d["events"][-1]["detail"]
    pay(client, tracking)
    sent = [c[2] for c in paypal.calls if c[1] == "/v2/checkout/orders"][-1]
    assert sent["purchase_units"][0]["amount"]["value"] == "1875.50"
    assert staff.patch(f"/api/jobs/{jid}/amount", json={"amount_usd": "10"}).status_code == 409   # paid: locked
    assert staff.patch(f"/api/jobs/{jid}/amount", json={"amount_usd": "-5"}).status_code == 422


def test_webhook_completes_a_payment_the_customer_abandoned(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    order = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    event = {"event_type": "PAYMENT.CAPTURE.COMPLETED", "resource": {
        "id": "CAP-WEB", "status": "COMPLETED", "amount": {"currency_code": "USD", "value": "2500.00"},
        "custom_id": str(jid), "supplementary_data": {"related_ids": {"order_id": order}}}}
    headers = {"paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.sandbox.paypal.com/cert",
               "paypal-transmission-id": "t1", "paypal-transmission-sig": "sig", "paypal-transmission-time": "2026-11-05T10:00:00Z"}
    assert client.post("/api/paypal/webhook", content=json.dumps(event), headers=headers).status_code == 200
    assert client.get(f"/api/track/{tracking}").json()["payment"]["status"] == "paid"
    refund = {"event_type": "PAYMENT.CAPTURE.REFUNDED", "resource": {"id": "REF-1", "links": [
        {"rel": "up", "href": "https://api.sandbox.paypal.com/v2/payments/captures/CAP-WEB"}]}}
    client.post("/api/paypal/webhook", content=json.dumps(refund), headers=headers)
    assert client.get(f"/api/track/{tracking}").json()["payment"]["status"] == "refunded"


def test_forged_webhooks_are_refused(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    order = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    paypal.verify = "FAILURE"
    event = {"event_type": "PAYMENT.CAPTURE.COMPLETED", "resource": {"id": "X", "status": "COMPLETED",
             "amount": {"currency_code": "USD", "value": "2500.00"}, "supplementary_data": {"related_ids": {"order_id": order}}}}
    headers = {"paypal-auth-algo": "a", "paypal-cert-url": "b", "paypal-transmission-id": "c",
               "paypal-transmission-sig": "d", "paypal-transmission-time": "e"}
    assert client.post("/api/paypal/webhook", content=json.dumps(event), headers=headers).status_code == 400
    assert client.post("/api/paypal/webhook", content=json.dumps(event)).status_code == 400      # no signature at all
    assert client.get(f"/api/track/{tracking}").json()["payment"]["status"] == "unpaid"


def test_secret_never_reaches_the_browser(client, paypal):
    cfg = client.get("/api/config")
    assert cfg.json()["paypal_client_id"] == "test-client" and cfg.json()["paypal_mode"] == "sandbox"
    assert "test-secret" not in cfg.text


def test_without_keys_no_pay_button(staff, client):
    jid, tracking, _ = done_job(staff, client)
    assert client.get("/api/config").json()["paypal_client_id"] is None
    assert client.get(f"/api/track/{tracking}").json()["payment"]["can_pay"] is False


def test_paid_jobs_are_kept_for_the_books(staff, client, paypal):
    jid, tracking, _ = done_job(staff, client)
    pay(client, tracking)
    staff.post(f"/api/jobs/{jid}/status", json={"status": "cancelled", "reason": "test"})
    r = staff.request("DELETE", f"/api/jobs/{jid}", json={"password": "correct-horse-1"})
    assert r.status_code == 409 and "payment records" in r.json()["detail"]
