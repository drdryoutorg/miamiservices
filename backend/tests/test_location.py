"""Live location while a job is On the way: who shares it, who sees it, when it disappears,
and the arrival time (Google's traffic-aware time when a server key is set, else an estimate)."""
from datetime import timedelta

import pytest

from app import location
from app.config import settings
from tests.test_pilot import job_id_by_code, make_request, make_tech

HOME = (25.77, -80.19)            # where the test address lookup puts the customer
NEARBY = (25.80, -80.20)          # about 3.5 km away


@pytest.fixture(autouse=True)
def fresh_cache():
    location._cache.clear()
    yield
    location._cache.clear()


def setup_job(staff, client=None):
    """A water-damage job (no license needed) assigned to a technician; returns ids and the link token."""
    job = make_request(client or staff, service="water-damage")
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff, "Ana Castillo", trades=("water",))
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    return jid, tech, tech["link"].rsplit("/", 1)[1], job["tracking_token"]


def step(client, token, jid, status):
    r = client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": status})
    assert r.status_code == 200, r.text


def send(client, token, lat=NEARBY[0], lon=NEARBY[1], **extra):
    return client.post(f"/api/tech/{token}/location", json={"lat": lat, "lon": lon, "accuracy": 12, **extra})


def test_shared_only_while_on_the_way(staff, client):
    jid, tech, token, tracking = setup_job(staff, client)
    r = send(client, token)
    assert r.status_code == 409 and "only while you're on the way" in r.json()["detail"]
    step(client, token, jid, "en_route")
    assert send(client, token).status_code == 200
    t = client.get(f"/api/track/{tracking}").json()
    assert t["location"]["lat"] == NEARBY[0] and t["location"]["fresh"] is True
    assert t["destination"] == {"lat": HOME[0], "lon": HOME[1]}
    assert t["eta"]["source"] == "estimate" and 1 <= t["eta"]["minutes"] <= 15
    live = staff.get(f"/api/jobs/{jid}").json()["live"]
    assert live["eta"]["minutes"] == t["eta"]["minutes"]
    board = staff.get("/api/locations").json()["on_the_way"]
    assert [r["technician"]["name"] for r in board] == ["Ana Castillo"] and board[0]["location"]["lat"] == NEARBY[0]


def test_position_is_deleted_when_they_arrive(staff, client):
    from app.db import SessionLocal
    from app.models import TechLocation
    jid, tech, token, tracking = setup_job(staff, client)
    step(client, token, jid, "en_route")
    send(client, token)
    step(client, token, jid, "arrived")
    assert client.get(f"/api/track/{tracking}").json()["location"] is None
    with SessionLocal() as db:
        assert db.get(TechLocation, tech["id"]) is None
    assert send(client, token).status_code == 409   # and the phone can't keep sending


def test_cancelling_also_forgets_the_position(staff, client):
    from app.db import SessionLocal
    from app.models import TechLocation
    jid, tech, token, _ = setup_job(staff, client)
    step(client, token, jid, "en_route")
    send(client, token)
    staff.post(f"/api/jobs/{jid}/status", json={"status": "cancelled", "reason": "test"})
    with SessionLocal() as db:
        assert db.get(TechLocation, tech["id"]) is None


def test_other_customers_never_see_it(staff, client):
    jid, tech, token, tracking = setup_job(staff, client)
    other = make_request(client, service="water-damage")
    other_id = job_id_by_code(staff, other["code"])
    staff.post(f"/api/jobs/{other_id}/assign", json={"technician_id": tech["id"]})   # same tech, not on the way
    step(client, token, jid, "en_route")
    send(client, token)
    t = client.get(f"/api/track/{other['tracking_token']}").json()
    assert t["location"] is None and t["destination"] is None and t["eta"] is None


def test_old_positions_fade_then_disappear(staff, client):
    from app.db import SessionLocal
    from app.models import TechLocation, utcnow
    jid, tech, token, tracking = setup_job(staff, client)
    step(client, token, jid, "en_route")
    send(client, token)
    for minutes, expect in ((10, False), (120, None)):
        with SessionLocal() as db:
            db.get(TechLocation, tech["id"]).updated_at = utcnow() - timedelta(minutes=minutes)
            db.commit()
        loc = client.get(f"/api/track/{tracking}").json()["location"]
        assert (loc["fresh"] if loc else None) is expect


def test_bad_positions_and_dead_links_are_refused(staff, client):
    jid, tech, token, _ = setup_job(staff, client)
    step(client, token, jid, "en_route")
    assert send(client, token, lat=95).status_code == 422
    assert send(client, token, lon=-200).status_code == 422
    assert client.post("/api/tech/not-a-link/location", json={"lat": 25.8, "lon": -80.2}).status_code == 404


def test_arrival_time_uses_google_when_the_server_key_is_set(staff, client, monkeypatch):
    calls = []

    class Resp:
        def raise_for_status(self):
            pass

        def json(self):
            return {"routes": [{"duration": "754s", "distanceMeters": 8123}]}

    def fake_post(url, json=None, headers=None, timeout=None):
        calls.append((url, headers))
        return Resp()

    monkeypatch.setattr(settings, "google_routes_server_key", "server-secret-123")
    monkeypatch.setattr(location.httpx, "post", fake_post)
    jid, tech, token, tracking = setup_job(staff, client)
    step(client, token, jid, "en_route")
    send(client, token)
    t = client.get(f"/api/track/{tracking}").json()
    assert t["eta"] == {"minutes": 13, "distance_km": 8.1, "source": "traffic"}
    assert calls[0][0].startswith("https://routes.googleapis.com/") and calls[0][1]["X-Goog-Api-Key"] == "server-secret-123"
    client.get(f"/api/track/{tracking}")
    assert len(calls) == 1                                   # cached: no second paid request
    r = client.get(f"/api/track/{tracking}")
    assert "server-secret-123" not in r.text and "server-secret-123" not in client.get("/api/config").text


def test_google_failure_falls_back_to_the_estimate(staff, client, monkeypatch):
    def broken(*a, **k):
        raise RuntimeError("Google is down")

    monkeypatch.setattr(settings, "google_routes_server_key", "k")
    monkeypatch.setattr(location.httpx, "post", broken)
    jid, tech, token, tracking = setup_job(staff, client)
    step(client, token, jid, "en_route")
    send(client, token)
    assert client.get(f"/api/track/{tracking}").json()["eta"]["source"] == "estimate"


def test_browser_maps_key_is_public_config(client, monkeypatch):
    assert client.get("/api/config").json()["maps_key"] is None
    monkeypatch.setattr(settings, "google_maps_browser_key", "AIza-browser")
    assert client.get("/api/config").json()["maps_key"] == "AIza-browser"


def test_estimate_math():
    eta = location.estimate({"lat": 25.80, "lon": -80.20}, {"lat": 25.77, "lon": -80.19})
    assert eta["source"] == "estimate" and 4.0 <= eta["distance_km"] <= 5.5 and eta["minutes"] == 7
