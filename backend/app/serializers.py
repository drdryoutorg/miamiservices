from .config import settings
from .licensing import check, today_local
from .models import Job, JobEvent, License, Service, Technician
from .notify import manual_links, tech_url, tracking_url


def iso(dt):
    return dt.isoformat() if dt else None


def photo_url(tech: Technician | None) -> str | None:
    return f"/api/media/{tech.photo}" if tech and tech.photo else None


def service_out(s: Service) -> dict:
    return {"code": s.code, "trade": s.trade, "name_en": s.name_en, "name_es": s.name_es, "price_cents": s.price_cents}


STATUS_WORDS = {"C": "Current", "P": "Probation", "S": "Suspended", "A": "Active", "I": "Inactive"}


def state_out(row) -> dict | None:
    """What Florida's own record says about a license, for the owner to compare when verifying."""
    if row is None:
        return None
    return {
        "name": row.licensee_name,
        "dba": row.dba_name or None,
        "status": ", ".join(STATUS_WORDS.get(x, x) for x in (row.status_primary, row.status_secondary) if x),
        "expires_on": row.expires_on.isoformat() if row.expires_on else None,
    }


def _timing(lic) -> dict:
    days_left = (lic.expires_on - today_local()).days
    return {"expired": days_left < 0, "expires_soon": 0 <= days_left <= 30}


def license_out(lic: License, state=None) -> dict:
    today = today_local()
    days_left = (lic.expires_on - today).days
    return {
        "state": state_out(state),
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


def company_license_out(cl, state=None, with_techs: bool = False) -> dict:
    out = {
        "id": cl.id,
        "company_name": cl.company_name,
        "trade": cl.trade,
        "license_type": cl.license_type,
        "number": cl.number,
        "expires_on": cl.expires_on.isoformat(),
        "verified": cl.verified_at is not None,
        "verified_by": cl.verified_by,
        "verified_at": iso(cl.verified_at),
        "state": state_out(state),
        **_timing(cl),
    }
    if with_techs:
        out["technicians"] = [{"id": t.id, "name": t.name, "active": t.active} for t in cl.technicians]
    return out


def card_out(card) -> dict:
    return {"id": card.id, "county": card.county, "trade": card.trade, "number": card.number,
            "expires_on": card.expires_on.isoformat(), **_timing(card)}


def tech_out(t: Technician, active_jobs: int = 0, states: dict | None = None, favorites: int = 0) -> dict:
    states = states or {}
    return {
        **tech_summary(t),
        "active": t.active,
        "licenses": [license_out(lic, states.get(lic.number)) for lic in t.licenses],
        "company_licenses": [company_license_out(cl, states.get(cl.number)) for cl in t.company_licenses],
        "cards": [card_out(c) for c in t.cards],
        "areas": t.areas or [],
        "available": t.available,
        "favorites": favorites,
        "link": tech_url(t.access_token),
        "active_jobs": active_jobs,
        # So the technicians page can say what this row is. Without a label it reads as a real
        # colleague who has been left off duty with no county -- something to go and fix.
        "demo": t.demo,
    }


def job_tech(j: Job) -> dict | None:
    if j.technician:
        return tech_summary(j.technician)
    if j.technician_name:  # the technician was deleted; the job keeps their name
        return {"id": None, "name": j.technician_name, "phone": None, "trades": [], "photo_url": None, "removed": True}
    return None


def job_area(j: Job) -> str | None:
    from .address import area_of
    return area_of(j.zip_code)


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
        "auto_assigned": j.auto_assigned,
        "auto_hold": j.auto_hold,
        "dispatch_note": j.dispatch_note,
        "paid": any(p.kind in ("service", "service_tip") and p.status in ("completed", "partially_refunded") for p in j.payments),
        "refund": ("partial" if any(p.status == "partially_refunded" for p in j.payments)
                   else "full" if any(p.status == "refunded" for p in j.payments) else None),
        "area": job_area(j),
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
        candidates.append({**tech_summary(t), "active_jobs": active_counts.get(t.id, 0), **check(t, j.trade).as_dict(),
                           "favorite": t.id == j.favorite_technician_id})
    # The customer's favorite goes first among those who can take it (the rules still decide who can).
    candidates.sort(key=lambda c: (c["hard_block"], c["needs_confirm"], not c["favorite"], c["active_jobs"], c["name"]))
    return {
        **job_out(j),
        "events": [event_out(e) for e in j.events],
        "candidates": candidates,
        "whatsapp": manual_links(j),
        "whatsapp_mode": settings.whatsapp_mode,
        "live": live_out(j),
        "payment": _staff_payment(j),
        "review": _staff_review(j),
        "favorite": {"name": j.favorite_name, "technician_id": j.favorite_technician_id} if j.favorite_name else None,
    }


def _staff_review(j: Job) -> dict | None:
    from . import reviews
    return reviews.staff_view(j.review)


def _staff_payment(j: Job) -> dict:
    from . import billing
    return billing.staff_view(j)


def live_out(j: Job) -> dict | None:
    """Position and arrival time while On the way (for the dispatcher's job panel)."""
    from sqlalchemy.orm import object_session
    from . import location
    snap = location.snapshot(object_session(j), j)
    if not snap:
        return None
    return {**snap, "destination": location.destination(j), "eta": location.eta(j.id, snap, location.destination(j))}
