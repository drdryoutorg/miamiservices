import base64
import hashlib
import hmac
import time
from urllib.parse import urlencode

import pytest

from app import notify
from app.config import settings
from tests.test_pilot import add_license, job_id_by_code, make_request, make_tech

TOKEN = "test-auth-token"


@pytest.fixture()
def twilio(monkeypatch):
    """Twilio mode with a fake Twilio that records what we sent."""
    sent = []
    monkeypatch.setattr(settings, "whatsapp_mode", "twilio")
    monkeypatch.setattr(settings, "twilio_auth_token", TOKEN)
    monkeypatch.setattr(settings, "twilio_account_sid", "ACtest")
    monkeypatch.setattr(settings, "twilio_whatsapp_from", "+13055550000")
    monkeypatch.setattr(settings, "twilio_template_customer_en", "HXen")
    monkeypatch.setattr(settings, "twilio_template_customer_es", "HXes")
    monkeypatch.setattr(settings, "twilio_template_tech", "HXtech")

    def fake_send(to, body, sid, variables, callback=None):
        sent.append({"to": to, "sid": sid, "variables": variables, "callback": callback})
        return f"SM{len(sent)}"

    monkeypatch.setattr(notify, "twilio_send", fake_send)
    return sent


def sign(url, params):
    """Twilio's documented scheme, written independently of the app's code."""
    data = url + "".join(f"{k}{params[k]}" for k in sorted(params))
    return base64.b64encode(hmac.new(TOKEN.encode(), data.encode(), hashlib.sha1).digest()).decode()


def report(client, job_id, target, params, good_signature=True):
    query = urlencode({"job": job_id, "target": target})
    public = f"{settings.staff_base_url}/api/twilio/status?{query}"
    sig = sign(public, params) if good_signature else "forged"
    return client.post(f"/api/twilio/status?{query}", data=params, headers={"X-Twilio-Signature": sig})


def assign_electrical(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff)
    add_license(staff, tech["id"])
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert r.status_code == 200
    return jid, tech


def test_assign_sends_both_templates_with_delivery_callbacks(staff, twilio):
    jid, tech = assign_electrical(staff)
    assert [m["to"] for m in twilio] == ["+13055550142", tech["phone"]]
    customer, technician = twilio
    assert customer["sid"] == "HXes"  # the customer wrote in Spanish
    assert customer["variables"]["1"] == "Maria" and customer["variables"]["3"] == "Electricidad"
    assert customer["variables"]["5"].startswith("https://request.example.com/track/")
    assert technician["sid"] == "HXtech" and technician["variables"]["4"].startswith("https://app.example.com/t/")
    assert customer["callback"] == f"https://app.example.com/api/twilio/status?job={jid}&target=customer"
    kinds = [e["kind"] for e in staff.get(f"/api/jobs/{jid}").json()["events"]]
    assert kinds.count("whatsapp") == 2


def test_undelivered_report_flags_the_job(staff, twilio):
    jid, _ = assign_electrical(staff)
    r = report(staff, jid, "customer", {"MessageSid": "SM1", "MessageStatus": "undelivered", "ErrorCode": "63003"})
    assert r.status_code == 204
    job = next(j for j in staff.get("/api/jobs").json() if j["id"] == jid)
    assert job["notify_problem"] == "WhatsApp to the customer not delivered: this number isn't on WhatsApp"
    d = staff.post(f"/api/jobs/{jid}/notify-handled").json()
    assert d["notify_problem"] is None and "Handled" in d["events"][-1]["detail"]


def test_delivered_report_is_logged(staff, twilio):
    jid, _ = assign_electrical(staff)
    report(staff, jid, "customer", {"MessageSid": "SM1", "MessageStatus": "delivered"})
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["events"][-1]["detail"].startswith("WhatsApp to customer delivered")
    assert d["notify_problem"] is None


def test_forged_report_is_rejected(staff, twilio):
    jid, _ = assign_electrical(staff)
    r = report(staff, jid, "customer", {"MessageSid": "SM1", "MessageStatus": "undelivered"}, good_signature=False)
    assert r.status_code == 403
    assert next(j for j in staff.get("/api/jobs").json() if j["id"] == jid)["notify_problem"] is None


def test_report_endpoint_is_off_without_twilio(client):
    assert client.post("/api/twilio/status?job=1", data={"MessageStatus": "failed"}).status_code == 404


def test_twilio_refusing_a_send_flags_the_job(staff, twilio, monkeypatch):
    def refuse(*a, **k):
        raise RuntimeError("Twilio error 63051: sender not set up")
    monkeypatch.setattr(notify, "twilio_send", refuse)
    jid, _ = assign_electrical(staff)
    job = next(j for j in staff.get("/api/jobs").json() if j["id"] == jid)
    assert job["notify_problem"] == "WhatsApp to the customer failed" or job["notify_problem"] == "WhatsApp to the technician failed"
    assert sum(e["kind"] == "whatsapp_failed" for e in staff.get(f"/api/jobs/{jid}").json()["events"]) == 2


def test_reassigning_clears_old_problem(staff, twilio):
    jid, _ = assign_electrical(staff)
    report(staff, jid, "customer", {"MessageSid": "SM1", "MessageStatus": "failed", "ErrorCode": "63003"})
    other = make_tech(staff, "Second", phone="305 555 0177")
    add_license(staff, other["id"], number="EC13009999")
    d = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": other["id"]}).json()
    assert d["notify_problem"] is None


def test_slow_twilio_does_not_hold_a_transaction(staff, twilio, monkeypatch):
    """Regression: the send used to run inside an open transaction, which the API's
    idle-in-transaction timeout kills. Now no transaction is open while Twilio is called."""
    from sqlalchemy import text
    from app.db import SessionLocal

    seen = []

    def slow(to, body, sid, variables, callback=None):
        with SessionLocal() as db:  # look at our own app's other connections
            seen.append(db.execute(text(
                "select count(*) from pg_stat_activity where application_name = 'miami-rescue-api' "
                "and state = 'idle in transaction' and pid <> pg_backend_pid()")).scalar())
        time.sleep(0.2)
        return "SMslow"

    monkeypatch.setattr(notify, "twilio_send", slow)
    jid, _ = assign_electrical(staff)
    assert seen == [0, 0]
    assert sum(e["kind"] == "whatsapp" for e in staff.get(f"/api/jobs/{jid}").json()["events"]) == 2


def test_customer_reply_is_attached_and_flagged(staff, twilio):
    jid, _ = assign_electrical(staff)
    r = staff.post("/api/twilio/inbound", data={"From": "whatsapp:+13055550142", "Body": "Gate code is 4411", "NumMedia": "0"},
                   headers={"X-Twilio-Signature": sign(f"{settings.staff_base_url}/api/twilio/inbound",
                                                       {"From": "whatsapp:+13055550142", "Body": "Gate code is 4411", "NumMedia": "0"})})
    assert r.status_code == 200 and r.text == "<Response></Response>"
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["notify_problem"] == "Customer replied on WhatsApp: Gate code is 4411"
    assert d["events"][-1]["kind"] == "whatsapp_in"


def test_technician_reply_goes_to_their_active_job(staff, twilio):
    jid, tech = assign_electrical(staff)
    params = {"From": f"whatsapp:{tech['phone']}", "Body": "Running 10 min late", "NumMedia": "1"}
    staff.post("/api/twilio/inbound", data=params,
               headers={"X-Twilio-Signature": sign(f"{settings.staff_base_url}/api/twilio/inbound", params)})
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["notify_problem"].startswith("Carlos replied on WhatsApp: Running 10 min late [+1 photo")


def test_forged_inbound_is_rejected(staff, twilio):
    r = staff.post("/api/twilio/inbound", data={"From": "whatsapp:+13055550142", "Body": "cancel"},
                   headers={"X-Twilio-Signature": "forged"})
    assert r.status_code == 403
