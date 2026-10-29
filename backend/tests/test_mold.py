"""Mold remediation is a licensed trade: Florida's Mold Remediator license (MRSR), the
technician's own or a company's, checked against DBPR's mold file and verified by the owner."""
from datetime import timedelta

from tests.test_dbpr import mirror, row  # noqa: F401  (pytest fixture)
from tests.test_pilot import TODAY, job_id_by_code, make_request, make_tech

FAR = (TODAY + timedelta(days=400)).isoformat()


def add_mold_license(staff, tech_id, number="MRSR1342", **over):
    body = {"trade": "mold", "license_type": "MRSR", "number": number, "expires_on": FAR, **over}
    return staff.post(f"/api/technicians/{tech_id}/licenses", json=body)


def verify(staff, tech_id, lic_id):
    r = staff.post(f"/api/technicians/{tech_id}/licenses/{lic_id}/verify", json={"confirmed": True})
    assert r.status_code == 200, r.text


def mold_job(staff):
    return job_id_by_code(staff, make_request(staff, service="mold")["code"])


def test_mold_job_needs_a_verified_remediator_license(staff):
    tech = make_tech(staff, "Mold Tech", trades=("mold",))
    jid = mold_job(staff)
    r = staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    assert r.status_code == 409 and "no Florida Mold mitigation license on record" in r.json()["detail"]
    lic = add_mold_license(staff, tech["id"]).json()["licenses"][0]
    assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 409  # not verified
    verify(staff, tech["id"], lic["id"])
    assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 200


def test_mold_numbers_are_short_and_lose_leading_zeros(staff):
    tech = make_tech(staff, "Mold Tech", trades=("mold",))
    assert add_mold_license(staff, tech["id"], number="MRSR4").status_code == 201
    other = make_tech(staff, "Other", trades=("mold",), phone="305 234 5679")
    out = add_mold_license(staff, other["id"], number="mrsr 0000017").json()
    assert out["licenses"][0]["number"] == "MRSR17"  # as DBPR lists it
    for bad in ("MRSR", "MRSR0", "MRSR123456", "MRSRA1234", "MR1234"):
        r = add_mold_license(staff, other["id"], number=bad)
        assert r.status_code == 422 and "look like MRSR1234" in r.json()["detail"], bad


def test_assessor_license_does_not_count_for_remediation(staff):
    tech = make_tech(staff, "Assessor", trades=("mold",))
    r = add_mold_license(staff, tech["id"], license_type="MRSA", number="MRSA4")
    assert r.status_code == 422 and "MRSR (Mold Remediator)" in r.json()["detail"]


def test_company_mold_license_covers_technicians(staff):
    cl = staff.post("/api/company-licenses", json={"company_name": "Dry Homes LLC", "trade": "mold", "license_type": "MRSR",
                                                   "number": "MRSR2210", "expires_on": FAR}).json()
    staff.post(f"/api/company-licenses/{cl['id']}/verify", json={"confirmed": True})
    tech = make_tech(staff, "Covered Mold Tech", trades=("mold",))
    staff.post(f"/api/technicians/{tech['id']}/coverage", json={"company_license_id": cl["id"]})
    assert staff.post(f"/api/jobs/{mold_job(staff)}/assign", json={"technician_id": tech["id"]}).status_code == 200


def test_water_mitigation_still_needs_no_license(staff):
    tech = make_tech(staff, "Water Tech", trades=("water",))
    jid = job_id_by_code(staff, make_request(staff, service="water-damage")["code"])
    assert staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]}).status_code == 200


def test_no_journeyman_cards_for_mold(staff):
    tech = make_tech(staff, "Mold Tech", trades=("mold",))
    r = staff.post(f"/api/technicians/{tech['id']}/cards", json={"trade": "mold", "number": "X-123", "expires_on": FAR})
    assert r.status_code == 422


# ---------- DBPR's mold file ----------

def test_mold_license_checked_against_dbpr(staff, mirror):
    from app.db import SessionLocal
    with SessionLocal() as db:
        db.add(row("MRSR4", "MRSR"))
        db.commit()
    tech = make_tech(staff, "Mold Tech", trades=("mold",))
    assert add_mold_license(staff, tech["id"], number="MRSR4").status_code == 201
    r = add_mold_license(staff, tech["id"], number="MRSR9999")
    assert r.status_code == 422 and "DBPR has no license MRSR9999" in r.json()["detail"]


def test_reading_the_state_mold_file(tmp_path):
    """Real layout from lic07mold.csv: 22 fields, short numbers; assessors and other classes skipped."""
    from app.dbpr import read_rows
    lines = [
        '"07","MRSA","LAPOTAIRE, JOHN P","","","5286  MICHIGAN AVE","","","SANFORD","FL","32771","69","0000004","C","A","07/22/2010","07/22/2010","07/31/2028","","","MRSA4","CE Exempt"',
        '"07","MRSR","GARCIA, ANA M","DRY HOMES LLC","","100 NW 1ST ST","","","MIAMI","FL","33128","23","0001342","C","A","01/10/2015","01/10/2015","07/31/2028","","","MRSR1342",""',
        '"07","CRS1","SOMEONE, X","","","1 MAIN ST","","","MIAMI","FL","33128","23","0000099","C","","01/10/2015","01/10/2015","07/31/2028","","","CRS199",""',
    ]
    f = tmp_path / "lic07mold.csv"
    f.write_text("\n".join(lines) + "\n", encoding="latin-1")
    rows = read_rows(f)
    assert [(r["number"], r["class_code"], r["dba_name"]) for r in rows] == [("MRSR1342", "MRSR", "DRY HOMES LLC")]
    assert rows[0]["status_primary"] == "C" and rows[0]["status_secondary"] == "A"
    assert rows[0]["expires_on"].isoformat() == "2028-07-31"


def test_sync_downloads_the_mold_file():
    from app.dbpr import FILES
    assert "lic07mold.csv" in FILES
