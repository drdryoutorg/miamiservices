"""Feature 4: favorite technician, a preference inside dispatch, never a contact path."""
from tests.test_pilot import job_id_by_code, make_request, make_tech

PHONE = "(305) 210-4417"


def tech(staff, name, phone):
    t = make_tech(staff, name, trades=("water",), phone=phone)
    staff.patch(f"/api/technicians/{t['id']}", json={"areas": ["Miami-Dade"]})
    return t


def request(client, staff, favorite_first=False, phone=PHONE):
    job = make_request(client, service="water-damage", phone=phone, favorite_first=favorite_first)
    return job_id_by_code(staff, job["code"]), job["tracking_token"]


def finish(client, t, jid):
    token = t["link"].rsplit("/", 1)[1]
    for st in ("en_route", "arrived", "done"):
        assert client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": st}).status_code == 200


def done_with(staff, client, t, phone=PHONE):
    jid, tracking = request(client, staff, phone=phone)
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": t["id"]})
    finish(client, t, jid)
    return jid, tracking


def test_save_only_after_the_job_is_done(staff, client):
    jose = tech(staff, "Jose Perez", "305 234 5671")
    jid, tracking = request(client, staff)
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": jose["id"]})
    r = client.post(f"/api/track/{tracking}/favorite")
    assert r.status_code == 409 and "once your job is done" in r.json()["detail"]
    finish(client, jose, jid)
    assert client.get(f"/api/track/{tracking}").json()["favorite"]["can_save"] is True
    fav = client.post(f"/api/track/{tracking}/favorite").json()
    assert fav["is_favorite"] is True
    assert "saved Jose Perez as their favorite" in staff.get(f"/api/jobs/{jid}").json()["events"][-1]["detail"]


def test_favorite_goes_first_even_when_someone_else_would_be_picked(staff, client):
    ana = tech(staff, "Ana Castillo", "305 234 5672")          # alphabetically first, never assigned: auto would pick her
    jose = tech(staff, "Jose Perez", "305 234 5671")
    _, tracking = done_with(staff, client, jose)
    client.post(f"/api/track/{tracking}/favorite")
    staff.put("/api/dispatch/settings", json={"on": True})
    jid, tracking2 = request(client, staff, favorite_first=True)
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["technician"]["id"] == jose["id"] and d["favorite"]["name"] == "Jose Perez"
    assert any("Auto-assigned to the customer's favorite, Jose Perez" in e["detail"] for e in d["events"])
    t = client.get(f"/api/track/{tracking2}").json()["favorite"]
    assert t["requested"] == "Jose" and t["outcome"] == "assigned"
    assert ana["id"] != jose["id"]


def test_busy_favorite_means_another_verified_technician_and_the_client_is_told(staff, client):
    jose = tech(staff, "Jose Perez", "305 234 5671")
    ana = tech(staff, "Ana Castillo", "305 234 5672")
    _, tracking = done_with(staff, client, jose)
    client.post(f"/api/track/{tracking}/favorite")
    busy_jid, _ = request(client, staff, phone="305 234 5699")
    staff.post(f"/api/jobs/{busy_jid}/assign", json={"technician_id": jose["id"]})   # Jose is now on another job
    staff.put("/api/dispatch/settings", json={"on": True})
    jid, tracking2 = request(client, staff, favorite_first=True)
    d = staff.get(f"/api/jobs/{jid}").json()
    assert d["technician"]["id"] == ana["id"]
    assert any("The customer's favorite, Jose Perez, is busy on another job, so another verified technician was assigned." == e["detail"]
               for e in d["events"])
    assert client.get(f"/api/track/{tracking2}").json()["favorite"]["outcome"] == "other"


def test_off_duty_or_unlicensed_favorite_is_skipped(staff, client):
    jose = tech(staff, "Jose Perez", "305 234 5671")
    tech(staff, "Ana Castillo", "305 234 5672")
    _, tracking = done_with(staff, client, jose)
    client.post(f"/api/track/{tracking}/favorite")
    client.post(f"/api/tech/{jose['link'].rsplit('/', 1)[1]}/availability", json={"available": False})
    staff.put("/api/dispatch/settings", json={"on": True})
    jid, _ = request(client, staff, favorite_first=True)
    events = [e["detail"] for e in staff.get(f"/api/jobs/{jid}").json()["events"]]
    assert any("Jose Perez, is off duty" in e for e in events)


def test_someone_elses_phone_gets_no_favorite(staff, client):
    jose = tech(staff, "Jose Perez", "305 234 5671")
    _, tracking = done_with(staff, client, jose)
    client.post(f"/api/track/{tracking}/favorite")
    jid, tracking2 = request(client, staff, favorite_first=True, phone="305 234 5698")
    assert staff.get(f"/api/jobs/{jid}").json()["favorite"] is None
    assert client.get(f"/api/track/{tracking2}").json()["favorite"]["requested"] is None


def test_manual_dispatch_shows_the_favorite_first(staff, client):
    tech(staff, "Ana Castillo", "305 234 5672")
    jose = tech(staff, "Jose Perez", "305 234 5671")
    _, tracking = done_with(staff, client, jose)
    client.post(f"/api/track/{tracking}/favorite")
    jid, _ = request(client, staff, favorite_first=True)            # auto-dispatch is off
    cands = staff.get(f"/api/jobs/{jid}").json()["candidates"]
    assert cands[0]["id"] == jose["id"] and cands[0]["favorite"] is True and cands[1]["favorite"] is False


def test_one_favorite_per_customer_and_it_can_be_removed(staff, client):
    jose = tech(staff, "Jose Perez", "305 234 5671")
    ana = tech(staff, "Ana Castillo", "305 234 5672")
    _, t1 = done_with(staff, client, jose)
    _, t2 = done_with(staff, client, ana)
    client.post(f"/api/track/{t1}/favorite")
    client.post(f"/api/track/{t2}/favorite")                         # replaces Jose
    assert client.get(f"/api/track/{t1}").json()["favorite"]["is_favorite"] is False
    assert client.get(f"/api/track/{t2}").json()["favorite"]["is_favorite"] is True
    assert client.delete(f"/api/track/{t2}/favorite").json()["is_favorite"] is False


def test_counts_for_the_technician_and_the_office(staff, client):
    jose = tech(staff, "Jose Perez", "305 234 5671")
    for phone in ("305 210 4417", "305 210 4418"):
        _, tracking = done_with(staff, client, jose, phone=phone)
        client.post(f"/api/track/{tracking}/favorite")
    assert client.get(f"/api/tech/{jose['link'].rsplit('/', 1)[1]}").json()["favorites"] == 2
    row = next(t for t in staff.get("/api/technicians").json()["technicians"] if t["id"] == jose["id"])
    assert row["favorites"] == 2


def test_phone_jobs_can_ask_for_the_favorite(staff, client):
    jose = tech(staff, "Jose Perez", "305 234 5671")
    _, tracking = done_with(staff, client, jose)
    client.post(f"/api/track/{tracking}/favorite")
    assert staff.get("/api/favorites/lookup", params={"phone": "305-210-4417"}).json()["favorite"]["name"] == "Jose Perez"
    assert staff.get("/api/favorites/lookup", params={"phone": "305 234 5698"}).json()["favorite"] is None
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as anonymous:                              # staff only
        assert anonymous.get("/api/favorites/lookup", params={"phone": "305-210-4417"}).status_code == 401
    r = staff.post("/api/jobs", json={"name": "Maria", "phone": PHONE, "street": "123 SW 8th St", "zip_code": "33130",
                                      "service_code": "water-damage", "language": "en", "favorite_first": True}).json()
    assert r["favorite"]["name"] == "Jose Perez"


def test_saving_a_favorite_opens_no_contact_path(staff, client):
    jose = tech(staff, "Jose Perez", "305 234 5671")
    _, tracking = done_with(staff, client, jose)
    client.post(f"/api/track/{tracking}/favorite")
    _, tracking2 = request(client, staff, favorite_first=True)
    for t in (tracking, tracking2):
        text = client.get(f"/api/track/{t}").text
        assert "2345671" not in text and "Perez" not in text
