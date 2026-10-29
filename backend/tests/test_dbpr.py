"""The DBPR check: a license has to exist on the state's own record, in the right class,
Current and Active, and it is the state's expiry date that gets stored."""

from datetime import date, timedelta

import pytest

from app import dbpr
from app.db import SessionLocal
from app.models import DbprLicense, DbprSync, License, Technician

FAR = (date.today() + timedelta(days=500)).isoformat()


def row(number, code, name="SMITH, JOHN A", primary="C", secondary="A", expires=None):
    return DbprLicense(
        number=number, class_code=code, licensee_name=name, dba_name="", county="23",
        status_primary=primary, status_secondary=secondary,
        expires_on=expires or (date.today() + timedelta(days=500)),
    )


@pytest.fixture
def mirror():
    """A small stand-in for the state's extract, loaded straight into the mirror table."""
    with SessionLocal() as db:
        db.query(DbprLicense).delete()
        db.query(DbprSync).delete()
        db.add_all([
            row("EC13008123", "EC"),
            row("CFC1428765", "CFC"),
            row("CAC1819944", "CAC"),
            row("CACA15797", "CAC"),                              # a real number with a letter in it
            row("EC99000001", "EC", secondary="I"),               # current but inactive
            row("EC99000002", "EC", primary="S"),                 # suspended
            row("EC99000003", "EC", primary="P"),                 # on probation
        ])
        db.add(DbprSync(ok=True, rows=7, note="test"))
        db.commit()
    yield
    with SessionLocal() as db:
        db.query(DbprLicense).delete()
        db.query(DbprSync).delete()
        db.commit()


def add_tech(staff, name="Ana Reyes", trades=("electrical",)):
    r = staff.post("/api/technicians", json={"name": name, "phone": "3052345678", "trades": list(trades)})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def add_license(staff, tech_id, **over):
    body = {"trade": "electrical", "license_type": "EC", "number": "EC13008123", "expires_on": FAR}
    body.update(over)
    return staff.post(f"/api/technicians/{tech_id}/licenses", json=body)


def test_a_number_the_state_does_not_have_is_refused(staff, mirror):
    tech = add_tech(staff)
    r = add_license(staff, tech, number="EC70000000")
    assert r.status_code == 422
    assert "no license EC70000000" in r.json()["detail"]


def test_real_number_in_the_wrong_class_is_refused(staff, mirror):
    """CFC1428765 exists, but it is a plumbing licence: it cannot stand in for an electrical one."""
    tech = add_tech(staff)
    r = add_license(staff, tech, number="EC1428765")
    assert r.status_code == 422 and "no license" in r.json()["detail"]


def test_plumbing_number_entered_as_plumbing_is_accepted(staff, mirror):
    tech = add_tech(staff, trades=("plumbing",))
    r = add_license(staff, tech, trade="plumbing", license_type="CFC", number="CFC1428765")
    assert r.status_code == 201, r.text


@pytest.mark.parametrize("number,word", [
    ("EC99000001", "Inactive"),
    ("EC99000002", "suspended"),
    ("EC99000003", "probation"),
])
def test_licences_the_state_has_stopped_are_refused(staff, mirror, number, word):
    tech = add_tech(staff)
    r = add_license(staff, tech, number=number)
    assert r.status_code == 422 and word.lower() in r.json()["detail"].lower()


def test_the_states_expiry_is_stored_not_the_typed_one(staff, mirror):
    """A date typed to look current must not be what the licence is judged on."""
    tech = add_tech(staff)
    soon = (date.today() + timedelta(days=5)).isoformat()
    r = add_license(staff, tech, expires_on=soon)
    assert r.status_code == 201, r.text
    stored = r.json()["licenses"][0]["expires_on"]
    assert stored != soon
    with SessionLocal() as db:
        assert stored == dbpr.find(db, "EC13008123").expires_on.isoformat()


def test_number_with_a_letter_after_the_class_is_accepted(staff, mirror):
    """CACA15797 and friends are live licences; the old format rule refused them."""
    tech = add_tech(staff, name="Luis Paz", trades=("hvac",))
    r = add_license(staff, tech, trade="hvac", license_type="CAC", number="CACA15797")
    assert r.status_code == 201, r.text


def test_nightly_recheck_unverifies_a_licence_the_state_has_suspended(staff, mirror):
    tech = add_tech(staff)
    assert add_license(staff, tech).status_code == 201
    with SessionLocal() as db:
        lic = db.query(License).filter_by(number="EC13008123").one()
        lic_id = lic.id
    r = staff.post(f"/api/technicians/{tech}/licenses/{lic_id}/verify", json={"confirmed": True})
    assert r.status_code == 200, r.text
    assert r.json()["licenses"][0]["verified_at"]

    with SessionLocal() as db:  # the state suspends it overnight
        dbpr.find(db, "EC13008123").status_primary = "S"
        db.commit()
        changed = dbpr.recheck_all(db)
    assert any("no longer verified" in line for line in changed)

    assert staff.get("/api/technicians").json()["technicians"][0]["licenses"][0]["verified_at"] is None
    # and the technician can no longer take an electrical job
    with SessionLocal() as db:
        from app.licensing import check
        t = db.get(Technician, tech)
        assert check(t, "electrical").hard_block


def test_with_no_mirror_licences_are_accepted_on_format_alone(staff):
    """The state's site being down must never stop the company putting a technician to work."""
    with SessionLocal() as db:
        db.query(DbprLicense).delete()
        db.query(DbprSync).delete()
        db.commit()
        assert dbpr.usable(db) is False
    tech = add_tech(staff)
    assert add_license(staff, tech, number="EC70000000").status_code == 201


def test_a_stale_mirror_is_not_trusted(staff, mirror, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "dbpr_max_age_days", -1)  # pretend the last sync is ancient
    with SessionLocal() as db:
        assert dbpr.usable(db) is False
    tech = add_tech(staff)
    assert add_license(staff, tech, number="EC70000000").status_code == 201


def test_parser_reads_the_states_layout(tmp_path):
    """Two real rows, verbatim from lic08el.csv, including the comma inside a name."""
    sample = tmp_path / "lic08el.csv"
    sample.write_text(
        '"08","ER","KELLEY, MICHAEL T","M T KELLEY ELECTRICAL SERVICE","","325 POGY PLACE","","",'
        '"FERNANDINA BEACH","FL","32035","55","0002873","C","A","","07/06/2000","08/31/2028","","",'
        '"ER0002873",""\n'
        '"08","ES","SPECIALTY, SOME","","","1 WAY","","","MIAMI","FL","33130","23","0001111","C","A",'
        '"","01/01/2000","08/31/2028","","","ES0001111",""\n',
        encoding="latin-1",
    )
    rows = dbpr.read_rows(sample)
    assert len(rows) == 1  # ES is not a class we accept
    got = rows[0]
    assert got["number"] == "ER0002873"          # the full number, not the bare 0002873
    assert got["licensee_name"] == "KELLEY, MICHAEL T"   # the comma inside the quoted name survived
    assert got["status_primary"] == "C" and got["status_secondary"] == "A"
    assert got["expires_on"] == date(2028, 8, 31)
