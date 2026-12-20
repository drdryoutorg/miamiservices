"""Web Push, checked end to end: what leaves the server is a properly encrypted message that a
phone can decrypt, signed with our keys, sent only to real push services."""
import base64
import json

import http_ece
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from app.config import settings
from tests.test_pilot import add_license, job_id_by_code, make_request, make_tech

b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()  # noqa: E731
FCM = "https://fcm.googleapis.com/fcm/send/"


class Phone:
    """A browser's side of a push subscription: its own key pair and auth secret."""

    def __init__(self, name):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.auth = name.encode().ljust(16, b"x")[:16]
        self.endpoint = FCM + name
        pub = self.key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        self.sub = {"endpoint": self.endpoint, "keys": {"p256dh": b64(pub), "auth": b64(self.auth)}}

    def read(self, body: bytes) -> dict:
        return json.loads(http_ece.decrypt(body, private_key=self.key, auth_secret=self.auth, version="aes128gcm"))


@pytest.fixture()
def pushes(monkeypatch):
    """Turns push on with fresh keys and captures what the server sends to push services."""
    server_key = ec.generate_private_key(ec.SECP256R1())
    pub = server_key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    monkeypatch.setattr(settings, "vapid_public_key", b64(pub))
    monkeypatch.setattr(settings, "vapid_private_key", b64(server_key.private_numbers().private_value.to_bytes(32, "big")))
    sent = []
    status = {"code": 201}

    class Resp:
        def __init__(self, code):
            self.status_code = code
            self.text = ""
            self.reason = "x"

    def fake_post(url, data=None, headers=None, timeout=None, **kw):
        sent.append({"url": url, "data": data, "headers": headers})
        return Resp(status["code"])

    import pywebpush
    monkeypatch.setattr(pywebpush.requests, "post", fake_post)
    return {"sent": sent, "status": status, "server_public": server_key.public_key()}


def tech_token(tech):
    return tech["link"].rsplit("/", 1)[1]


def test_technician_gets_a_real_encrypted_notification_on_assign(staff, pushes):
    tech = make_tech(staff)
    add_license(staff, tech["id"])
    phone = Phone("techphone")
    assert staff.post(f"/api/tech/{tech_token(tech)}/push", json=phone.sub).status_code == 200
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    pushes["sent"].clear()  # the new-request push went to dispatchers (none subscribed)
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})

    assert len(pushes["sent"]) == 1
    msg = pushes["sent"][0]
    assert msg["url"] == phone.endpoint
    payload = phone.read(msg["data"])
    assert payload["title"] == f"New job {job['code']}"
    assert "123 SW 8th St" in payload["body"]
    assert payload["url"].startswith("https://app.example.com/t/")
    # Signed by our server for the push service it's going to (VAPID).
    token = msg["headers"]["Authorization"].split("t=")[1].split(",")[0]
    claims = jwt.decode(token, pushes["server_public"], algorithms=["ES256"], audience="https://fcm.googleapis.com")
    assert claims["sub"] == settings.vapid_subject


def test_dispatchers_get_new_requests(staff, client, pushes):
    phone = Phone("ernestophone")
    assert staff.post("/api/push", json=phone.sub).status_code == 200
    job = make_request(client)
    payload = phone.read(pushes["sent"][-1]["data"])
    assert payload["title"] == f"New request {job['code']}" and payload["url"].endswith("/dispatch")


def test_only_real_push_services_are_accepted(staff):
    tech = make_tech(staff)
    keys = Phone("x").sub["keys"]
    for endpoint in ["http://169.254.169.254/latest/meta-data", "https://db:5432/", "http://fcm.googleapis.com/x",
                     "https://evil.example.com/fcm.googleapis.com", "https://fcm.googleapis.com.evil.com/x"]:
        r = staff.post(f"/api/tech/{tech_token(tech)}/push", json={"endpoint": endpoint, "keys": keys})
        assert r.status_code == 422, endpoint
    for endpoint in ["https://web.push.apple.com/abc", "https://fcm.googleapis.com/fcm/send/abc",
                     "https://updates.push.services.mozilla.com/wpush/v2/abc"]:
        assert staff.post(f"/api/tech/{tech_token(tech)}/push", json={"endpoint": endpoint, "keys": keys}).status_code == 200


def test_gone_phones_are_removed(staff, pushes):
    tech = make_tech(staff)
    phone = Phone("oldphone")
    staff.post(f"/api/tech/{tech_token(tech)}/push", json=phone.sub)
    pushes["status"]["code"] = 410  # the push service says this subscription no longer exists
    assert staff.post(f"/api/tech/{tech_token(tech)}/push/test").json() == {"phones": 1}
    pushes["status"]["code"] = 201
    assert staff.post(f"/api/tech/{tech_token(tech)}/push/test").json() == {"phones": 0}


def test_unsubscribe_and_wrong_link(staff, client, pushes):
    tech = make_tech(staff)
    phone = Phone("p")
    staff.post(f"/api/tech/{tech_token(tech)}/push", json=phone.sub)
    assert client.request("DELETE", f"/api/tech/{tech_token(tech)}/push", json={"endpoint": phone.endpoint}).status_code == 200
    assert staff.post(f"/api/tech/{tech_token(tech)}/push/test").json() == {"phones": 0}
    assert client.post("/api/tech/not-a-real-link/push", json=phone.sub).status_code == 404


def test_push_off_without_keys(staff, client):
    assert client.get("/api/config").json()["push_key"] is None
    tech = make_tech(staff)
    assert staff.post(f"/api/tech/{tech_token(tech)}/push/test").json() == {"phones": 0}


def test_home_screen_manifest_opens_the_technicians_own_page(staff, client):
    tech = make_tech(staff)
    m = client.get(f"/api/tech/{tech_token(tech)}/manifest.webmanifest")
    assert m.status_code == 200 and m.headers["content-type"].startswith("application/manifest+json")
    assert m.json()["start_url"] == f"/t/{tech_token(tech)}" and m.json()["display"] == "standalone"
    assert client.get("/api/tech/nope/manifest.webmanifest").status_code == 404


def test_generate_keys_command_makes_working_keys(capsys, monkeypatch, staff, pushes):
    from app.cli import generate_push_keys
    generate_push_keys()
    out = capsys.readouterr().out
    keys = dict(line.split("=", 1) for line in out.splitlines() if line.startswith("VAPID_"))
    monkeypatch.setattr(settings, "vapid_public_key", keys["VAPID_PUBLIC_KEY"])
    monkeypatch.setattr(settings, "vapid_private_key", keys["VAPID_PRIVATE_KEY"])
    tech = make_tech(staff)
    staff.post(f"/api/tech/{tech_token(tech)}/push", json=Phone("k").sub)
    assert staff.post(f"/api/tech/{tech_token(tech)}/push/test").json() == {"phones": 1}
    assert len(base64.urlsafe_b64decode(keys["VAPID_PUBLIC_KEY"] + "==")) == 65  # what browsers expect


def test_iphone_alerts_do_not_depend_on_web_push_being_configured(staff, monkeypatch):
    """The two transports are separate settings and must stay separately switchable.

    `notify_assignment` used to return early whenever the VAPID keys were absent, which took the
    iPhone app's alerts down with them -- silently, since nothing logs "I decided not to try".
    A site running the iPhone app and no Web Push at all is an ordinary configuration, and
    clearing the VAPID keys should never be a way to stop technicians hearing about jobs.
    """
    from app import apns, push
    from app.models import ApnsDevice, utcnow
    from app.db import SessionLocal

    # Web Push off, APNs on.
    monkeypatch.setattr(settings, "vapid_public_key", "")
    monkeypatch.setattr(settings, "vapid_private_key", "")
    monkeypatch.setattr(apns, "enabled", lambda: True)
    assert push.enabled() is False

    tech = make_tech(staff)
    add_license(staff, tech["id"])
    with SessionLocal() as db:
        db.add(ApnsDevice(device_token="ab" * 32, technician_id=tech["id"],
                          created_at=utcnow(), last_seen_at=utcnow()))
        db.commit()

    reached = []
    monkeypatch.setattr(apns, "send", lambda tokens, **kw: (reached.extend(tokens), ([], []))[1])

    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})

    assert reached == ["ab" * 32], "the iPhone was not told, with Web Push switched off"
