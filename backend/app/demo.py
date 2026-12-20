"""The one technician an App Store reviewer is allowed to be.

A reviewer opens the technician app and sees one screen: "Enter your setup code." They have no
code. Ours are single use and expire in fifteen minutes, which is right for a code read down a
phone line and useless for one written into review notes -- it is dead long before anyone reads
it, and if two reviewers look, the first spends it.

So: one technician whose code stands. The exception lives in `pairing.redeem`, in three lines,
and the real path is untouched.

Everything else here is subtraction. The demo technician covers no county, so auto-dispatch
cannot reach them; `dispatch.pick` and the dispatcher's assign list exclude them outright; and
their jobs carry `demo=True`, which keeps invented customers off the board and out of the
business signals. The worst case if the code leaks is that a stranger reads three invented jobs
belonging to someone who can never be sent a real one.

Ernesto revokes it the way he revokes anything else: "New private link" on that technician
rotates the token and clears the code in one click. `off()` here does the same from the server.
"""
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import pairing
from .models import Job, Service, Technician, utcnow

NAME = "Demo Technician (App Review)"
PHONE = "+13055550100"

# 555-01xx is reserved by the ITU and the NANP for fiction: it cannot be dialled. Addresses are
# real streets with house numbers that do not exist on them, so nobody's door is in review notes.
JOBS = [
    {
        "customer_name": "Alicia Moreno",
        "customer_phone": "+13055550123",
        "address": "8842 NW 23rd St, Miami, FL 33172",
        "zip_code": "33172",
        "trade": "hvac",
        "status": "assigned",
        "minutes_ago": 25,
        "description": "AC stopped cooling overnight. Unit runs but blows warm air.",
        "dispatcher_notes": "Gate code 4417. Dog in the yard, owner will hold it.",
    },
    {
        "customer_name": "Reuben Castellanos",
        "customer_phone": "+13055550147",
        "address": "1290 SW 8th Ave, Miami, FL 33135",
        "zip_code": "33135",
        "trade": "plumbing",
        "status": "en_route",
        "minutes_ago": 70,
        "description": "Water heater leaking from the base into the hallway.",
        "dispatcher_notes": "Park on the street, driveway is too narrow.",
    },
    {
        "customer_name": "Danielle Okafor",
        "customer_phone": "+13055550188",
        "address": "450 NE 125th St, North Miami, FL 33161",
        "zip_code": "33161",
        "trade": "electrical",
        "status": "arrived",
        "minutes_ago": 140,
        "description": "Half the kitchen outlets dead after the storm. Breaker will not hold.",
        "dispatcher_notes": "Customer speaks Spanish first.",
    },
]


def find(db: Session) -> Technician | None:
    """The demo technician, if one has been set up."""
    return db.scalar(select(Technician).where(Technician.demo.is_(True)))


def _service_for(db: Session, trade: str) -> Service | None:
    return db.scalar(select(Service).where(Service.trade == trade, Service.active.is_(True))
                     .order_by(Service.sort_order, Service.id))


def set_up(db: Session, raw_code: str) -> tuple[Technician, str, int]:
    """Create or refresh the demo technician and their invented jobs.

    Re-runnable on purpose. A reviewer who taps a job through to "Done" empties the list, and the
    next review needs it full again -- so this resets the jobs to their starting state rather
    than adding a second set of them.

    Returns (technician, formatted code, number of jobs seeded).
    """
    code = pairing.normalize(raw_code)
    if len(code) != pairing.LENGTH:
        raise ValueError(
            f"A code is {pairing.LENGTH} characters from {pairing.ALPHABET} "
            "(no 0/O or 1/I/L). Dashes and spaces are fine."
        )

    # The unique index on pairing_code would catch this, but as an IntegrityError at commit
    # rather than as something a person can act on.
    clash = db.scalar(select(Technician).where(Technician.pairing_code == code,
                                               Technician.demo.is_(False)))
    if clash:
        raise ValueError("That code is currently issued to a real technician. Pick another.")

    tech = find(db)
    if not tech:
        tech = Technician(name=NAME, phone=PHONE, demo=True)
        db.add(tech)
        db.flush()

    tech.demo = True
    tech.active = True
    tech.name = NAME
    tech.trades = sorted({j["trade"] for j in JOBS})
    # No county, ever. dispatch.pick excludes demo technicians outright; this is the second lock,
    # so that a future change which forgets the first still cannot route real work here.
    tech.areas = []
    # Off duty, for the same reason -- a third thing that would each have to fail.
    tech.available = False
    tech.pairing_code = code
    # Left unset. `redeem` returns before reading it for a demo technician, and a date here would
    # read as though it meant something.
    tech.pairing_expires_at = None

    # Replace rather than append: see the docstring.
    for old in db.scalars(select(Job).where(Job.demo.is_(True))).all():
        db.delete(old)
    db.flush()

    now = utcnow()
    seeded = 0
    for i, spec in enumerate(JOBS, start=1):
        service = _service_for(db, spec["trade"])
        if not service:
            continue                      # that trade has no active service; skip rather than guess
        at = now - timedelta(minutes=spec["minutes_ago"])
        job = Job(
            demo=True,
            code=f"DEMO-{i}",             # unmistakable on sight, wherever one ever surfaced
            customer_name=spec["customer_name"],
            customer_phone=spec["customer_phone"],
            address=spec["address"],
            zip_code=spec["zip_code"],
            service_id=service.id,
            trade=spec["trade"],
            description=spec["description"],
            dispatcher_notes=spec["dispatcher_notes"],
            status=spec["status"],
            technician_id=tech.id,
            technician_name=tech.name,
            auto_hold=True,               # auto-dispatch keeps its hands off
            created_at=at,
            assigned_at=at,
            en_route_at=at + timedelta(minutes=5) if spec["status"] in ("en_route", "arrived") else None,
            arrived_at=at + timedelta(minutes=18) if spec["status"] == "arrived" else None,
        )
        db.add(job)
        seeded += 1

    return tech, pairing.format_code(code), seeded


def off(db: Session) -> bool:
    """Shut the demo door and remove the invented jobs. True if there was one to shut."""
    tech = find(db)
    for job in db.scalars(select(Job).where(Job.demo.is_(True))).all():
        db.delete(job)
    if not tech:
        return False
    pairing.clear(tech)
    tech.active = False
    return True


def status(db: Session) -> dict:
    tech = find(db)
    if not tech:
        return {"set_up": False}
    n = db.scalar(select(Job.id).where(Job.demo.is_(True)).limit(1))
    return {
        "set_up": True,
        "name": tech.name,
        "active": tech.active,
        "code": pairing.format_code(tech.pairing_code) if tech.pairing_code else None,
        "has_jobs": n is not None,
    }
