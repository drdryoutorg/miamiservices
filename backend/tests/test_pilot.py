from datetime import timedelta
from io import BytesIO

from PIL import Image

from app.licensing import today_local

TODAY = today_local()  # licenses are judged on the Miami calendar date


def make_request(client, service="electrical", **extra):
    body = {
        "name": "Maria Lopez", "phone": "(305) 555-0142", "street": "123 SW 8th St", "unit": "", "zip_code": "33130",
        "service_code": service, "description": "Need a 220V line for a dryer", "language": "es", **extra,
    }
    r = client.post("/api/requests", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def job_id_by_code(staff, code):
    return next(j["id"] for j in staff.get("/api/jobs").json() if j["code"] == code)


def make_tech(staff, name="Carlos", trades=("electrical",), phone="305 555 0199"):
    r = staff.post("/api/technicians", json={"name": name, "phone": phone, "trades": list(trades)})
    assert r.status_code == 201, r.text
    return r.json()


TYPE_FOR = {"electrical": "EC", "plumbing": "CFC", "hvac": "CAC"}


def add_license(staff, tech_id, trade="electrical", expires=TODAY + timedelta(days=365), number="EC13001234",
                verify=True, license_type=None):
    """Add a license and, by default, verify it as the owner (as Ernesto would after checking DBPR)."""
    r = staff.post(f"/api/technicians/{tech_id}/licenses", json={
        "trade": trade, "license_type": license_type or TYPE_FOR[trade],
        "number": number, "expires_on": expires.isoformat(),
    })
    assert r.status_code == 201, r.text
    out = r.json()
    if verify:
        lic = next(item for item in out["licenses"] if item["number"] == number.upper())
        v = staff.post(f"/api/technicians/{tech_id}/licenses/{lic['id']}/verify", json={"confirmed": True})
        assert v.status_code == 200, v.text
        out = v.json()
    return out


# ---- 1. Customer request form ----

def test_request_form_creates_job_and_tracking(client):
    services = client.get("/api/services").json()
    assert {s["code"] for s in services} >= {"electrical", "ac-repair", "plumbing", "water-damage", "mold"}
    assert all(s["name_es"] for s in services)
    out = make_request(client)
    assert out["code"].startswith("MR-")
    track = client.get(f"/api/track/{out['tracking_token']}").json()
    assert track["status"] == "new" and track["technician"] is None and track["language"] == "es"


def test_request_validation_and_honeypot(client, staff):
    bad = client.post("/api/requests", json={"name": "A", "phone": "12", "street": "x", "zip_code": "1", "service_code": "nope", "description": "hi"})
    assert bad.status_code == 422
    unknown_service = client.post("/api/requests", json={
        "name": "A", "phone": "3055550100", "street": "1 Main St", "zip_code": "33130", "service_code": "nope", "description": "help",
    })
    assert unknown_service.status_code == 422
    make_request(client, website="spam.example")
    assert staff.get("/api/jobs").json() == []


def test_phone_is_normalized(client, staff):
    make_request(client)
    assert staff.get("/api/jobs").json()[0]["customer_phone"] == "+13055550142"


def test_request_rate_limit(client):
    for _ in range(6):
        make_request(client)
    r = client.post("/api/requests", json={
        "name": "A", "phone": "3055550100", "street": "1 Main St", "zip_code": "33130", "service_code": "mold", "description": "help",
    })
    assert r.status_code == 429


# ---- 2. Dispatch board ----

def test_board_requires_login(client):
    assert client.get("/api/jobs").status_code == 401
    assert client.post("/api/auth/login", json={"email": "ernesto@example.com", "password": "wrong"}).status_code == 401


def test_license_hard_block_no_license(staff):
    job = make_request(staff)
    tech = make_tech(staff)  # electrician by trade, but no license on record
    jid = job_id_by_code(staff, job["code"])
    detail = staff.get(f"/api/jobs/{jid}").json()
    cand = next(c for c in detail["candidates"] if c["id"] == tech["id"])
    assert cand["hard_block"] and "no Florida Electrical license" in cand["reason"]
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"], "allow_trade_mismatch": True})
    assert r.status_code == 409  # cannot be overridden
    detail = staff.get(f"/api/jobs/{jid}").json()
    assert detail["status"] == "new" and detail["technician"] is None
    assert any(e["kind"] == "blocked" for e in detail["events"])  # attempt is on record


def test_license_hard_block_expired_and_wrong_trade(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    expired = make_tech(staff, "Pedro")
    add_license(staff, expired["id"], expires=TODAY - timedelta(days=1), verify=False)
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": expired["id"]})
    assert r.status_code == 409 and "expired" in r.json()["detail"]
    plumber = make_tech(staff, "Luis", trades=("plumbing",))
    add_license(staff, plumber["id"], trade="plumbing", number="CFC1430000")
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": plumber["id"]})
    assert r.status_code == 409  # plumbing license doesn't cover electrical


def test_license_valid_today_is_allowed(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff)
    add_license(staff, tech["id"], expires=TODAY)
    assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 200


def test_assign_valid_license_and_whatsapp_links(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff)
    add_license(staff, tech["id"])
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["status"] == "assigned" and d["technician"]["name"] == "Carlos"
    customer = next(w for w in d["whatsapp"] if w["target"] == "customer")
    assert customer["link"].startswith("https://wa.me/13055550142?text=")
    assert "Hola Maria" in customer["text"]  # customer chose Spanish
    assert f"https://request.example.com/track/{job['tracking_token']}" in customer["text"]
    tech_msg = next(w for w in d["whatsapp"] if w["target"] == "technician")
    assert "https://app.example.com/t/" in tech_msg["text"]
    track = staff.get(f"/api/track/{job['tracking_token']}").json()
    assert track["status"] == "assigned" and track["technician"]["name"] == "Carlos"  # first name only
    assert "phone" not in track["technician"]


def test_unlicensed_trade_mismatch_needs_confirm(staff):
    job = make_request(staff, service="water-damage")
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff, "Ana", trades=("mold",))
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert r.status_code == 409
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"], "allow_trade_mismatch": True})
    assert r.status_code == 200


def test_cannot_change_service_to_unlicensed_trade_after_assigning(staff):
    job = make_request(staff, service="water-damage")
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff, "Ana", trades=("water",))
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    r = staff.patch(f"/api/jobs/{jid}", json={"service_code": "plumbing"})
    assert r.status_code == 409
    assert staff.get(f"/api/jobs/{jid}").json()["trade"] == "water"


def test_cannot_remove_or_expire_license_with_open_job(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff)
    lic = add_license(staff, tech["id"])["licenses"][0]
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert staff.delete(f"/api/technicians/{tech['id']}/licenses/{lic['id']}").status_code == 409
    r = staff.put(f"/api/technicians/{tech['id']}/licenses/{lic['id']}", json={
        "trade": "electrical", "license_type": "EC", "number": "EC13001234",
        "expires_on": (TODAY - timedelta(days=3)).isoformat(),
    })
    assert r.status_code == 409
    techs = staff.get("/api/technicians").json()["technicians"]
    assert len(techs[0]["licenses"]) == 1 and not techs[0]["licenses"][0]["expired"]
    assert staff.patch(f"/api/technicians/{tech['id']}", json={"active": False}).status_code == 409


def test_reopen_keeps_license_rule(staff):
    job = make_request(staff)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff)
    lic = add_license(staff, tech["id"])["licenses"][0]
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    staff.post(f"/api/jobs/{jid}/status", json={"status": "done"})
    assert staff.delete(f"/api/technicians/{tech['id']}/licenses/{lic['id']}").status_code == 200
    assert staff.post(f"/api/jobs/{jid}/status", json={"status": "en_route"}).status_code == 409


def test_status_board_flow_cancel_unassign_notes(staff):
    job = make_request(staff, service="water-damage")
    jid = job_id_by_code(staff, job["code"])
    assert staff.post(f"/api/jobs/{jid}/status", json={"status": "en_route"}).status_code == 409  # no tech
    tech = make_tech(staff, "Ana", trades=("water",))
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    d = staff.post(f"/api/jobs/{jid}/unassign").json()
    assert d["status"] == "new" and d["assigned_at"] is None
    d = staff.post(f"/api/jobs/{jid}/notes", json={"text": "Customer called again"}).json()
    assert d["events"][-1]["kind"] == "note"
    d = staff.post(f"/api/jobs/{jid}/status", json={"status": "cancelled", "reason": "Customer fixed it"}).json()
    assert d["status"] == "cancelled" and d["cancel_reason"] == "Customer fixed it"
    assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 409
    assert staff.get(f"/api/track/{job['tracking_token']}").json()["status"] == "cancelled"


def test_phone_job_and_search(staff):
    r = staff.post("/api/jobs", json={
        "name": "John Smith", "phone": "786-555-0101", "street": "50 Biscayne Blvd", "zip_code": "33132",
        "service_code": "ac-repair", "description": "AC dead", "language": "en", "dispatcher_notes": "Gate code 4411",
    })
    assert r.status_code == 201 and r.json()["source"] == "phone"
    assert len(staff.get("/api/jobs", params={"q": "biscayne"}).json()) == 1
    assert staff.get("/api/jobs", params={"q": "nothing-here"}).json() == []


# ---- 3. Technician view ----

def test_technician_view_flow(client, staff):
    job = make_request(client)
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff)
    add_license(staff, tech["id"])
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    token = tech["link"].rsplit("/", 1)[1]
    other = make_tech(staff, "Other", trades=("mold",))
    other_token = other["link"].rsplit("/", 1)[1]

    mine = client.get(f"/api/tech/{token}").json()
    assert len(mine["jobs"]) == 1
    j = mine["jobs"][0]
    assert j["customer_phone"] == "+13055550142" and j["next_status"] == "en_route"
    assert "maps.apple.com" in j["apple_maps_url"] and "google.com/maps" in j["google_maps_url"]
    assert client.get(f"/api/tech/{other_token}").json()["jobs"] == []
    assert client.post(f"/api/tech/{other_token}/jobs/{jid}/status", json={"status": "en_route"}).status_code == 404

    assert client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": "arrived"}).status_code == 409  # no skipping
    for step in ("en_route", "arrived", "done"):
        r = client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": step})
        assert r.status_code == 200, r.text
        assert client.get(f"/api/track/{job['tracking_token']}").json()["status"] == step
    assert client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": "done"}).status_code == 200  # double tap
    track = client.get(f"/api/track/{job['tracking_token']}").json()
    assert all(track[k] for k in ("assigned_at", "en_route_at", "arrived_at", "done_at"))


def test_regenerated_link_revokes_old(staff, client):
    tech = make_tech(staff)
    old = tech["link"].rsplit("/", 1)[1]
    new = staff.post(f"/api/technicians/{tech['id']}/link").json()["link"].rsplit("/", 1)[1]
    assert old != new
    assert client.get(f"/api/tech/{old}").status_code == 404
    assert client.get(f"/api/tech/{new}").status_code == 200


# ---- 4. Tracking page + photos ----

def test_photo_upload_shows_on_tracking(staff, client):
    job = make_request(client, service="water-damage")
    jid = job_id_by_code(staff, job["code"])
    tech = make_tech(staff, "Ana", trades=("water",))
    buf = BytesIO()
    Image.new("RGB", (1200, 900), (200, 40, 40)).save(buf, "PNG")
    r = staff.post(f"/api/technicians/{tech['id']}/photo", files={"file": ("me.png", buf.getvalue(), "image/png")})
    assert r.status_code == 200, r.text
    url = r.json()["photo_url"]
    img = Image.open(BytesIO(client.get(url).content))
    assert img.size == (512, 512)
    bad = staff.post(f"/api/technicians/{tech['id']}/photo", files={"file": ("x.png", b"not an image", "image/png")})
    assert bad.status_code == 422
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert client.get(f"/api/track/{job['tracking_token']}").json()["technician"]["photo_url"] == url
    assert client.get("/api/track/does-not-exist").status_code == 404
    assert client.get("/api/media/..%2F..%2Fetc%2Fpasswd").status_code == 404


# ---- Address checks ----

def test_address_verified_with_coordinates(client, staff):
    make_request(client, unit="Apt 4")
    job = staff.get("/api/jobs").json()[0]
    assert job["address_verified"] is True
    assert job["address"] == "123 SW 8th St, Apt 4, Miami, FL 33130"
    assert job["lat"] == 25.77 and job["lon"] == -80.19
    assert job["zip_code"] == "33130" and job["unit"] == "Apt 4"


def test_address_check_endpoint(client):
    ok = client.post("/api/address/check", json={"street": "123 SW 8th St", "zip_code": "33130"}).json()
    assert ok == {"zip_valid": True, "in_area": True, "zip": "33130", "verified": True, "strict": True,
                  "suggestion": "123 SW 8th St, Miami, FL 33130"}
    missing = client.post("/api/address/check", json={"street": "9 Nowhere Ln", "zip_code": "33130"}).json()
    assert missing["verified"] is False
    assert client.post("/api/address/check", json={"street": "1 A St", "zip_code": "3313"}).json()["zip_valid"] is False
    away = client.post("/api/address/check", json={"street": "100 Clematis St", "zip_code": "33401"}).json()
    assert away["zip_valid"] and away["in_area"] is False


def test_customer_outside_service_area_is_refused(client, staff):
    r = client.post("/api/requests", json={
        "name": "West Palm Beach", "phone": "5615550100", "street": "100 Clematis St", "zip_code": "33401",
        "service_code": "mold", "description": "mold in bathroom",
    })
    assert r.status_code == 422 and r.json()["detail"] == "out_of_area"
    assert staff.get("/api/jobs").json() == []


def test_unfound_address_refused_for_customers(client, staff):
    r = client.post("/api/requests", json={
        "name": "Maria", "phone": "3055550142", "street": "9 Nowhere Ln", "zip_code": "33130",
        "service_code": "mold", "description": "mold",
    })
    assert r.status_code == 422 and r.json()["detail"] == "address_not_found"
    assert staff.get("/api/jobs").json() == []


def test_unfound_address_allowed_when_not_strict(client, staff, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "address_strict", False)
    make_request(client, street="9 Nowhere Ln")
    job = staff.get("/api/jobs").json()[0]
    assert job["address_verified"] is False and "not found" in job["address_note"]
    d = staff.post(f"/api/jobs/{job['id']}/address-confirmed").json()
    assert d["address_verified"] is True and d["events"][-1]["kind"] == "address"


def test_lookup_outage_never_blocks_a_customer(client, staff, census):
    census.mode = "down"
    make_request(client)
    job = staff.get("/api/jobs").json()[0]
    assert job["address_verified"] is None and "couldn't be checked" in job["address_note"]
    assert job["address"] == "123 SW 8th St, FL 33130"


def test_zip_mismatch_is_noted(client, staff):
    make_request(client, street="1450 Brickell Bay Dr", zip_code="33130")
    job = staff.get("/api/jobs").json()[0]
    assert "this address is in 33131" in job["address_note"]
    assert job["address"].endswith("FL 33131")


def test_dispatcher_can_enter_out_of_area_but_it_is_flagged(staff):
    r = staff.post("/api/jobs", json={
        "name": "Palm Beach Client", "phone": "5615550100", "street": "100 Clematis St", "zip_code": "33401",
        "service_code": "mold", "description": "", "language": "en",
    })
    assert r.status_code == 201
    assert "outside the service area" in r.json()["address_note"]


def test_dispatcher_can_enter_unfound_address_flagged(staff):
    """A dispatcher on the phone with the customer may enter an address the lookup doesn't know."""
    r = staff.post("/api/jobs", json={"name": "New Build", "phone": "3055550177", "street": "9 Nowhere Ln",
                                      "zip_code": "33130", "service_code": "mold", "language": "en"})
    assert r.status_code == 201 and r.json()["address_verified"] is False


def test_editing_address_rechecks_it(client, staff):
    staff.post("/api/jobs", json={"name": "New Build", "phone": "3055550177", "street": "9 Nowhere Ln",
                                  "zip_code": "33130", "service_code": "mold", "language": "en"})
    jid = staff.get("/api/jobs").json()[0]["id"]
    d = staff.patch(f"/api/jobs/{jid}", json={"street": "123 SW 8th St"}).json()
    assert d["address_verified"] is True and d["street"] == "123 SW 8th St"
    assert staff.patch(f"/api/jobs/{jid}", json={"zip_code": "abc12"}).status_code == 422
