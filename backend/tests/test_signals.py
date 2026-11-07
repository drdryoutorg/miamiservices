"""Leakage signals (brief rule 7): owner-only flags with evidence, reviewed with a note."""
from datetime import timedelta

from tests.test_pilot import job_id_by_code, make_request, make_tech

PHONE = "(305) 210-4417"


def tech(staff, name="Jose Perez", phone="305 234 5671"):
    return make_tech(staff, name, trades=("water",), phone=phone)


def job_with(staff, client, t, steps=("en_route", "arrived", "done"), phone=PHONE):
    j = make_request(client, service="water-damage", phone=phone)
    jid = job_id_by_code(staff, j["code"])
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": t["id"]})
    token = t["link"].rsplit("/", 1)[1]
    for st in steps:
        assert client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": st}).status_code == 200
    return jid, j["code"]


def age_all(days):
    from app.db import SessionLocal
    from app.models import Job, utcnow
    with SessionLocal() as db:
        for j in db.query(Job).all():
            for col in ("created_at", "assigned_at", "en_route_at", "arrived_at", "done_at"):
                if getattr(j, col):
                    setattr(j, col, utcnow() - timedelta(days=days))
        db.commit()


def test_repeat_client_who_went_quiet(staff, client):
    jose = tech(staff)
    _, c1 = job_with(staff, client, jose)
    _, c2 = job_with(staff, client, jose)
    assert staff.get("/api/signals").json()["repeat_quiet"] == []          # recent: not quiet yet
    age_all(70)
    rows = staff.get("/api/signals").json()["repeat_quiet"]
    assert len(rows) == 1
    r = rows[0]
    assert (r["customer_name"], r["technician_name"], r["jobs_together"], r["days_quiet"]) == ("Maria Lopez", "Jose Perez", 2, 70)
    assert r["jobs"] == [c1, c2] and r["reviewed"] is None


def test_not_flagged_when_they_keep_using_rescue_or_had_one_job(staff, client):
    jose = tech(staff)
    job_with(staff, client, jose)
    age_all(70)
    assert staff.get("/api/signals").json()["repeat_quiet"] == []          # only one job together
    job_with(staff, client, jose)
    age_all(70)
    make_request(client, service="water-damage", phone=PHONE)              # a new request: still with Rescue
    assert staff.get("/api/signals").json()["repeat_quiet"] == []


def test_not_flagged_when_the_last_job_was_another_technician(staff, client):
    jose, ana = tech(staff), tech(staff, "Ana Castillo", "305 234 5672")
    job_with(staff, client, jose)
    job_with(staff, client, jose)
    job_with(staff, client, ana)
    age_all(70)
    from app.db import SessionLocal
    from app.models import Job, utcnow
    with SessionLocal() as db:                                              # make Ana's the most recent
        last = db.query(Job).filter(Job.technician_name == "Ana Castillo").one()
        last.done_at = utcnow() - timedelta(days=65)
        db.commit()
    assert staff.get("/api/signals").json()["repeat_quiet"] == []


def test_cancelled_after_the_technician_arrived(staff, client):
    jose = tech(staff)
    jid, code = job_with(staff, client, jose, steps=("en_route", "arrived"))
    jid2, _ = job_with(staff, client, jose, steps=("en_route",), phone="305 210 4418")
    staff.post(f"/api/jobs/{jid}/status", json={"status": "cancelled", "reason": "Customer changed their mind"})
    staff.post(f"/api/jobs/{jid2}/status", json={"status": "cancelled", "reason": "Not needed"})   # never arrived
    rows = staff.get("/api/signals").json()["cancelled_after_arrival"]
    assert [r["code"] for r in rows] == [code]
    r = rows[0]
    assert r["technician_name"] == "Jose Perez" and r["reason"] == "Customer changed their mind"
    assert r["cancelled_by"] == "Ernesto" and r["minutes_on_site"] == 0 and r["arrived_at"]


def test_done_then_reopened_and_cancelled_is_flagged(staff, client):
    jose = tech(staff)
    jid, code = job_with(staff, client, jose)
    staff.post(f"/api/jobs/{jid}/status", json={"status": "assigned"})
    staff.post(f"/api/jobs/{jid}/status", json={"status": "cancelled", "reason": "dup"})
    assert [r["code"] for r in staff.get("/api/signals").json()["cancelled_after_arrival"]] == [code]


def test_review_quiets_a_signal_until_something_new_happens(staff, client):
    jose = tech(staff)
    jid, code = job_with(staff, client, jose, steps=("en_route", "arrived"))
    staff.post(f"/api/jobs/{jid}/status", json={"status": "cancelled", "reason": "x"})
    sig = staff.get("/api/signals").json()
    assert sig["open"] == 1 and staff.get("/api/signals/count").json() == {"open": 1}
    key = sig["cancelled_after_arrival"][0]["key"]
    out = staff.post("/api/signals/review", json={"kind": "cancelled_after_arrival", "key": key, "note": "Called both: false alarm"}).json()
    assert out["open"] == 0 and out["cancelled_after_arrival"][0]["reviewed"]["note"] == "Called both: false alarm"
    assert staff.post("/api/signals/review", json={"kind": "cancelled_after_arrival", "key": "999"}).status_code == 404
    # repeat-quiet: reviewing it, then a new job together and quiet again brings it back
    job_with(staff, client, jose, phone="305 210 4419")
    job_with(staff, client, jose, phone="305 210 4419")
    age_all(70)
    q = staff.get("/api/signals").json()["repeat_quiet"][0]
    staff.post("/api/signals/review", json={"kind": "repeat_quiet", "key": q["key"]})
    assert staff.get("/api/signals").json()["repeat_quiet"][0]["reviewed"] is not None
    job_with(staff, client, jose, phone="305 210 4419")
    age_all(70)
    again = staff.get("/api/signals").json()["repeat_quiet"]
    assert again[0]["jobs_together"] == 3 and again[0]["reviewed"] is None


def test_owner_only(staff, coordinator):
    assert coordinator.get("/api/signals").status_code == 403
    assert coordinator.get("/api/signals/count").status_code == 403
    assert coordinator.post("/api/signals/review", json={"kind": "repeat_quiet", "key": "x"}).status_code == 403
