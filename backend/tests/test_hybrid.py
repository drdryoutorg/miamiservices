"""Ernesto's licensing model: a technician is licensed for a trade through their own Florida
license OR a company license they work under. Either one has to be on DBPR, current, and verified
by the owner. Journeyman cards are recorded but don't unlock jobs on their own."""
from datetime import timedelta

from tests.test_dbpr import mirror, row  # noqa: F401  (pytest fixture)
from tests.test_pilot import TODAY, add_license, job_id_by_code, make_request, make_tech


def company_license(staff, **over):
    body = {"company_name": "Shama Construction", "trade": "plumbing", "license_type": "CFC",
            "number": "CFC1428765", "expires_on": (TODAY + timedelta(days=400)).isoformat()}
    body.update(over)
    return staff.post("/api/company-licenses", json=body)


def verify_company(staff, cl_id):
    r = staff.post(f"/api/company-licenses/{cl_id}/verify", json={"confirmed": True})
    assert r.status_code == 200, r.text
    return r.json()


def cover(staff, tech_id, cl_id):
    r = staff.post(f"/api/technicians/{tech_id}/coverage", json={"company_license_id": cl_id})
    assert r.status_code == 201, r.text
    return r.json()


def plumbing_job(staff):
    job = make_request(staff, service="plumbing")
    return job_id_by_code(staff, job["code"])


def test_company_license_covers_a_technician_once_verified(staff):
    homero = company_license(staff).json()
    ernesto = make_tech(staff, "Ernesto Ruiz", trades=("plumbing",))
    out = cover(staff, ernesto["id"], homero["id"])
    assert out["company_licenses"][0]["company_name"] == "Shama Construction"
    jid = plumbing_job(staff)
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": ernesto["id"]})
    assert r.status_code == 409 and "Shama Construction's Florida Plumbing license CFC1428765 hasn't been verified" in r.json()["detail"]
    verify_company(staff, homero["id"])
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": ernesto["id"]})
    assert r.status_code == 200
    cand = next(c for c in r.json()["candidates"] if c["id"] == ernesto["id"])
    assert "covered by Shama Construction's" in cand["reason"]


def test_one_company_license_covers_many_technicians(staff):
    cl = company_license(staff).json()
    verify_company(staff, cl["id"])
    a = make_tech(staff, "Tech A", trades=("plumbing",))
    b = make_tech(staff, "Tech B", trades=("plumbing",), phone="305 234 5679")
    cover(staff, a["id"], cl["id"])
    cover(staff, b["id"], cl["id"])
    listed = staff.get("/api/company-licenses").json()["company_licenses"][0]
    assert [t["name"] for t in listed["technicians"]] == ["Tech A", "Tech B"]
    for tech in (a, b):
        jid = plumbing_job(staff)
        assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 200


def test_company_license_rules_match_own_license_rules(staff, coordinator):
    assert company_license(staff, number="12345").status_code == 422                       # bad format
    assert company_license(staff, license_type="EC").status_code == 422                    # wrong class for trade
    assert company_license(staff, expires_on="2035-01-01").status_code == 422             # impossible expiry
    cl = company_license(staff).json()
    r = company_license(staff, company_name="Another Co")
    assert r.status_code == 409 and "already on file for Shama Construction" in r.json()["detail"]
    assert coordinator.post(f"/api/company-licenses/{cl['id']}/verify", json={"confirmed": True}).status_code == 403
    expired = company_license(staff, number="CFC1400001", expires_on=(TODAY - timedelta(days=3)).isoformat()).json()
    assert staff.post(f"/api/company-licenses/{expired['id']}/verify", json={"confirmed": True}).status_code == 409


def test_editing_a_company_license_unverifies_it_for_everyone_it_covers(staff):
    cl = company_license(staff).json()
    verify_company(staff, cl["id"])
    tech = make_tech(staff, "Covered", trades=("plumbing",))
    cover(staff, tech["id"], cl["id"])
    body = {"company_name": "Shama Construction", "trade": "plumbing", "license_type": "CFC",
            "number": "CFC1428765", "expires_on": (TODAY + timedelta(days=700)).isoformat()}
    out = staff.put(f"/api/company-licenses/{cl['id']}", json=body).json()
    assert out["verified"] is False
    jid = plumbing_job(staff)
    assert "hasn't been verified" in staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).json()["detail"]


def test_cannot_pull_coverage_out_from_under_an_open_job(staff):
    cl = company_license(staff).json()
    verify_company(staff, cl["id"])
    tech = make_tech(staff, "Busy", trades=("plumbing",))
    cover(staff, tech["id"], cl["id"])
    jid = plumbing_job(staff)
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert staff.delete(f"/api/technicians/{tech['id']}/coverage/{cl['id']}").status_code == 409
    assert staff.delete(f"/api/company-licenses/{cl['id']}").status_code == 409
    body = {"company_name": "Shama Construction", "trade": "plumbing", "license_type": "CFC",
            "number": "CFC1428765", "expires_on": (TODAY + timedelta(days=700)).isoformat()}
    assert staff.put(f"/api/company-licenses/{cl['id']}", json=body).status_code == 409
    assert staff.get("/api/company-licenses").json()["company_licenses"][0]["verified"] is True  # unchanged
    # After the job is done, the coverage can go.
    staff.post(f"/api/jobs/{jid}/status", json={"status": "done"})
    assert staff.delete(f"/api/technicians/{tech['id']}/coverage/{cl['id']}").status_code == 200


def test_own_license_and_company_coverage_mix(staff):
    tech = make_tech(staff, "Mixed", trades=("electrical", "plumbing"))
    add_license(staff, tech["id"])                         # own, verified electrical license
    cl = company_license(staff).json()
    verify_company(staff, cl["id"])
    cover(staff, tech["id"], cl["id"])                     # plumbing through the company
    for service in ("electrical", "plumbing"):
        job = make_request(staff, service=service)
        jid = job_id_by_code(staff, job["code"])
        assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 200


def test_journeyman_card_is_recorded_but_does_not_unlock_jobs(staff):
    tech = make_tech(staff, "Journeyman Only", trades=("plumbing",))
    card = {"county": "Miami-Dade", "trade": "plumbing", "number": "jp-12345", "expires_on": (TODAY + timedelta(days=300)).isoformat()}
    out = staff.post(f"/api/technicians/{tech['id']}/cards", json=card).json()
    assert out["cards"][0]["number"] == "JP-12345"
    assert staff.post(f"/api/technicians/{tech['id']}/cards", json=card).status_code == 409
    assert staff.post(f"/api/technicians/{tech['id']}/cards", json={**card, "number": "JP-9", "expires_on": "2040-01-01"}).status_code == 422
    jid = plumbing_job(staff)
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert r.status_code == 409 and "no Florida Plumbing license on record (their own or a company's)" in r.json()["detail"]
    card_id = out["cards"][0]["id"]
    assert staff.delete(f"/api/technicians/{tech['id']}/cards/{card_id}").json()["cards"] == []


def test_history_records_coverage_and_cards(staff):
    cl = company_license(staff).json()
    tech = make_tech(staff, "Logged", trades=("plumbing",))
    cover(staff, tech["id"], cl["id"])
    staff.post(f"/api/technicians/{tech['id']}/cards", json={"trade": "plumbing", "number": "JP-1", "expires_on": (TODAY + timedelta(days=30)).isoformat()})
    actions = [h["action"] for h in staff.get(f"/api/technicians/{tech['id']}/history").json()]
    assert "coverage_added" in actions and "card_added" in actions


def test_deleting_a_technician_keeps_the_company_license(staff):
    cl = company_license(staff).json()
    tech = make_tech(staff, "Leaving", trades=("plumbing",))
    cover(staff, tech["id"], cl["id"])
    staff.patch(f"/api/technicians/{tech['id']}", json={"active": False})
    assert staff.request("DELETE", f"/api/technicians/{tech['id']}", json={"password": "correct-horse-1"}).status_code == 200
    listed = staff.get("/api/company-licenses").json()["company_licenses"]
    assert len(listed) == 1 and listed[0]["technicians"] == []


# ---------- with Florida's data (the DBPR mirror) ----------

def test_company_license_must_exist_on_dbpr(staff, mirror):
    r = company_license(staff, number="CFC7000000")
    assert r.status_code == 422 and "DBPR has no license CFC7000000" in r.json()["detail"]
    ok = company_license(staff, number="CFC1428765").json()
    assert ok["state"]["name"] == "SMITH, JOHN A" and ok["state"]["status"] == "Current, Active"


def test_nightly_recheck_unverifies_a_suspended_company_license(staff, mirror):
    from app import dbpr
    from app.db import SessionLocal
    from app.models import AuditLog, DbprLicense
    cl = company_license(staff, number="CFC1428765").json()
    verify_company(staff, cl["id"])
    with SessionLocal() as db:
        db.get(DbprLicense, "CFC1428765").status_primary = "S"
        db.commit()
        changes = dbpr.recheck_all(db)
    assert any("Shama Construction's CFC1428765: no longer verified" in c for c in changes)
    assert staff.get("/api/company-licenses").json()["company_licenses"][0]["verified"] is False
    with SessionLocal() as db:
        assert db.query(AuditLog).filter_by(action="license_unverified").count() == 1
