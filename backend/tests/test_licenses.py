"""The tricks the license rule must stop."""
from datetime import timedelta

from tests.test_pilot import TODAY, add_license, job_id_by_code, make_request, make_tech


def lic_payload(**over):
    body = {"trade": "electrical", "license_type": "EC", "number": "EC13001234",
            "expires_on": (TODAY + timedelta(days=365)).isoformat()}
    body.update(over)
    return body


def test_unverified_license_blocks_until_owner_verifies(staff, coordinator):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff)
    lic = add_license(staff, tech["id"], verify=False)["licenses"][0]
    assert lic["verified"] is False
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert r.status_code == 409 and "hasn't been verified" in r.json()["detail"]
    # The coordinator can add licenses but can't vouch for them.
    assert coordinator.post(f"/api/technicians/{tech['id']}/licenses/{lic['id']}/verify", json={"confirmed": True}).status_code == 403
    assert staff.post(f"/api/technicians/{tech['id']}/licenses/{lic['id']}/verify", json={"confirmed": False}).status_code == 422
    v = staff.post(f"/api/technicians/{tech['id']}/licenses/{lic['id']}/verify", json={"confirmed": True}).json()
    assert v["licenses"][0]["verified"] and v["licenses"][0]["verified_by"] == "Ernesto"
    assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 200


def test_made_up_or_wrong_numbers_are_refused(staff):
    tech = make_tech(staff)
    url = f"/api/technicians/{tech['id']}/licenses"
    assert staff.post(url, json=lic_payload(number="12345")).status_code == 422            # not a license number
    assert staff.post(url, json=lic_payload(number="CFC1428765")).status_code == 422       # plumbing number, EC class
    assert staff.post(url, json=lic_payload(license_type="CFC")).status_code == 422        # plumbing class on electrical
    assert staff.post(url, json=lic_payload(number="EC12")).status_code == 422             # too short
    assert staff.post(url, json=lic_payload(license_type="XYZ")).status_code == 422
    ok = staff.post(url, json=lic_payload(number="ec-1300 1234"))                          # spacing/case tidied
    assert ok.status_code == 201 and ok.json()["licenses"][0]["number"] == "EC13001234"


def test_impossible_expiry_is_refused(staff):
    tech = make_tech(staff)
    r = staff.post(f"/api/technicians/{tech['id']}/licenses",
                   json=lic_payload(expires_on=(TODAY + timedelta(days=3650)).isoformat()))
    assert r.status_code == 422 and "every 2 years" in r.json()["detail"]


def test_same_license_on_two_technicians_is_refused(staff):
    carlos = make_tech(staff)
    copycat = make_tech(staff, "Copycat", phone="305 555 0188")
    add_license(staff, carlos["id"])
    r = staff.post(f"/api/technicians/{copycat['id']}/licenses", json=lic_payload())
    assert r.status_code == 409 and "already on record for Carlos" in r.json()["detail"]


def test_pushing_an_expired_date_forward_needs_verifying_again(staff):
    tech = make_tech(staff)
    lic = add_license(staff, tech["id"], expires=TODAY - timedelta(days=5), verify=False)["licenses"][0]
    # Expired licenses can't be verified...
    assert staff.post(f"/api/technicians/{tech['id']}/licenses/{lic['id']}/verify", json={"confirmed": True}).status_code == 409
    # ...and moving the date forward doesn't make it usable on its own.
    out = staff.put(f"/api/technicians/{tech['id']}/licenses/{lic['id']}", json=lic_payload()).json()
    assert out["licenses"][0]["verified"] is False
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert r.status_code == 409 and "hasn't been verified" in r.json()["detail"]


def test_editing_a_verified_license_unverifies_it_but_a_no_op_does_not(staff):
    tech = make_tech(staff)
    lic = add_license(staff, tech["id"])["licenses"][0]
    same = staff.put(f"/api/technicians/{tech['id']}/licenses/{lic['id']}", json=lic_payload()).json()
    assert same["licenses"][0]["verified"] is True
    moved = staff.put(f"/api/technicians/{tech['id']}/licenses/{lic['id']}",
                      json=lic_payload(expires_on=(TODAY + timedelta(days=700)).isoformat())).json()
    assert moved["licenses"][0]["verified"] is False


def test_cannot_unverify_a_license_an_open_job_depends_on(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff)
    lic = add_license(staff, tech["id"])["licenses"][0]
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    r = staff.put(f"/api/technicians/{tech['id']}/licenses/{lic['id']}",
                  json=lic_payload(expires_on=(TODAY + timedelta(days=700)).isoformat()))
    assert r.status_code == 409
    assert staff.get("/api/technicians").json()["technicians"][0]["licenses"][0]["verified"] is True


def test_history_records_who_did_what(staff, coordinator):
    tech = make_tech(staff)
    lic = coordinator.post(f"/api/technicians/{tech['id']}/licenses", json=lic_payload()).json()["licenses"][0]
    staff.post(f"/api/technicians/{tech['id']}/licenses/{lic['id']}/verify", json={"confirmed": True})
    coordinator.put(f"/api/technicians/{tech['id']}/licenses/{lic['id']}",
                    json=lic_payload(expires_on=(TODAY + timedelta(days=700)).isoformat()))
    coordinator.delete(f"/api/technicians/{tech['id']}/licenses/{lic['id']}")
    history = staff.get(f"/api/technicians/{tech['id']}/history").json()
    assert [(h["actor"], h["action"]) for h in reversed(history)] == [
        ("Ernesto", "tech_added"), ("Coordinator", "license_added"), ("Ernesto", "license_verified"),
        ("Coordinator", "license_changed"), ("Coordinator", "license_removed"),
    ]


def test_roles_are_reported(staff, coordinator):
    assert staff.get("/api/auth/me").json()["role"] == "owner"
    assert coordinator.get("/api/auth/me").json()["role"] == "dispatcher"
    assert staff.get("/api/technicians").json()["can_verify"] is True
    assert coordinator.get("/api/technicians").json()["can_verify"] is False


def test_old_badly_formatted_license_cannot_be_verified(staff):
    """A license typed in before the format rules (e.g. carried over by the upgrade) must be
    corrected before the owner can verify it."""
    from app.db import SessionLocal
    from app.models import License
    tech = make_tech(staff)
    with SessionLocal() as db:
        db.add(License(technician_id=tech["id"], trade="electrical", license_type="EC", number="12345",
                       expires_on=TODAY + timedelta(days=300)))
        db.commit()
    lic = staff.get("/api/technicians").json()["technicians"][0]["licenses"][0]
    r = staff.post(f"/api/technicians/{tech['id']}/licenses/{lic['id']}/verify", json={"confirmed": True})
    assert r.status_code == 422 and r.json()["detail"].startswith("Edit this license first")
