"""Deleting cancelled jobs and deactivated technicians: owner only, password required, and the
record of what was deleted survives in the audit trail."""
from tests.test_pilot import add_license, job_id_by_code, make_request, make_tech

OWNER_PW = "correct-horse-1"


def cancelled_job(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    staff.post(f"/api/jobs/{jid}/status", json={"status": "cancelled", "reason": "test"})
    return jid, job


def test_owner_deletes_cancelled_job_with_password(staff):
    jid, job = cancelled_job(staff)
    assert staff.request("DELETE", f"/api/jobs/{jid}", json={"password": "wrong"}).status_code == 403
    assert staff.get(f"/api/jobs/{jid}").status_code == 200  # still there
    assert staff.request("DELETE", f"/api/jobs/{jid}", json={"password": OWNER_PW}).status_code == 200
    assert staff.get(f"/api/jobs/{jid}").status_code == 404
    assert staff.get(f"/api/track/{job['tracking_token']}").status_code == 404
    from app.db import SessionLocal
    from app.models import AuditLog
    with SessionLocal() as db:
        entry = db.query(AuditLog).filter_by(action="job_deleted").one()
        assert job["code"] in entry.detail and entry.actor == "Ernesto"


def test_only_cancelled_jobs_can_be_deleted(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    r = staff.request("DELETE", f"/api/jobs/{jid}", json={"password": OWNER_PW})
    assert r.status_code == 409 and "Only cancelled" in r.json()["detail"]


def test_coordinator_cannot_delete(staff, coordinator):
    jid, _ = cancelled_job(staff)
    assert coordinator.request("DELETE", f"/api/jobs/{jid}", json={"password": "correct-horse-2"}).status_code == 403
    tech = make_tech(staff, "Gone", trades=("mold",))
    staff.patch(f"/api/technicians/{tech['id']}", json={"active": False})
    assert coordinator.request("DELETE", f"/api/technicians/{tech['id']}", json={"password": "correct-horse-2"}).status_code == 403


def test_technician_must_be_deactivated_first(staff):
    tech = make_tech(staff)
    r = staff.request("DELETE", f"/api/technicians/{tech['id']}", json={"password": OWNER_PW})
    assert r.status_code == 409 and "Deactivate" in r.json()["detail"]


def test_deleting_technician_keeps_their_name_on_past_jobs(staff):
    tech = make_tech(staff)
    add_license(staff, tech["id"])
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    staff.post(f"/api/jobs/{jid}/status", json={"status": "done"})
    staff.patch(f"/api/technicians/{tech['id']}", json={"active": False})
    assert staff.request("DELETE", f"/api/technicians/{tech['id']}", json={"password": "nope"}).status_code == 403
    assert staff.request("DELETE", f"/api/technicians/{tech['id']}", json={"password": OWNER_PW}).status_code == 200
    assert all(t["id"] != tech["id"] for t in staff.get("/api/technicians").json()["technicians"])
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["technician"]["name"] == "Carlos" and d["technician"]["removed"] is True
    assert staff.get(f"/api/track/{job['tracking_token']}").json()["technician"]["name"] == "Carlos"
    # The license number is free again (the license went with the technician).
    again = make_tech(staff, "New Carlos")
    add_license(staff, again["id"])


def test_wrong_passwords_are_rate_limited(staff):
    jid, _ = cancelled_job(staff)
    codes = [staff.request("DELETE", f"/api/jobs/{jid}", json={"password": f"x{i}"}).status_code for i in range(9)]
    assert codes[:8] == [403] * 8 and codes[8] == 429
