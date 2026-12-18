"""One-time setup codes for the phone app.

Technicians have no account: their private link is their credential, and an app downloaded from a
store can't carry anyone's link. So the dispatcher reads out a short code, the technician types it
once, and the app keeps the token it gets back.

The condition Ernesto set when he chose this design was that he keeps the power he has today: one
click kills a lost phone's access. Most of what follows is about that holding.
"""
from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select

from app import pairing
from app.main import app
from app.db import SessionLocal
from app.models import AuditLog, Technician, utcnow
from tests.test_pilot import make_tech


def issue(staff, tech_id):
    r = staff.post(f"/api/technicians/{tech_id}/pairing-code")
    assert r.status_code == 200, r.text
    return r.json()


def redeem(client, code):
    return client.post("/api/tech/pair", json={"code": code})


def token_of(staff, tech_id):
    """The technician's current private token, as the dispatcher panel shows it."""
    r = staff.get("/api/technicians")
    assert r.status_code == 200, r.text
    tech = next(t for t in r.json()["technicians"] if t["id"] == tech_id)
    return tech["link"].rsplit("/", 1)[1]


def expire(tech_id):
    """Wind a code back past its expiry, rather than making the test wait fifteen minutes."""
    with SessionLocal() as db:
        tech = db.get(Technician, tech_id)
        tech.pairing_expires_at = utcnow() - timedelta(seconds=1)
        db.commit()


def test_a_code_sets_the_app_up_and_the_token_works(staff, client):
    tech = make_tech(staff, "Ana Castillo")
    issued = issue(staff, tech["id"])

    r = redeem(client, issued["code"])
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Ana Castillo"
    token = r.json()["token"]

    # The app now holds exactly what the private link holds: the technician's own jobs page.
    assert token == token_of(staff, tech["id"])
    assert client.get(f"/api/tech/{token}").status_code == 200


def test_the_code_is_shown_in_a_readable_shape_and_says_when_it_dies(staff):
    tech = make_tech(staff)
    issued = issue(staff, tech["id"])
    code = issued["code"]
    assert len(code) == 9 and code[4] == "-", code      # ABCD-EFGH, for reading down a phone line
    assert issued["minutes"] == 15 and issued["expires_at"]
    # Nothing that can be misread as something else.
    assert not set(code.replace("-", "")) & set("01OIL")


def test_a_code_works_once(staff, client):
    tech = make_tech(staff)
    code = issue(staff, tech["id"])["code"]
    assert redeem(client, code).status_code == 200
    second = redeem(client, code)
    assert second.status_code == 404
    assert "expired" in second.json()["detail"]


def test_an_expired_code_is_refused(staff, client):
    tech = make_tech(staff)
    code = issue(staff, tech["id"])["code"]
    expire(tech["id"])
    assert redeem(client, code).status_code == 404


def test_issuing_a_second_code_kills_the_first(staff, client):
    """A dispatcher reissues because the first code went astray. It must not still work."""
    tech = make_tech(staff)
    first = issue(staff, tech["id"])["code"]
    second = issue(staff, tech["id"])["code"]
    assert first != second
    assert redeem(client, first).status_code == 404
    assert redeem(client, second).status_code == 200


def test_one_click_cuts_a_paired_phone_off(staff, client):
    """Ernesto's condition: a lost phone or someone leaving, killed from his side in one click."""
    tech = make_tech(staff)
    token = redeem(client, issue(staff, tech["id"])["code"]).json()["token"]
    assert client.get(f"/api/tech/{token}").status_code == 200

    assert staff.post(f"/api/technicians/{tech['id']}/link").status_code == 200

    # The phone still holds the old token, and it is worth nothing.
    gone = client.get(f"/api/tech/{token}")
    assert gone.status_code == 404
    assert "no longer active" in gone.json()["detail"]


def test_revoking_also_drops_a_code_still_in_the_air(staff, client):
    """Revoking must not be undoable by a code someone wrote down a minute earlier."""
    tech = make_tech(staff)
    code = issue(staff, tech["id"])["code"]
    staff.post(f"/api/technicians/{tech['id']}/link")
    assert redeem(client, code).status_code == 404


def test_a_deactivated_technician_cannot_pair(staff, client):
    tech = make_tech(staff)
    code = issue(staff, tech["id"])["code"]
    assert staff.patch(f"/api/technicians/{tech['id']}", json={"active": False}).status_code == 200
    assert redeem(client, code).status_code == 404


def test_what_the_technician_typed_is_accepted_loosely(staff, client):
    """Read aloud and typed on a phone keyboard: case, spaces and dashes shouldn't matter."""
    tech = make_tech(staff)
    code = issue(staff, tech["id"])["code"]          # ABCD-EFGH
    messy = f" {code.replace('-', ' ').lower()} "
    r = redeem(client, messy)
    assert r.status_code == 200, r.text


def test_a_wrong_code_tells_an_attacker_nothing(staff, client):
    tech = make_tech(staff)
    real = issue(staff, tech["id"])["code"]
    wrong = redeem(client, "ZZZZ-ZZZZ")
    expired_one = redeem(client, real)
    assert expired_one.status_code == 200          # the real one still works
    expire(tech["id"])
    issue(staff, tech["id"])
    stale = redeem(client, real)
    # Unknown and spent read identically: same status, same words.
    assert wrong.status_code == stale.status_code == 404
    assert wrong.json()["detail"] == stale.json()["detail"]


def test_guessing_is_rate_limited(staff, client):
    """The code is short because someone reads it out, so the limit is what stops guessing."""
    make_tech(staff)
    seen = [redeem(client, "ZZZZ-ZZZ2").status_code for _ in range(12)]
    assert seen[0] == 404
    assert 429 in seen, seen
    assert seen.count(404) <= 10, seen


def test_only_a_signed_in_dispatcher_can_issue_a_code(staff):
    tech = make_tech(staff)
    with TestClient(app) as stranger:    # `client` is the same object the staff fixture logged in
        assert stranger.post(f"/api/technicians/{tech['id']}/pairing-code").status_code == 401


def test_issuing_a_code_is_written_down(staff):
    """Who handed out access, and when, is the sort of thing you want afterwards."""
    tech = make_tech(staff)
    issue(staff, tech["id"])
    with SessionLocal() as db:
        entry = db.scalars(select(AuditLog).where(AuditLog.action == "pairing")).all()
    assert len(entry) == 1
    assert entry[0].technician_id == tech["id"] and entry[0].actor == "Ernesto"


def test_codes_never_collide_between_technicians(staff):
    codes = {issue(staff, make_tech(staff, f"Tech {i}", phone=f"305 555 01{i:02d}")["id"])["code"]
             for i in range(12)}
    assert len(codes) == 12


def test_normalize_keeps_only_real_code_characters():
    assert pairing.normalize(" abcd-efgh ") == "ABCDEFGH"
    assert pairing.normalize("ab!cd efg2") == "ABCDEFG2"
    assert pairing.normalize("") == ""
    assert pairing.normalize(None) == ""
