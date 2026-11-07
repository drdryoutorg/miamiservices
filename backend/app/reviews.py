"""Ratings at the end of every job (DoorDash-style), the technician's public reputation, and the
same-day alert for low ratings.

Privacy rules:
  - Customers see a technician's average, count and recent reviews, never who wrote them.
  - Technicians see their own average, tag counts and comments only from ratings at least a week old,
    and only once there are 3 or more of those, with no dates or job numbers. Otherwise a rating that
    appears (or an average that moves) right after a job would reveal which customer gave it.
  - Comments shown on the public card have phone numbers, emails and links removed, so a review can
    never become a way to contact anyone outside Miami Rescue.
"""

import hashlib
import re

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .models import Job, Review

GOOD_TAGS = ["on_time", "professional", "quality", "clean", "explained"]
BAD_TAGS = ["late", "unprofessional", "poor_quality", "messy", "unclear"]
TAG_LABELS = {
    "on_time": "On time", "professional": "Professional", "quality": "Quality work", "clean": "Clean",
    "explained": "Explained everything", "late": "Late", "unprofessional": "Unprofessional",
    "poor_quality": "Poor quality", "messy": "Messy", "unclear": "Didn't explain",
}
LOW_STARS = 2                 # 1 or 2 stars: alert the dispatchers right away
TECH_MIN_REVIEWS = 3          # technicians see their rating once this many reviews are...
TECH_DELAY_DAYS = 7           # ...at least this old

_CONTACT = [
    re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"),                       # emails
    re.compile(r"(https?://|www\.)\S+", re.I),                     # links
    re.compile(r"\+?\d[\d\s().-]{6,}\d"),                          # phone numbers
]


def scrub(text: str) -> str:
    for pattern in _CONTACT:
        text = pattern.sub("[removed]", text)
    return text


def label_tags(tags) -> str:
    return ", ".join(TAG_LABELS.get(t, t) for t in tags or [])


def stats(db: Session, tech_id: int) -> dict | None:
    avg, count = db.execute(select(func.avg(Review.stars), func.count()).where(Review.technician_id == tech_id)).one()
    return {"average": round(float(avg), 1), "count": count} if count else None


def public_reviews(db: Session, tech_id: int, limit: int = 3) -> list[dict]:
    rows = db.scalars(select(Review).where(Review.technician_id == tech_id, Review.hidden.is_(False))
                      .order_by(Review.created_at.desc()).limit(limit)).all()
    return [{"stars": r.stars, "tags": r.tags or [], "comment": scrub(r.comment or "")} for r in rows]


def jobs_completed(db: Session, tech_id: int) -> int:
    return db.scalar(select(func.count()).select_from(Job).where(Job.technician_id == tech_id, Job.status == "done")) or 0


def for_technician(db: Session, tech_id: int) -> dict:
    """What a technician sees about their own reputation: no names, no dates, no job numbers, and only
    ratings at least a week old once there are enough of them (see the privacy rules above)."""
    from datetime import timedelta
    from .models import utcnow
    cutoff = utcnow() - timedelta(days=TECH_DELAY_DAYS)
    rows = db.scalars(select(Review).where(Review.technician_id == tech_id, Review.created_at <= cutoff)).all()
    ready = len(rows) >= TECH_MIN_REVIEWS
    tag_counts: dict[str, int] = {}
    comments = []
    if ready:
        for r in rows:
            for t in r.tags or []:
                tag_counts[t] = tag_counts.get(t, 0) + 1
        # A stable order that isn't by date, so a comment can't be matched to a job.
        for r in sorted(rows, key=lambda r: hashlib.sha256(f"{r.id}-order".encode()).hexdigest()):
            if (r.comment or "").strip():
                comments.append({"stars": r.stars, "comment": scrub(r.comment)})
    rating = {"average": round(sum(r.stars for r in rows) / len(rows), 1), "count": len(rows)} if ready else None
    return {"rating": rating, "jobs_completed": jobs_completed(db, tech_id), "tag_counts": tag_counts,
            "comments": comments, "min_reviews": TECH_MIN_REVIEWS, "delay_days": TECH_DELAY_DAYS}


def customer_view(job: Job) -> dict:
    """The rating card on the tracking page."""
    r = job.review
    return {
        "can_rate": job.status == "done" and r is None and bool(job.technician_name),
        "submitted": {"stars": r.stars, "tags": r.tags or [], "comment": r.comment or ""} if r else None,
        "tags": {"good": GOOD_TAGS, "bad": BAD_TAGS},
    }


def staff_view(r: Review | None) -> dict | None:
    if r is None:
        return None
    return {
        "id": r.id, "stars": r.stars, "tags": r.tags or [], "comment": r.comment or "", "hidden": r.hidden,
        "low": r.stars <= LOW_STARS, "created_at": r.created_at.isoformat() if r.created_at else None,
        "technician_id": r.technician_id, "technician_name": r.technician_name,
        "followed_up_at": r.followed_up_at.isoformat() if r.followed_up_at else None,
        "followed_up_by": r.followed_up_by, "follow_up_note": r.follow_up_note or "",
    }


def needs_call(db: Session) -> int:
    return db.scalar(select(func.count()).select_from(Review).where(Review.stars <= LOW_STARS, Review.followed_up_at.is_(None))) or 0
