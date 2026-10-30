"""Live technician location while a job is On the way, and the arrival time.

Privacy: a technician's phone shares its position only while one of their jobs is On the way.
Only the latest position is kept (one row per technician). It is deleted as soon as they have no
job On the way, and anything older than a day is purged. Customers see it only for their own
job, only while it is On the way.

Arrival time: Google's Routes API (traffic-aware) when GOOGLE_ROUTES_SERVER_KEY is set,
otherwise an estimate from the distance. Answers are cached per job for a minute so a busy
tracking page doesn't turn into one paid request per refresh. No database transaction is held
open while calling Google.
"""

import logging
import math
import time
from datetime import timedelta

import httpx
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .config import settings
from .models import Job, TechLocation, utcnow

log = logging.getLogger("location")

FRESH_SECONDS = 300          # older than this: shown as "last updated N min ago"
SHOW_SECONDS = 3600          # older than this: not shown at all
ROAD_FACTOR = 1.35           # roads are longer than a straight line
CITY_KMH = 45                # average driving speed for the estimate (about 28 mph)
ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes"
_cache: dict[int, tuple[float, tuple, dict]] = {}   # job id -> (expires, rounded positions, eta)


def has_job_on_the_way(db: Session, tech_id: int, except_job: int | None = None) -> bool:
    stmt = select(Job.id).where(Job.technician_id == tech_id, Job.status == "en_route")
    if except_job:
        stmt = stmt.where(Job.id != except_job)
    return db.scalar(stmt.limit(1)) is not None


def save(db: Session, tech_id: int, lat: float, lon: float, accuracy: float | None, heading: float | None) -> None:
    row = db.get(TechLocation, tech_id) or TechLocation(technician_id=tech_id)
    row.lat, row.lon, row.accuracy_m, row.heading, row.updated_at = lat, lon, accuracy, heading, utcnow()
    db.add(row)
    db.execute(delete(TechLocation).where(TechLocation.updated_at < utcnow() - timedelta(days=1)))


def forget_if_idle(db: Session, tech_id: int | None, except_job: int | None = None) -> None:
    """Called whenever a job leaves On the way: no job on the way, no stored position."""
    if tech_id and not has_job_on_the_way(db, tech_id, except_job):
        db.execute(delete(TechLocation).where(TechLocation.technician_id == tech_id))


def snapshot(db: Session, job: Job) -> dict | None:
    """The technician's position for this job, if it's On the way and the position is recent."""
    if job.status != "en_route" or not job.technician_id:
        return None
    row = db.get(TechLocation, job.technician_id)
    if not row:
        return None
    age = int((utcnow() - row.updated_at).total_seconds())
    if age > SHOW_SECONDS:
        return None
    return {"lat": row.lat, "lon": row.lon, "accuracy_m": row.accuracy_m, "heading": row.heading,
            "updated_at": row.updated_at.isoformat(), "age_seconds": max(age, 0), "fresh": age <= FRESH_SECONDS}


def km_between(lat1, lon1, lat2, lon2) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def estimate(here: dict, there: dict) -> dict:
    km = km_between(here["lat"], here["lon"], there["lat"], there["lon"]) * ROAD_FACTOR
    return {"minutes": max(1, math.ceil(km / CITY_KMH * 60)), "distance_km": round(km, 1), "source": "estimate"}


def from_google(here: dict, there: dict) -> dict | None:
    body = {
        "origin": {"location": {"latLng": {"latitude": here["lat"], "longitude": here["lon"]}}},
        "destination": {"location": {"latLng": {"latitude": there["lat"], "longitude": there["lon"]}}},
        "travelMode": "DRIVE",
        "routingPreference": "TRAFFIC_AWARE",
    }
    headers = {"X-Goog-Api-Key": settings.google_routes_server_key,
               "X-Goog-FieldMask": "routes.duration,routes.distanceMeters"}
    try:
        r = httpx.post(ROUTES_URL, json=body, headers=headers, timeout=5)
        r.raise_for_status()
        route = (r.json().get("routes") or [None])[0]
        if not route:
            return None
        seconds = int(str(route["duration"]).rstrip("s"))
        return {"minutes": max(1, math.ceil(seconds / 60)), "distance_km": round(route.get("distanceMeters", 0) / 1000, 1),
                "source": "traffic"}
    except Exception as exc:  # noqa: BLE001 - Google being down must never break tracking
        log.warning("Routes API failed, using the estimate: %s", exc)
        return None


def eta(job_id: int, here: dict | None, there: dict | None) -> dict | None:
    """Arrival time for a job. Call with plain values, after the database work is done."""
    if not here or not there or there.get("lat") is None:
        return None
    key = (round(here["lat"], 3), round(here["lon"], 3))   # about 100 m
    hit = _cache.get(job_id)
    if hit and hit[0] > time.monotonic() and hit[1] == key:
        return hit[2]
    result = (from_google(here, there) if settings.google_routes_server_key else None) or estimate(here, there)
    _cache[job_id] = (time.monotonic() + 60, key, result)
    return result


def destination(job: Job) -> dict | None:
    return {"lat": job.lat, "lon": job.lon} if job.lat is not None and job.lon is not None else None
