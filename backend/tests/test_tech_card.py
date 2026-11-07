"""Feature 1: the technician card on the customer's tracking page. Builds trust in who is coming
and never opens a way around Rescue: first name only, no phone, no direct contact."""
from tests.test_pilot import add_license, job_id_by_code, make_request, make_tech


def assigned_job(staff, client, tech, service="electrical"):
    job = make_request(client, service=service)
    jid = job_id_by_code(staff, job["code"])
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert r.status_code == 200, r.text
    return jid, job["tracking_token"]


def finish(client, tech, jid):
    token = tech["link"].rsplit("/", 1)[1]
    for st in ("en_route", "arrived", "done"):
        assert client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": st}).status_code == 200


def test_card_shows_who_is_coming(staff, client):
    jose = make_tech(staff, "Jose Perez", trades=("electrical",), phone="305 234 5671")
    add_license(staff, jose["id"])
    jid, tracking = assigned_job(staff, client, jose)
    card = client.get(f"/api/track/{tracking}").json()["technician"]
    assert card == {"name": "Jose", "photo_url": None, "trade": "electrical", "license_verified": True,
                    "jobs_completed": 0, "rating": None, "reviews": [], "area": "Miami-Dade"}


def test_no_personal_contact_anywhere_on_the_client_side(staff, client):
    jose = make_tech(staff, "Jose Perez", trades=("electrical",), phone="305 234 5671")
    add_license(staff, jose["id"])
    jid, tracking = assigned_job(staff, client, jose)
    for st in ("en_route", "arrived", "done"):
        text = client.get(f"/api/track/{tracking}").text
        assert "2345671" not in text and "Perez" not in text and "access_token" not in text and "/t/" not in text
        client.post(f"/api/tech/{jose['link'].rsplit('/', 1)[1]}/jobs/{jid}/status", json={"status": st})


def test_customer_whatsapp_uses_first_name_and_no_tech_phone(staff, client):
    jose = make_tech(staff, "Jose Perez", trades=("electrical",), phone="305 234 5671")
    add_license(staff, jose["id"])
    jid, _ = assigned_job(staff, client, jose)
    msg = next(w for w in staff.get(f"/api/jobs/{jid}").json()["whatsapp"] if w["target"] == "customer")
    assert "Jose (" in msg["text"] and "Perez" not in msg["text"] and "2345671" not in msg["text"]


def test_jobs_completed_counts_only_their_finished_jobs(staff, client):
    ana = make_tech(staff, "Ana Castillo", trades=("water",), phone="305 234 5672")
    bea = make_tech(staff, "Bea Diaz", trades=("water",), phone="305 234 5673")
    for _ in range(2):
        jid, _ = assigned_job(staff, client, ana, service="water-damage")
        finish(client, ana, jid)
    jid_b, _ = assigned_job(staff, client, bea, service="water-damage")
    finish(client, bea, jid_b)
    _, tracking = assigned_job(staff, client, ana, service="water-damage")   # open: not counted
    card = client.get(f"/api/track/{tracking}").json()["technician"]
    assert card["jobs_completed"] == 2 and card["name"] == "Ana"


def test_license_badge_only_when_it_really_passes(staff, client):
    ana = make_tech(staff, "Ana Castillo", trades=("water",), phone="305 234 5672")
    _, tracking = assigned_job(staff, client, ana, service="water-damage")
    assert client.get(f"/api/track/{tracking}").json()["technician"]["license_verified"] is None   # no state license exists
    jose = make_tech(staff, "Jose Perez", trades=("electrical",), phone="305 234 5671")
    add_license(staff, jose["id"])
    jid, tracking = assigned_job(staff, client, jose)
    from app.db import SessionLocal
    from app.models import License
    with SessionLocal() as db:                     # e.g. the nightly DBPR check found it suspended
        lic = db.query(License).filter_by(technician_id=jose["id"]).one()
        lic.verified_at = None
        db.commit()
    assert client.get(f"/api/track/{tracking}").json()["technician"]["license_verified"] is False


def test_no_card_before_assignment(staff, client):
    job = make_request(client, service="water-damage")
    assert client.get(f"/api/track/{job['tracking_token']}").json()["technician"] is None
