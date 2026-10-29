from .config import settings
from .licensing import check, today_local
from .models import Job, JobEvent, License, Service, Technician
from .notify import manual_links, tech_url, tracking_url


def iso(dt):
    return dt.isoformat() if dt else None


def photo_url(tech: Technician | None) -> str | None:
    return f"/api/media/{tech.photo}" if tech and tech.photo else None


def service_out(s: Service) -> dict:
    return {"code": s.code, "trade": s.trade, "name_en": s.name_en, "name_es": s.name_es}


def license_out(lic: License) -> dict:
    today = today_local()
    days_left = (lic.expires_on - today).days
    return {
        "id": lic.id,
        "trade": lic.trade,
        "license_type": lic.license_type,
        "number": lic.number,
        "expires_on": lic.expires_on.isoformat(),
        "verified": lic.verified_at is not None,
        "verified_by": lic.verified_by,
        "verified_at": iso(lic.verified_at),
        "expired": days_left < 0,
        "expires_soon": 0 <= days_left <= 30,
    }


def tech_summary(t: Technician | None) -> dict | None:
    if not t:
        return None
    return {"id": t.id, "name": t.name, "phone": t.phone, "trades": t.trades or [], "photo_url": photo_url(t)}


def tech_out(t: Technician, active_jobs: int = 0) -> dict:
    return {
        **tech_summary(t),
        "active": t.active,
        "licenses": [license_out(lic) for lic in t.licenses],
        "link": tech_url(t.access_token),
        "active_jobs": active_jobs,
    }


def job_tech(j: Job) -> dict | None:
    if j.technician:
        return tech_summary(j.technician)
    if j.technician_name:  # the technician was deleted; the job keeps their name
        return {"id": None, "name": j.technician_name, "phone": None, "trades": [], "photo_url": None, "removed": True}
    return None


def job_out(j: Job) -> dict:
    return {
        "id": j.id,
        "code": j.code,
        "status": j.status,
        "customer_name": j.customer_name,
        "customer_phone": j.customer_phone,
        "address": j.address,
        "street": j.street,
        "unit": j.unit,
        "zip_code": j.zip_code,
        "address_verified": j.address_verified,
        "address_note": j.address_note,
        "lat": j.lat,
        "lon": j.lon,
        "trade": j.trade,
        "service": service_out(j.service),
        "description": j.description,
        "language": j.language,
        "source": j.source,
        "dispatcher_notes": j.dispatcher_notes,
        "cancel_reason": j.cancel_reason,
        "notify_problem": j.notify_problem,
        "technician": job_tech(j),
        "tracking_url": tracking_url(j),
        "created_at": iso(j.created_at),
        "updated_at": iso(j.updated_at),
        "assigned_at": iso(j.assigned_at),
        "en_route_at": iso(j.en_route_at),
        "arrived_at": iso(j.arrived_at),
        "done_at": iso(j.done_at),
        "cancelled_at": iso(j.cancelled_at),
    }


def event_out(e: JobEvent) -> dict:
    return {"id": e.id, "at": iso(e.at), "actor": e.actor, "kind": e.kind, "detail": e.detail}


def job_detail(j: Job, technicians: list[Technician], active_counts: dict[int, int]) -> dict:
    candidates = []
    for t in technicians:
        candidates.append({**tech_summary(t), "active_jobs": active_counts.get(t.id, 0), **check(t, j.trade).as_dict()})
    candidates.sort(key=lambda c: (c["hard_block"], c["needs_confirm"], c["active_jobs"], c["name"]))
    return {
        **job_out(j),
        "events": [event_out(e) for e in j.events],
        "candidates": candidates,
        "whatsapp": manual_links(j),
        "whatsapp_mode": settings.whatsapp_mode,
    }
