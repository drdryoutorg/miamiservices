"""Automatic dispatch with manual override."""
from tests.test_pilot import add_license, job_id_by_code, make_request, make_tech


def auto(staff, on=True, max_open_jobs=None):
    body = {"on": on}
    if max_open_jobs:
        body["max_open_jobs"] = max_open_jobs
    r = staff.put("/api/dispatch/settings", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def tech(staff, name, trades=("water",), areas=("Miami-Dade",), phone=None):
    t = make_tech(staff, name, trades=trades, phone=phone or f"305 234 {5600 + len(name) * 7 % 400:04d}")
    staff.patch(f"/api/technicians/{t['id']}", json={"areas": list(areas)})
    return t


def job(client_or_staff, staff, service="water-damage", **extra):
    j = make_request(client_or_staff, service=service, **extra)
    return staff.get(f"/api/jobs/{job_id_by_code(staff, j['code'])}").json()


def token(t):
    return t["link"].rsplit("/", 1)[1]


def finish(client, t, job_id):
    for s in ("en_route", "arrived", "done"):
        assert client.post(f"/api/tech/{token(t)}/jobs/{job_id}/status", json={"status": s}).status_code == 200


def test_off_by_default(staff):
    tech(staff, "Ana")
    j = job(staff, staff)
    assert j["status"] == "new" and j["technician"] is None and j["dispatch_note"] is None
    assert staff.get("/api/dispatch/settings").json()["on"] is False


def test_new_request_is_assigned_automatically(staff, client):
    ana = tech(staff, "Ana")
    auto(staff)
    j = job(client, staff)
    assert j["status"] == "assigned" and j["technician"]["id"] == ana["id"] and j["auto_assigned"] is True
    ev = j["events"][-1]
    assert ev["actor"] == "Auto-dispatch" and "Auto-assigned to Ana: free now, covers Miami-Dade" in ev["detail"]


def test_phone_jobs_too(staff):
    tech(staff, "Ana")
    auto(staff)
    r = staff.post("/api/jobs", json={"name": "Phone Customer", "phone": "305 234 5671", "street": "123 SW 8th St",
                                      "zip_code": "33130", "service_code": "water-damage", "language": "en"})
    assert r.json()["status"] == "assigned" and r.json()["auto_assigned"] is True


def test_only_free_technicians_by_default_and_retry_when_one_finishes(staff, client):
    ana = tech(staff, "Ana")
    auto(staff)
    first = job(client, staff)
    second = job(client, staff)
    assert first["technician"]["id"] == ana["id"]
    assert second["status"] == "new" and second["dispatch_note"] == "Every Water mitigation technician in Miami-Dade is busy right now."
    finish(client, ana, first["id"])
    second = staff.get(f"/api/jobs/{second['id']}").json()
    assert second["status"] == "assigned" and second["technician"]["id"] == ana["id"] and second["dispatch_note"] is None


def test_open_job_limit_can_be_raised(staff, client):
    ana = tech(staff, "Ana")
    auto(staff, max_open_jobs=2)
    a, b, c = job(client, staff), job(client, staff), job(client, staff)
    assert [x["technician"]["id"] if x["technician"] else None for x in (a, b, c)] == [ana["id"], ana["id"], None]


def test_license_rule_applies(staff, client):
    carlos = tech(staff, "Carlos", trades=("electrical",))
    auto(staff)
    j = job(client, staff, service="electrical")
    assert j["status"] == "new" and "licensed and listed for Electrical" in j["dispatch_note"]
    add_license(staff, carlos["id"])                     # verified license: the waiting job is placed
    j = staff.get(f"/api/jobs/{j['id']}").json()
    assert j["status"] == "assigned" and j["technician"]["id"] == carlos["id"]


def test_trade_must_be_listed_no_assign_anyway(staff, client):
    tech(staff, "Pipe Only", trades=("plumbing",))       # would need "assign anyway" for water damage
    auto(staff)
    j = job(client, staff)
    assert j["status"] == "new" and "licensed and listed for Water mitigation" in j["dispatch_note"]


def test_county_must_match(staff, client):
    miami = tech(staff, "Miami Tech", areas=("Miami-Dade",))
    auto(staff)
    j = job(client, staff, zip_code="33602")             # Tampa
    assert j["status"] == "new" and j["dispatch_note"] == "No technician is set to cover Hillsborough."
    tampa = tech(staff, "Tampa Tech", areas=("Hillsborough",), phone="813 234 5678")
    j = staff.get(f"/api/jobs/{j['id']}").json()
    assert j["technician"]["id"] == tampa["id"] and j["technician"]["id"] != miami["id"]


def test_technician_without_areas_is_never_auto_assigned(staff, client):
    make_tech(staff, "No Areas", trades=("water",))
    auto(staff)
    assert job(client, staff)["dispatch_note"] == "No technician is set to cover Miami-Dade."
    assert "No Areas" in staff.get("/api/dispatch/settings").json()["technicians_without_area"]


def test_off_duty_switch_on_the_technicians_page(staff, client):
    ana = tech(staff, "Ana")
    auto(staff)
    assert client.post(f"/api/tech/{token(ana)}/availability", json={"available": False}).json() == {"available": False}
    j = job(client, staff)
    assert j["status"] == "new" and j["dispatch_note"] == "Every technician who covers Miami-Dade is off duty."
    client.post(f"/api/tech/{token(ana)}/availability", json={"available": True})
    assert staff.get(f"/api/jobs/{j['id']}").json()["technician"]["id"] == ana["id"]
    assert client.get(f"/api/tech/{token(ana)}").json()["technician"]["available"] is True


def test_manual_override_sticks(staff, client):
    ana = tech(staff, "Ana")
    auto(staff)
    j = job(client, staff)
    r = staff.post(f"/api/jobs/{j['id']}/unassign").json()
    assert r["status"] == "new" and r["auto_hold"] is True
    tech(staff, "Bea")                                   # someone free appears: the held job is left alone
    staff.put("/api/dispatch/settings", json={"on": True})
    assert staff.get(f"/api/jobs/{j['id']}").json()["technician"] is None
    r = staff.post(f"/api/jobs/{j['id']}/auto").json()   # "Let auto-assign pick"
    assert r["status"] == "assigned" and r["auto_hold"] is False and r["auto_assigned"] is True


def test_manual_assignment_is_not_marked_auto(staff, client):
    tech(staff, "Ana")
    bea = tech(staff, "Bea")
    j = job(staff, staff)                                # auto is off
    auto(staff)
    r = staff.post(f"/api/jobs/{j['id']}/assign", json={"technician_id": bea["id"]}).json()
    assert r["auto_assigned"] is False and r["auto_hold"] is True


def test_turning_it_on_places_waiting_jobs(staff, client):
    ana = tech(staff, "Ana")
    j = job(client, staff)
    assert j["status"] == "new"
    auto(staff)
    assert staff.get(f"/api/jobs/{j['id']}").json()["technician"]["id"] == ana["id"]


def test_spreads_work_fairly(staff, client):
    ana, bea = tech(staff, "Ana"), tech(staff, "Bea")
    auto(staff)
    j1, j2 = job(client, staff), job(client, staff)
    assert {j1["technician"]["id"], j2["technician"]["id"]} == {ana["id"], bea["id"]}
    first = ana if j1["technician"]["id"] == ana["id"] else bea
    second = bea if first is ana else ana
    finish(client, first, j1["id"])
    finish(client, second, j2["id"])
    j3 = job(client, staff)                              # both free: whoever waited longest gets it
    assert j3["technician"]["id"] == first["id"]


def test_outside_our_counties_needs_a_person(staff):
    tech(staff, "Ana")
    auto(staff)
    r = staff.post("/api/jobs", json={"name": "Palm Beach", "phone": "561 234 5678", "street": "100 Clematis St",
                                      "zip_code": "33401", "service_code": "water-damage", "language": "en"}).json()
    assert r["status"] == "new" and "isn't in a county we serve" in r["dispatch_note"]


def test_settings_validation_and_record(staff, coordinator):
    assert staff.put("/api/dispatch/settings", json={"max_open_jobs": 0}).status_code == 422
    assert coordinator.put("/api/dispatch/settings", json={"on": True}).status_code == 200
    from app.db import SessionLocal
    from app.models import AuditLog
    with SessionLocal() as db:
        assert db.query(AuditLog).filter_by(action="dispatch_settings").one().detail == "Turned auto-dispatch on."


def test_unknown_county_refused(staff):
    t = make_tech(staff, "X", trades=("water",))
    assert staff.patch(f"/api/technicians/{t['id']}", json={"areas": ["Orange"]}).status_code == 422
