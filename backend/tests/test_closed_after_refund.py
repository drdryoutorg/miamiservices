"""Ernesto's rule: after a full refund the job is closed, with no new payment on it (a new job is opened
instead). Partial refunds come out of the service first; the tip stays with the technician and is
never asked for twice."""
from app import reconcile
from tests.test_refunds import paid_job, paypal, ref, webhook  # noqa: F401  (paypal is a fixture)
from tests.test_reconcile import forget_checks

CLOSED = "This job's payment was refunded, so the job is closed."


def test_fully_refunded_job_is_closed(staff, client, paypal):
    jid, tracking, order, _ = paid_job(staff, client)
    webhook(client, ref(paypal, order, 35000, "REF-ALL"))
    view = client.get(f"/api/track/{tracking}").json()["payment"]
    assert view["status"] == "refunded" and view["closed"] is True and view["can_pay"] is False and view["due"] is None
    r = client.post(f"/api/track/{tracking}/pay/order")
    assert r.status_code == 409 and r.json()["detail"].startswith(CLOSED)
    r = staff.patch(f"/api/jobs/{jid}/amount", json={"amount_usd": "300"})
    assert r.status_code == 409 and "fully refunded and is closed. Open a new job" in r.json()["detail"]


def test_closed_after_two_partial_refunds_too(staff, client, paypal):
    jid, tracking, order, _ = paid_job(staff, client)
    webhook(client, ref(paypal, order, 5000, "REF-50"))
    view = client.get(f"/api/track/{tracking}").json()["payment"]
    assert view["closed"] is False and view["status"] == "paid" and view["due"] is None
    webhook(client, ref(paypal, order, 30000, "REF-300"))
    assert client.get(f"/api/track/{tracking}").json()["payment"]["closed"] is True
    assert client.post(f"/api/track/{tracking}/pay/order").status_code == 409


def test_partial_refund_keeps_the_job_paid_not_closed(staff, client, paypal):
    jid, tracking, order, _ = paid_job(staff, client)
    webhook(client, ref(paypal, order, 5000, "REF-50"))
    r = staff.patch(f"/api/jobs/{jid}/amount", json={"amount_usd": "300"})
    assert r.status_code == 409 and "refund it in PayPal and open a new job" in r.json()["detail"]


def test_an_old_checkout_cannot_charge_a_closed_job(staff, client, paypal):
    """A checkout started in another tab before the refund, approved afterwards, must not take money."""
    jid, tracking, order, _ = paid_job(staff, client, pay=False)
    old = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]      # tab 1: started, not approved
    new = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]      # tab 2: pays
    client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": new})
    webhook(client, ref(paypal, new, 35000, "REF-ALL"))                            # fully refunded: closed
    r = client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": old})  # tab 1 approves now
    assert r.status_code == 409 and r.json()["detail"].startswith(CLOSED)
    assert not any(c[1] == f"/v2/checkout/orders/{old}/capture" for c in paypal.calls)
    d = staff.get(f"/api/jobs/{jid}").json()
    assert next(a for a in d["payment"]["attempts"] if a["order_id"] == old)["status"] == "failed"
    assert "the job was closed after a full refund" in d["events"][-1]["detail"]


def test_the_background_check_wont_finish_an_old_checkout_either(staff, client, paypal):
    jid, tracking, order, _ = paid_job(staff, client, pay=False)
    old = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    new = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]
    client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": new})
    webhook(client, ref(paypal, new, 35000, "REF-ALL"))
    paypal.orders[old]["status"] = "APPROVED"                                      # approved, page closed
    forget_checks()
    reconcile.run_once()
    assert not any(c[1] == f"/v2/checkout/orders/{old}/capture" for c in paypal.calls)
    d = staff.get(f"/api/jobs/{jid}").json()
    assert next(a for a in d["payment"]["attempts"] if a["order_id"] == old)["status"] == "failed"
    assert d["payment"]["closed"] is True


def test_no_tip_on_a_closed_job(staff, client, paypal):
    jid, tracking, order, _ = paid_job(staff, client)
    webhook(client, ref(paypal, order, 35000, "REF-ALL"))
    r = client.post(f"/api/track/{tracking}/review", json={"stars": 4, "tags": [], "comment": "", "tip_cents": 2000})
    assert r.status_code == 409 and "Tips can't be added" in r.json()["detail"]
    assert client.post(f"/api/track/{tracking}/review", json={"stars": 4, "tags": [], "comment": ""}).status_code == 200


def test_a_refunded_tip_is_never_asked_for_again(staff, client, paypal):
    """$350 + $20 tip; refunding $360 takes $10 of the tip. The customer must not be asked for $10 again."""
    jid, tracking, order, tech = paid_job(staff, client, tip=2000)
    webhook(client, ref(paypal, order, 36000, "REF-360"))
    view = client.get(f"/api/track/{tracking}").json()["payment"]
    assert view["due"] is None and view["can_pay"] is False and view["closed"] is False
    assert view["tip_paid_cents"] == 1000                     # what the technician keeps


def test_tip_paid_separately_then_refunded_is_not_asked_again(staff, client, paypal):
    jid, tracking, order, _ = paid_job(staff, client)                                # service paid
    client.post(f"/api/track/{tracking}/review", json={"stars": 5, "tags": [], "comment": "", "tip_cents": 1000})
    tip_order = client.post(f"/api/track/{tracking}/pay/order").json()["order_id"]   # tip-only payment
    client.post(f"/api/track/{tracking}/pay/capture", json={"order_id": tip_order})
    webhook(client, ref(paypal, tip_order, 1000, "REF-TIP"))                         # the tip is refunded
    view = client.get(f"/api/track/{tracking}").json()["payment"]
    assert view["due"] is None and view["status"] == "paid" and view["closed"] is False
