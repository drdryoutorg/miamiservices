import os
import tempfile

os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://mr:mr@localhost:5432/mr_test")
# The tests drop and recreate every table. Refuse to run against anything but a *_test database,
# so a forgotten -e DATABASE_URL=... can never wipe dev or production data.
_db_name = os.environ["DATABASE_URL"].rsplit("/", 1)[-1].split("?")[0]
if not _db_name.endswith("_test"):
    raise SystemExit(f"Refusing to run tests against database '{_db_name}': use a database whose name ends in _test.")
os.environ["UPLOAD_DIR"] = tempfile.mkdtemp()
os.environ["WHATSAPP_MODE"] = "manual"
os.environ["ALLOW_TEST_PHONES"] = "true"  # tests use fictional 555-01xx numbers only
os.environ["PUBLIC_BASE_URL"] = "https://request.example.com"
os.environ["STAFF_BASE_URL"] = "https://app.example.com"

import httpx  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import ratelimit  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import User  # noqa: E402
from app.security import hash_password  # noqa: E402


class FakeCensus:
    """Stands in for the US Census geocoder, returning its real JSON format.
    Streets containing 'Nowhere' aren't found; mode='down' simulates an outage."""

    mode = "up"

    def get(self, url, params=None, timeout=None):
        if self.mode == "down":
            raise httpx.ConnectTimeout("timed out")
        street = params["street"]
        matches = []
        if "nowhere" not in street.lower():
            real_zip = "33131" if "brickell" in street.lower() else params["zip"]
            matches = [{
                "matchedAddress": f"{street.upper()}, MIAMI, FL, {real_zip}",
                "coordinates": {"x": -80.19, "y": 25.77},
                "addressComponents": {"zip": real_zip, "city": "MIAMI", "state": "FL"},
            }]
        return httpx.Response(200, json={"result": {"input": {}, "addressMatches": matches}},
                              request=httpx.Request("GET", url))


@pytest.fixture(autouse=True)
def census(monkeypatch):
    fake = FakeCensus()
    monkeypatch.setattr("app.address.httpx.get", fake.get)
    return fake


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    ratelimit.reset()
    with SessionLocal() as db:
        db.add(User(name="Ernesto", email="ernesto@example.com", role="owner", password_hash=hash_password("correct-horse-1")))
        db.add(User(name="Coordinator", email="coord@example.com", role="dispatcher", password_hash=hash_password("correct-horse-2")))
        db.commit()
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def staff(client):
    r = client.post("/api/auth/login", json={"email": "ernesto@example.com", "password": "correct-horse-1"})
    assert r.status_code == 200, r.text
    return client


@pytest.fixture()
def coordinator(client):
    """A second, non-owner dispatcher with their own session."""
    with TestClient(app) as c:
        r = c.post("/api/auth/login", json={"email": "coord@example.com", "password": "correct-horse-2"})
        assert r.status_code == 200, r.text
        yield c
