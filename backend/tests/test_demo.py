"""The standing setup code an App Store reviewer uses.

Real codes are single use and die in fifteen minutes, which is right for something read down a
phone line and useless for something written into App Review notes. So there is one technician
whose code stands.

What these tests are really about is the blast radius. A standing credential is only acceptable
because of what it cannot reach: real work, the dispatch board, the business signals. Each of
those is a separate lock, and most of what follows is checking that each one holds on its own.
"""
from datetime import timedelta

from sqlalchemy import select

from app import demo, pairing
from app.db import SessionLocal
from app.models import Job, Technician, utcnow
from tests.test_pilot import make_tech
from tests.test_dispatch import auto, job, tech as dispatch_tech

CODE = "RVTK8M2P"
SHOWN = "RVTK-8M2P"


def set_up(code=CODE):
    with SessionLocal() as db:
        t, shown, seeded = demo.set_up(db, code)
        db.commit()
        return {"id": t.id, "shown": shown, "seeded": seeded}


def redeem(client, code):
    return client.post("/api/tech/pair", json={"code": code})


def unlock_every_other_lock(tech_id):
    """Give the demo technician a county and put it on duty.

    Not something anyone would do -- it is there to take away the secondary locks, so that what
    the next assertion proves is specifically that `dispatch.pick` excludes demo technicians,
    and not merely that this one happens to have no area.
    """
    with SessionLocal() as db:
        t = db.get(Technician, tech_id)
        t.areas = ["Miami-Dade"]
        t.available = True
        db.commit()


# ---------- the door ----------

def test_the_demo_code_opens_the_app(client):
    d = set_up()
    r = redeem(client, SHOWN)
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    assert client.get(f"/api/tech/{token}").status_code == 200


def test_the_demo_code_is_not_spent_by_using_it(client):
    """Two reviewers may look, and the first must not lock the second out."""
    set_up()
    first = redeem(client, SHOWN)
    second = redeem(client, SHOWN)
    assert first.status_code == 200
    assert second.status_code == 200, second.text
    assert first.json()["token"] == second.json()["token"]


def test_the_demo_code_does_not_expire(client):
    """A code typed days after it was written down. Nothing to wind forward: there is no expiry
    set at all, and redeem returns before it would be read."""
    d = set_up()
    with SessionLocal() as db:
        t = db.get(Technician, d["id"])
        assert t.pairing_expires_at is None
        # Even an expiry in the distant past must not matter on this path.
        t.pairing_expires_at = utcnow() - timedelta(days=30)
        db.commit()
    assert redeem(client, SHOWN).status_code == 200


def test_a_reviewer_sees_a_day_of_work_not_an_empty_list(client):
    d = set_up()
    assert d["seeded"] == len(demo.JOBS)
    token = redeem(client, SHOWN).json()["token"]
    body = client.get(f"/api/tech/{token}").json()
    assert len(body["jobs"]) == len(demo.JOBS)
    assert all(j["customer_name"] for j in body["jobs"])


def test_the_real_path_is_untouched(staff, client):
    """The whole design rests on real codes still being single use and short lived."""
    set_up()
    real = make_tech(staff, "Ana Castillo")
    code = staff.post(f"/api/technicians/{real['id']}/pairing-code").json()["code"]
    assert redeem(client, code).status_code == 200
    assert redeem(client, code).status_code == 404        # still spent on first use

    code2 = staff.post(f"/api/technicians/{real['id']}/pairing-code").json()["code"]
    with SessionLocal() as db:
        t = db.get(Technician, real["id"])
        t.pairing_expires_at = utcnow() - timedelta(seconds=1)
        db.commit()
    assert redeem(client, code2).status_code == 404        # still expires


# ---------- what it cannot reach ----------

def test_auto_dispatch_never_picks_the_demo_technician(staff, client):
    """The primary lock, with the secondary ones deliberately removed first."""
    d = set_up()
    unlock_every_other_lock(d["id"])
    auto(staff)
    j = job(client, staff)
    assert j["technician"] is None, j
    assert j["status"] == "new"


def test_auto_dispatch_still_works_around_it(staff, client):
    """Excluding the demo technician must not break dispatch for everyone else."""
    d = set_up()
    unlock_every_other_lock(d["id"])
    ana = dispatch_tech(staff, "Ana")
    auto(staff)
    j = job(client, staff)
    assert j["technician"] and j["technician"]["id"] == ana["id"]


def test_a_dispatcher_cannot_pick_the_demo_technician_by_hand(staff, client):
    d = set_up()
    unlock_every_other_lock(d["id"])
    j = job(client, staff)
    offered = staff.get(f"/api/jobs/{j['id']}").json()["candidates"]
    assert d["id"] not in [t["id"] for t in offered]


def test_invented_jobs_stay_off_the_board(staff):
    set_up()
    codes = [j["code"] for j in staff.get("/api/jobs").json()]
    assert not [c for c in codes if c and c.startswith("DEMO-")], codes


def test_invented_jobs_stay_out_of_search(staff):
    """The search branch replaces the statement rather than narrowing it, so it needs its own
    filter -- and therefore its own test."""
    set_up()
    name = demo.JOBS[0]["customer_name"]
    found = staff.get(f"/api/jobs?q={name.split()[0]}").json()
    assert found == [] or all(not (j["code"] or "").startswith("DEMO-") for j in found)


def test_invented_customers_are_not_business_signals(staff):
    """Both signals read the whole job history to say something about real people.

    Shaped here into exactly what each one looks for, so this fails if either filter is dropped
    rather than passing because the seeded data happened not to qualify.
    """
    set_up()
    old = utcnow() - timedelta(days=130)
    with SessionLocal() as db:
        jobs = db.scalars(select(Job).where(Job.demo.is_(True)).order_by(Job.id)).all()
        # repeat_quiet: two jobs, same customer, same technician, finished and long since quiet.
        for j in jobs[:2]:
            j.customer_phone = demo.JOBS[0]["customer_phone"]
            j.status = "done"
            j.created_at = old
            j.done_at = old + timedelta(hours=2)
        # cancelled_after_arrival: walked away after the technician was on site.
        jobs[2].status = "cancelled"
        jobs[2].cancelled_at = (jobs[2].arrived_at or old) + timedelta(minutes=40)
        db.commit()

    body = staff.get("/api/signals").json()
    blob = str(body)
    for spec in demo.JOBS:
        assert spec["customer_phone"] not in blob
        assert spec["customer_name"] not in blob
    assert demo.NAME not in blob


def test_that_signals_test_would_notice(staff):
    """Guard on the guard: the same shaping on a real job does raise both signals, so the test
    above is checking a filter rather than describing data that never qualified."""
    set_up()
    old = utcnow() - timedelta(days=130)
    with SessionLocal() as db:
        jobs = db.scalars(select(Job).where(Job.demo.is_(True)).order_by(Job.id)).all()
        for j in jobs[:2]:
            j.demo = False                      # the only change: pretend it is real work
            j.customer_phone = demo.JOBS[0]["customer_phone"]
            j.status = "done"
            j.created_at = old
            j.done_at = old + timedelta(hours=2)
        db.commit()
    blob = str(staff.get("/api/signals").json())
    assert demo.JOBS[0]["customer_phone"] in blob


def test_the_demo_technician_is_not_a_missing_county_warning(staff):
    """It has no county on purpose. Ernesto should not be nagged to go and fix that forever."""
    d = set_up()
    warned = staff.get("/api/dispatch/settings").json()["technicians_without_area"]
    assert demo.NAME not in warned


def test_the_technicians_page_says_what_it_is(staff):
    d = set_up()
    rows = staff.get("/api/technicians").json()["technicians"]
    row = next(t for t in rows if t["id"] == d["id"])
    assert row["demo"] is True
    assert all(t["demo"] is False for t in rows if t["id"] != d["id"])


# ---------- turning it off ----------

def test_one_click_revocation_reaches_the_demo_door_too(staff, client):
    """Ernesto's condition, applied to this one extra way in."""
    d = set_up()
    token = redeem(client, SHOWN).json()["token"]
    assert client.get(f"/api/tech/{token}").status_code == 200

    assert staff.post(f"/api/technicians/{d['id']}/link").status_code == 200

    assert client.get(f"/api/tech/{token}").status_code == 404     # the phone is out
    assert redeem(client, SHOWN).status_code == 404                # and the code is dead


def test_off_clears_the_code_and_the_invented_jobs(client):
    set_up()
    with SessionLocal() as db:
        assert demo.off(db) is True
        db.commit()
    assert redeem(client, SHOWN).status_code == 404
    with SessionLocal() as db:
        assert db.scalars(select(Job).where(Job.demo.is_(True))).all() == []


def test_the_setup_code_button_refuses_the_demo_technician(staff, client):
    """It would hand back a fifteen-minute code and quietly replace the standing one."""
    d = set_up()
    r = staff.post(f"/api/technicians/{d['id']}/pairing-code")
    assert r.status_code == 400, r.text
    assert "App Review" in r.json()["detail"]
    assert redeem(client, SHOWN).status_code == 200     # the standing code still works


# ---------- setting it up ----------

def test_setting_up_twice_refreshes_rather_than_piles_up(client):
    """A reviewer taps a job through to done; the next review needs a full list again."""
    first = set_up()
    second = set_up()
    assert second["id"] == first["id"]
    assert second["seeded"] == len(demo.JOBS)
    with SessionLocal() as db:
        assert len(db.scalars(select(Job).where(Job.demo.is_(True))).all()) == len(demo.JOBS)


def test_a_new_code_replaces_the_old_one(client):
    set_up()
    set_up("PQRS7N4K")
    assert redeem(client, SHOWN).status_code == 404
    assert redeem(client, "PQRS-7N4K").status_code == 200


def test_a_code_a_real_technician_holds_is_refused(staff):
    real = make_tech(staff, "Ana Castillo")
    live = staff.post(f"/api/technicians/{real['id']}/pairing-code").json()["code"]
    with SessionLocal() as db:
        try:
            demo.set_up(db, live)
        except ValueError as exc:
            assert "real technician" in str(exc)
        else:
            raise AssertionError("a code already issued to a real technician was accepted")


def test_a_malformed_code_is_refused():
    with SessionLocal() as db:
        for bad in ("", "SHORT", "RVTK8M2P9", "0000OOOO"):
            try:
                demo.set_up(db, bad)
            except ValueError:
                pass
            else:
                raise AssertionError(f"accepted {bad!r}")
        db.rollback()


def test_the_code_is_shown_in_the_readable_shape():
    d = set_up()
    assert d["shown"] == SHOWN
    assert pairing.normalize(d["shown"]) == CODE
