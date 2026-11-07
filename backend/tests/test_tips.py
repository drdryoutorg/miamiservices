"""Feature 3: the tip on the rating card, charged through PayPal, 100% to the technician."""
import json

from tests.test_payments import FakePayPal, paypal  # noqa: F401  (pytest fixture)
from tests.test_pilot import job_id_by_code, make_request, make_tech


def done_job(staff, client, tech):
    job = make_request(client, service="water-damage")
    jid = job_id_by_code(staff, job["code"])
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    token = tech["link"].rsplit("/", 1)[1]
    for st in ("en_route", "arrived", "done"):
        client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": st})
    return jid, job["tracking_token"], job["code"]


def rate(client, tracking, tip_cents=0, stars=5):
    return client.post(f"/api/track/{tracking}/review", json={"stars": stars, "tags": [], "comment": "", "tip_cents": tip_cents})


def pay(client, tracking):
    order = client.post(f"/api/track/{tracking}/pay/order")
    assert order.status_code == 200, order.text
    return client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": order.json()["order_id"]})


def jose(staff):
    return make_tech(staff, "Jose Perez", trades=("water",), phone="305 234 5671")


def test_rate_tip_then_pay_once(staff, client, paypal):
    tech = jose(staff)
    jid, tracking, code = done_job(staff, client, tech)
    rate(client, tracking, 2000)
    due = client.get(f"/api/track/{tracking}").json()["payment"]["due"]
    assert due == {"kind": "service_tip", "service": 250000, "tip": 2000, "total": 252000}
    p = pay(client, tracking).json()
    assert p["status"] == "paid" and p["tip_paid_cents"] == 2000 and p["paid_total_cents"] == 252000 and p["due"] is None
    unit = [c[2] for c in paypal.calls if c[1] == "/v2/checkout/orders"][-1]["purchase_units"][0]
    assert unit["invoice_id"] == code and unit["amount"]["value"] == "2520.00"
    assert [(i["name"], i["unit_amount"]["value"]) for i in unit["items"]] == [
        (f"{code}: Water damage / flooding", "2500.00"), ("Tip for Jose (100% to the technician)", "20.00")]
    events = [e["detail"] for e in staff.get(f"/api/jobs/{jid}").json()["events"]]
    assert any("Added a $20.00 tip for Jose" in e for e in events)
    assert any("Paid $2520.00 (service $2500.00 + tip $20.00 for Jose) by PayPal" in e for e in events)
    assert client.get(f"/api/tech/{tech['link'].rsplit('/', 1)[1]}").json()["tips"]["earned_cents"] == 2000


def test_pay_first_then_tip_separately(staff, client, paypal):
    tech = jose(staff)
    jid, tracking, code = done_job(staff, client, tech)
    pay(client, tracking)
    rate(client, tracking, 1000)
    view = client.get(f"/api/track/{tracking}").json()["payment"]
    assert view["status"] == "paid" and view["due"] == {"kind": "tip", "service": 0, "tip": 1000, "total": 1000} and view["can_pay"] is True
    pay(client, tracking)
    unit = [c[2] for c in paypal.calls if c[1] == "/v2/checkout/orders"][-1]["purchase_units"][0]
    assert unit["invoice_id"] == f"{code}-TIP" and unit["amount"]["value"] == "10.00"
    view = client.get(f"/api/track/{tracking}").json()["payment"]
    assert view["due"] is None and view["tip_paid_cents"] == 1000 and view["paid_total_cents"] == 251000
    assert "Paid Tip of $10.00 for Jose by PayPal" in staff.get(f"/api/jobs/{jid}").json()["events"][-1]["detail"]


def test_no_tip_is_fine(staff, client, paypal):
    tech = jose(staff)
    _, tracking, _ = done_job(staff, client, tech)
    rate(client, tracking, 0)
    pay(client, tracking)
    view = client.get(f"/api/track/{tracking}").json()["payment"]
    assert view["tip_cents"] == 0 and view["due"] is None


def test_tip_limits(staff, client):
    tech = jose(staff)
    _, tracking, _ = done_job(staff, client, tech)
    assert rate(client, tracking, 50).status_code == 422          # under $1
    assert rate(client, tracking, 50001).status_code == 422       # over $500
    assert rate(client, tracking, 3000).status_code == 200


def test_unpaid_tip_is_not_counted(staff, client, paypal):
    tech = jose(staff)
    _, tracking, _ = done_job(staff, client, tech)
    rate(client, tracking, 3000)                                     # chosen but never paid
    assert client.get(f"/api/tech/{tech['link'].rsplit('/', 1)[1]}").json()["tips"]["earned_cents"] == 0


def test_refund_takes_the_tip_back(staff, client, paypal):
    tech = jose(staff)
    _, tracking, _ = done_job(staff, client, tech)
    rate(client, tracking, 2000)
    pay(client, tracking)
    order = [c for c in paypal.calls if c[1] == "/v2/checkout/orders"][-1]
    headers = {"paypal-auth-algo": "a", "paypal-cert-url": "b", "paypal-transmission-id": "c",
               "paypal-transmission-sig": "d", "paypal-transmission-time": "e"}
    refund = {"event_type": "PAYMENT.CAPTURE.REFUNDED", "resource": {"id": "R1", "links": [
        {"rel": "up", "href": "https://api.sandbox.paypal.com/v2/payments/captures/CAP-ORDER1"}]}}
    assert client.post("/api/paypal/webhook", content=json.dumps(refund), headers=headers).status_code == 200
    assert client.get(f"/api/tech/{tech['link'].rsplit('/', 1)[1]}").json()["tips"]["earned_cents"] == 0


def test_tip_payouts_owner_only_and_never_more_than_owed(staff, coordinator, client, paypal):
    tech = jose(staff)
    _, tracking, _ = done_job(staff, client, tech)
    rate(client, tracking, 2000)
    pay(client, tracking)
    assert coordinator.post(f"/api/technicians/{tech['id']}/tip-payouts", json={"amount_usd": "5"}).status_code == 403
    r = staff.post(f"/api/technicians/{tech['id']}/tip-payouts", json={"amount_usd": "25", "note": "Zelle"})
    assert r.status_code == 409 and "Only $20.00 in tips is owed" in r.json()["detail"]
    out = staff.post(f"/api/technicians/{tech['id']}/tip-payouts", json={"amount_usd": "15", "note": "Cash, Friday"}).json()
    assert (out["earned_cents"], out["paid_out_cents"], out["owed_cents"]) == (2000, 1500, 500)
    assert out["payouts"][0]["note"] == "Cash, Friday" and out["payouts"][0]["recorded_by"] == "Ernesto"
    mine = client.get(f"/api/tech/{tech['link'].rsplit('/', 1)[1]}").json()["tips"]
    assert (mine["earned_cents"], mine["paid_out_cents"], mine["owed_cents"]) == (2000, 1500, 500)
    assert mine["jobs"][0]["tip_cents"] == 2000 and "payouts" not in mine
    actions = [h["action"] for h in staff.get(f"/api/technicians/{tech['id']}/history").json()]
    assert "tip_payout" in actions
