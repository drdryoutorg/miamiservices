"""Feature 2: the automatic rating card, the technician's reputation, and the same-day alert."""
import pytest

from app import push
from tests.test_pilot import job_id_by_code, make_request, make_tech


def done_job(staff, client, tech, name="Maria Lopez"):
    job = make_request(client, service="water-damage", name=name)
    jid = job_id_by_code(staff, job["code"])
    staff.post(f"/api/jobs/{jid}/assign", json={"technician_id": tech["id"]})
    token = tech["link"].rsplit("/", 1)[1]
    for st in ("en_route", "arrived", "done"):
        assert client.post(f"/api/tech/{token}/jobs/{jid}/status", json={"status": st}).status_code == 200
    return jid, job["tracking_token"], job["code"]


def rate(client, tracking, stars, tags=(), comment=""):
    return client.post(f"/api/track/{tracking}/review", json={"stars": stars, "tags": list(tags), "comment": comment})


@pytest.fixture()
def alerts(monkeypatch):
    sent = []
    monkeypatch.setattr(push, "notify_low_rating", lambda review_id: sent.append(review_id))
    return sent


@pytest.fixture()
def jose(staff):
    return make_tech(staff, "Jose Perez", trades=("water",), phone="305 234 5671")


def test_card_appears_by_itself_when_the_job_is_done(staff, client, jose):
    job = make_request(client, service="water-damage")
    assert client.get(f"/api/track/{job['tracking_token']}").json()["review"]["can_rate"] is False
    assert rate(client, job["tracking_token"], 5).status_code == 409
    _, tracking, _ = done_job(staff, client, jose)
    r = client.get(f"/api/track/{tracking}").json()["review"]
    assert r["can_rate"] is True and r["submitted"] is None
    assert r["tags"]["good"][0] == "on_time" and "late" in r["tags"]["bad"]


def test_rating_feeds_the_public_card(staff, client, jose):
    jid, tracking, code = done_job(staff, client, jose)
    out = rate(client, tracking, 5, ["on_time", "clean"], "Fast and tidy").json()
    assert out["can_rate"] is False and out["submitted"] == {"stars": 5, "tags": ["on_time", "clean"], "comment": "Fast and tidy"}
    card = client.get(f"/api/track/{tracking}").json()["technician"]
    assert card["rating"] == {"average": 5.0, "count": 1} and card["jobs_completed"] == 1
    assert card["reviews"] == [{"stars": 5, "tags": ["on_time", "clean"], "comment": "Fast and tidy"}]
    ev = staff.get(f"/api/jobs/{jid}").json()["events"][-1]
    assert ev["actor"] == "Customer" and ev["detail"] == 'Customer rated 5 stars (On time, Clean): "Fast and tidy".'


def test_once_per_job(staff, client, jose):
    _, tracking, _ = done_job(staff, client, jose)
    assert rate(client, tracking, 4).status_code == 200
    r = rate(client, tracking, 1)
    assert r.status_code == 409 and "already rated" in r.json()["detail"]


def test_bad_input_refused(staff, client, jose):
    _, tracking, _ = done_job(staff, client, jose)
    assert rate(client, tracking, 0).status_code == 422
    assert rate(client, tracking, 6).status_code == 422
    assert rate(client, tracking, 4, ["amazing"]).status_code == 422
    assert rate(client, tracking, 4, comment="x" * 501).status_code == 422
    assert rate(client, "not-a-real-link", 5).status_code == 404


def test_average_and_count_are_calculated(staff, client, jose):
    for stars in (5, 4, 2):
        _, tracking, _ = done_job(staff, client, jose)
        rate(client, tracking, stars)
    _, tracking, _ = done_job(staff, client, jose)
    card = client.get(f"/api/track/{tracking}").json()["technician"]
    assert card["rating"] == {"average": 3.7, "count": 3} and card["jobs_completed"] == 4


def test_low_rating_alerts_right_away_and_is_followed_up(staff, client, jose, alerts):
    jid, tracking, code = done_job(staff, client, jose)
    rate(client, tracking, 2, ["late", "messy"], "Came 2 hours late")
    assert len(alerts) == 1
    assert staff.get("/api/reviews/attention").json() == {"needs_call": 1}
    call = staff.get("/api/reviews?show=call").json()["reviews"]
    assert call[0]["job"]["code"] == code and call[0]["job"]["customer_name"] == "Maria Lopez"
    assert call[0]["technician_name"] == "Jose Perez" and call[0]["tags"] == ["late", "messy"] and call[0]["low"] is True
    done = staff.post(f"/api/reviews/{call[0]['id']}/follow-up", json={"note": "Apologized, sending a supervisor."}).json()
    assert done["followed_up_by"] == "Ernesto" and done["follow_up_note"] == "Apologized, sending a supervisor."
    assert staff.get("/api/reviews/attention").json() == {"needs_call": 0}
    assert "Called the customer about their rating." in staff.get(f"/api/jobs/{jid}").json()["events"][-1]["detail"]


def test_good_ratings_send_no_alert(staff, client, jose, alerts):
    _, tracking, _ = done_job(staff, client, jose)
    rate(client, tracking, 3)
    assert alerts == [] and staff.get("/api/reviews/attention").json() == {"needs_call": 0}


def _age_reviews(days):
    from datetime import timedelta
    from app.db import SessionLocal
    from app.models import Review, utcnow
    with SessionLocal() as db:
        for r in db.query(Review).all():
            r.created_at = utcnow() - timedelta(days=days)
        db.commit()


def test_technician_sees_nothing_traceable(staff, client, jose):
    token = jose["link"].rsplit("/", 1)[1]
    codes = []
    for i, (stars, comment) in enumerate([(5, "Great"), (2, "Late again")]):
        _, tracking, code = done_job(staff, client, jose, name=f"Customer{i} Lastname")
        codes.append(code)
        rate(client, tracking, stars, ["professional"] if stars > 2 else ["late"], comment)
    rep = client.get(f"/api/tech/{token}").json()["reputation"]
    assert rep["rating"] is None and rep["tag_counts"] == {} and rep["comments"] == []      # fresh: nothing shown
    _age_reviews(8)
    rep = client.get(f"/api/tech/{token}").json()["reputation"]
    assert rep["rating"] is None                                                       # week-old, but only 2
    _, tracking, code = done_job(staff, client, jose, name="Customer2 Lastname")
    codes.append(code)
    rate(client, tracking, 5, [], "Excellent")
    assert client.get(f"/api/tech/{token}").json()["reputation"]["rating"] is None     # the new one is too recent
    _age_reviews(8)
    rep = client.get(f"/api/tech/{token}").json()["reputation"]
    assert rep["rating"] == {"average": 4.0, "count": 3} and rep["tag_counts"] == {"professional": 1, "late": 1}
    assert sorted(c["comment"] for c in rep["comments"]) == ["Excellent", "Great", "Late again"]
    assert all(set(c) == {"stars", "comment"} for c in rep["comments"])
    assert "Customer" not in str(rep) and not any(code in str(rep) for code in codes)
    assert client.get(f"/api/track/{tracking}").json()["technician"]["rating"] == {"average": 4.0, "count": 3}   # customers: live


def test_contact_details_never_reach_the_public_card(staff, client, jose):
    _, tracking, _ = done_job(staff, client, jose)
    rate(client, tracking, 5, comment="Call Jose direct at 305-234-5671 or jose@mail.com, see www.joseplumbing.com")
    _, tracking2, _ = done_job(staff, client, jose)
    shown = client.get(f"/api/track/{tracking2}").json()["technician"]["reviews"][0]["comment"]
    assert shown == "Call Jose direct at [removed] or [removed], see [removed]"
    assert "305-234-5671" in staff.get("/api/reviews").json()["reviews"][0]["comment"]   # the office sees the original


def test_owner_can_hide_a_review_but_its_stars_still_count(staff, coordinator, client, jose):
    _, tracking, _ = done_job(staff, client, jose)
    rate(client, tracking, 4, comment="Nice, he fixed the pipe at 12 Elm St")
    rid = staff.get("/api/reviews").json()["reviews"][0]["id"]
    assert coordinator.post(f"/api/reviews/{rid}/visibility", json={"hidden": True}).status_code == 403
    assert staff.post(f"/api/reviews/{rid}/visibility", json={"hidden": True}).json()["hidden"] is True
    _, tracking2, _ = done_job(staff, client, jose)
    card = client.get(f"/api/track/{tracking2}").json()["technician"]
    assert card["reviews"] == [] and card["rating"] == {"average": 4.0, "count": 1}


def test_summary_shows_patterns(staff, client, jose):
    for stars, tags in ((2, ["late"]), (1, ["late", "messy"]), (5, ["on_time"])):
        _, tracking, _ = done_job(staff, client, jose)
        rate(client, tracking, stars, tags)
    row = staff.get("/api/reviews/summary").json()["technicians"][0]
    assert row["name"] == "Jose Perez" and row["count"] == 3 and row["low"] == 2 and row["tags"]["late"] == 2


def test_rated_jobs_are_kept(staff, client, jose):
    jid, tracking, _ = done_job(staff, client, jose)
    rate(client, tracking, 5)
    staff.post(f"/api/jobs/{jid}/status", json={"status": "cancelled", "reason": "test"})
    r = staff.request("DELETE", f"/api/jobs/{jid}", json={"password": "correct-horse-1"})
    assert r.status_code == 409 and "customer rating" in r.json()["detail"]


def test_review_survives_deleting_the_technician(staff, client, jose):
    _, tracking, _ = done_job(staff, client, jose)
    rate(client, tracking, 5)
    staff.patch(f"/api/technicians/{jose['id']}", json={"active": False})
    assert staff.request("DELETE", f"/api/technicians/{jose['id']}", json={"password": "correct-horse-1"}).status_code == 200
    row = staff.get("/api/reviews").json()["reviews"][0]
    assert row["technician_name"] == "Jose Perez" and row["technician_id"] is None
