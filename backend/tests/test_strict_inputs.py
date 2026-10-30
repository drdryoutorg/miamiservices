"""Strict checks on what customers can send."""
import pytest

from tests.test_pilot import make_request


def send(client, **over):
    body = {"name": "Maria Lopez", "phone": "3055550142", "street": "123 SW 8th St", "unit": "",
            "zip_code": "33130", "service_code": "mold", "description": "mold in bathroom", "language": "en"}
    body.update(over)
    return client.post("/api/requests", json=body)


@pytest.mark.parametrize("phone", [
    "+923052544605",      # Pakistan
    "+52 55 1234 5678",   # Mexico
    "03052544605",        # local format from abroad
    "911 555 0142",       # 911 isn't an area code
    "123 555 0142",       # area codes don't start with 1
    "305 155 0142",       # exchanges don't start with 1
    "305 555 014",        # too short
])
def test_non_us_or_fake_phones_refused(client, phone):
    r = send(client, phone=phone)
    assert r.status_code == 422 and "real US phone number" in r.json()["detail"]


@pytest.mark.parametrize("phone", ["305-555-0142", "(305) 555-0142", "+1 305 555 0142", "1 786 555 0101"])
def test_us_phones_accepted(client, staff, phone):
    assert send(client, phone=phone).status_code == 201


def test_international_phones_when_turned_on(client, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "allow_international_phones", True)
    assert send(client, phone="+52 55 1234 5678").status_code == 201


@pytest.mark.parametrize("street", ["SW 8th St", "8th St", "12", "Brickell Ave 123"])
def test_street_must_start_with_number(client, street):
    r = send(client, street=street)
    assert r.status_code == 422 and "house or building number" in r.json()["detail"]
    assert client.post("/api/address/check", json={"street": street, "zip_code": "33130"}).status_code == 422


def test_street_variants_accepted(client, staff):
    assert send(client, street="1450-A Brickell Bay Dr", zip_code="33131").status_code == 201


def test_real_street_in_a_zip_we_dont_serve_is_refused(client, census, monkeypatch):
    """Customer typed a Miami ZIP, but the address the lookup found is outside the area."""
    real = census.get

    def elsewhere(url, params=None, timeout=None):
        resp = real(url, params=params, timeout=timeout)
        data = resp.json()
        for m in data["result"]["addressMatches"]:
            m["addressComponents"]["zip"] = "33401"
            m["addressComponents"]["city"] = "WEST PALM BEACH"
        import httpx
        return httpx.Response(200, json=data, request=resp.request)

    monkeypatch.setattr("app.address.httpx.get", elsewhere)
    check = client.post("/api/address/check", json={"street": "100 Clematis St", "zip_code": "33130"}).json()
    assert check["in_area"] is False and check["zip"] == "33401"
    r = send(client, street="100 Clematis St")
    assert r.status_code == 422 and r.json()["detail"] == "out_of_area"


def test_lookup_outage_still_never_blocks(client, staff, census):
    census.mode = "down"
    assert send(client).status_code == 201
    assert staff.get("/api/jobs").json()[0]["address_verified"] is None


def test_password_reset_logs_out_existing_sessions(staff):
    from app.db import SessionLocal
    from app.models import User
    from app.security import hash_password
    assert staff.get("/api/auth/me").status_code == 200
    with SessionLocal() as db:
        user = db.query(User).filter_by(email="ernesto@example.com").one()
        user.password_hash = hash_password("a-brand-new-password")
        db.commit()
    assert staff.get("/api/auth/me").status_code == 401


def test_blank_name_refused_by_server(client):
    """The form blocks it, but the server must too (found by the shared test runner, case F2)."""
    assert send(client, name="   ").status_code == 422


@pytest.mark.parametrize("phone", ["305 555 0100", "305-555-0142", "(786) 555-1212", "305 911 4567"])
def test_placeholder_and_undialable_numbers_refused(client, monkeypatch, phone):
    """With the test switch off (as in production), 555 numbers and N11 exchanges are refused."""
    from app.config import settings
    monkeypatch.setattr(settings, "allow_test_phones", False)
    r = send(client, phone=phone)
    assert r.status_code == 422 and "real US phone number" in r.json()["detail"]


def test_test_switch_only_opens_the_fictional_range(client, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "allow_test_phones", True)
    assert send(client, phone="305 555 0142").status_code == 201      # 555-01xx: fictional, allowed in tests
    assert send(client, phone="305 555 1212").status_code == 422      # other 555 numbers: still refused
