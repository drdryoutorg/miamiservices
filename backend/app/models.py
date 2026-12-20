import secrets
from datetime import date, datetime, timezone

from sqlalchemy import JSON, Boolean, Column, Date, DateTime, Float, ForeignKey, Integer, String, Table, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def new_token() -> str:
    return secrets.token_urlsafe(16)


STATUSES = ["new", "assigned", "en_route", "arrived", "done", "cancelled"]
FLOW = ["new", "assigned", "en_route", "arrived", "done"]
ACTIVE_ASSIGNED = ("assigned", "en_route", "arrived")


class User(Base):
    """Dispatch board login (owner and coordinator)."""

    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(200))
    # "owner" can verify licenses; "dispatcher" can do everything else.
    role: Mapped[str] = mapped_column(String(20), default="dispatcher", server_default="dispatcher")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Service(Base):
    """What customers pick on the request form. Each service belongs to one trade."""

    __tablename__ = "services"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(40), unique=True)
    trade: Mapped[str] = mapped_column(String(20))
    name_en: Mapped[str] = mapped_column(String(120))
    name_es: Mapped[str] = mapped_column(String(120))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    # Fixed price the customer pays when the job is done, in cents (from services.json "price_usd").
    price_cents: Mapped[int | None] = mapped_column(Integer, nullable=True)


class Technician(Base):
    __tablename__ = "technicians"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    phone: Mapped[str] = mapped_column(String(20))
    trades: Mapped[list[str]] = mapped_column(JSON, default=list)
    photo: Mapped[str | None] = mapped_column(String(200), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    access_token: Mapped[str] = mapped_column(String(64), unique=True, index=True, default=new_token)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    # A short code the technician types once when they first open the phone app. It trades itself
    # for `access_token`, which the app then keeps. The code is single-use and short-lived, so a
    # glance at a dispatcher's screen is worth nothing an hour later. Rotating `access_token` (the
    # "New private link" button) still cuts the app off instantly, which is the whole point:
    # pairing adds a way in, never a way around revoking.
    pairing_code: Mapped[str | None] = mapped_column(String(16), unique=True, index=True, nullable=True)
    pairing_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # The one technician an App Store reviewer is allowed to be. Their pairing code is a standing
    # one -- it does not expire and is not spent -- because a real code is dead fifteen minutes
    # after it is written into review notes. Everything else about this flag is subtraction: a
    # demo technician is kept out of auto-dispatch, out of the assign list and out of the board,
    # so a real job can never reach them. See app/demo.py.
    demo: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")

    # Counties they take jobs in (Miami-Dade, Broward, Lee, Hillsborough). Auto-dispatch only sends
    # them jobs in these counties; empty means they're never auto-assigned.
    areas: Mapped[list] = mapped_column(JSON, default=list)
    # Their own switch on the jobs page (dispatchers can flip it too): off duty = no auto-assigned jobs.
    available: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    licenses: Mapped[list["License"]] = relationship(
        back_populates="technician", cascade="all, delete-orphan", order_by="License.id"
    )
    # Company licenses this technician works under (e.g. "Shama Construction", CFC…).
    company_licenses: Mapped[list["CompanyLicense"]] = relationship(
        secondary="technician_coverage", back_populates="technicians", order_by="CompanyLicense.id"
    )
    cards: Mapped[list["JourneymanCard"]] = relationship(
        back_populates="technician", cascade="all, delete-orphan", order_by="JourneymanCard.id"
    )


class License(Base):
    """Florida license on record for a technician."""

    __tablename__ = "licenses"
    id: Mapped[int] = mapped_column(primary_key=True)
    technician_id: Mapped[int] = mapped_column(ForeignKey("technicians.id", ondelete="CASCADE"), index=True)
    trade: Mapped[str] = mapped_column(String(20))
    license_type: Mapped[str] = mapped_column(String(80))
    number: Mapped[str] = mapped_column(String(60), unique=True)  # one license, one technician
    expires_on: Mapped[date] = mapped_column(Date)
    # Set when the owner checked it on DBPR. Any change to the license clears it.
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    verified_by: Mapped[str | None] = mapped_column(String(120), nullable=True)

    technician: Mapped[Technician] = relationship(back_populates="licenses")


# Which technicians work under which company license. A company license can cover many people.
technician_coverage = Table(
    "technician_coverage",
    Base.metadata,
    Column("technician_id", ForeignKey("technicians.id", ondelete="CASCADE"), primary_key=True),
    Column("company_license_id", ForeignKey("company_licenses.id", ondelete="CASCADE"), primary_key=True),
)


class CompanyLicense(Base):
    """A Florida license held for a company (by its qualifier) that technicians work under.
    Entered and checked against DBPR once, then linked to every technician it covers."""

    __tablename__ = "company_licenses"
    id: Mapped[int] = mapped_column(primary_key=True)
    company_name: Mapped[str] = mapped_column(String(200))
    trade: Mapped[str] = mapped_column(String(20))
    license_type: Mapped[str] = mapped_column(String(80))
    number: Mapped[str] = mapped_column(String(60), unique=True)
    expires_on: Mapped[date] = mapped_column(Date)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    verified_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    technicians: Mapped[list[Technician]] = relationship(
        secondary=technician_coverage, back_populates="company_licenses", order_by="Technician.name"
    )


class JourneymanCard(Base):
    """A county journeyman certificate. Recorded and tracked for expiry; it does not unlock jobs
    on its own (only a DBPR license, the technician's or a company's, does)."""

    __tablename__ = "journeyman_cards"
    id: Mapped[int] = mapped_column(primary_key=True)
    technician_id: Mapped[int] = mapped_column(ForeignKey("technicians.id", ondelete="CASCADE"), index=True)
    county: Mapped[str] = mapped_column(String(60), default="Miami-Dade")
    trade: Mapped[str] = mapped_column(String(20))
    number: Mapped[str] = mapped_column(String(60))
    expires_on: Mapped[date] = mapped_column(Date)

    technician: Mapped[Technician] = relationship(back_populates="cards")


class TechLocation(Base):
    """A technician's latest position, shared from their phone only while a job is On the way.
    One row per technician, overwritten each time; no history is kept."""

    __tablename__ = "tech_locations"
    technician_id: Mapped[int] = mapped_column(ForeignKey("technicians.id", ondelete="CASCADE"), primary_key=True)
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    accuracy_m: Mapped[float | None] = mapped_column(Float, nullable=True)
    heading: Mapped[float | None] = mapped_column(Float, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Payment(Base):
    """One PayPal checkout attempt for a job. Only a capture PayPal confirmed as COMPLETED, for the
    expected amount in USD, makes the job paid."""

    __tablename__ = "payments"
    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("jobs.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(String(20), default="paypal")
    mode: Mapped[str] = mapped_column(String(10))                 # sandbox | live
    order_id: Mapped[str] = mapped_column(String(64), unique=True)
    capture_id: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    amount_cents: Mapped[int] = mapped_column(Integer)
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    status: Mapped[str] = mapped_column(String(20), default="created")  # created | completed | pending | refunded | failed
    # service (the job's price), service_tip (price + tip in one payment) or tip (a tip paid after the service)
    kind: Mapped[str] = mapped_column(String(20), default="service", server_default="service")
    tip_cents: Mapped[int] = mapped_column(Integer, default=0, server_default="0")   # the part of amount_cents that is tip
    payer_email: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    refunded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # When we last asked PayPal for this payment's status (webhooks can be dropped; see reconcile.py).
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    refunds: Mapped[list["Refund"]] = relationship(cascade="all, delete-orphan", order_by="Refund.id")


class Refund(Base):
    """One refund in PayPal against a payment, with PayPal's own refund id and amount. A payment can
    have several (partial refunds). The payment's refunded/partially-refunded state is calculated from
    the COMPLETED ones, never set by hand. Recorded once however it reaches us (webhook or check)."""

    __tablename__ = "refunds"
    id: Mapped[int] = mapped_column(primary_key=True)
    payment_id: Mapped[int] = mapped_column(ForeignKey("payments.id", ondelete="CASCADE"), index=True)
    refund_id: Mapped[str] = mapped_column(String(64), unique=True)
    amount_cents: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20))               # COMPLETED | PENDING | FAILED | CANCELLED
    refunded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)   # PayPal's time
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Review(Base):
    """The customer's rating of a finished job: one per job, only through their tracking link.
    Technician averages and counts are always calculated from these, never edited by hand."""

    __tablename__ = "reviews"
    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("jobs.id", ondelete="CASCADE"), unique=True)
    technician_id: Mapped[int | None] = mapped_column(ForeignKey("technicians.id", ondelete="SET NULL"), nullable=True, index=True)
    technician_name: Mapped[str] = mapped_column(String(120))
    stars: Mapped[int] = mapped_column(Integer)
    tags: Mapped[list] = mapped_column(JSON, default=list)
    comment: Mapped[str] = mapped_column(Text, default="")
    # The owner can keep a review off the public card (e.g. it names a street); its stars still count.
    hidden: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # 1-2 stars: a dispatcher calls the customer the same day and records it here.
    followed_up_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    followed_up_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    follow_up_note: Mapped[str] = mapped_column(String(500), default="")


class Favorite(Base):
    """A customer's favorite technician, by the customer's phone number (customers have no accounts).
    Saved from a finished job's tracking page; one per customer. It only adds a preference inside
    dispatch: it never gives the customer any way to contact the technician."""

    __tablename__ = "favorites"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer_phone: Mapped[str] = mapped_column(String(30), unique=True)
    technician_id: Mapped[int] = mapped_column(ForeignKey("technicians.id", ondelete="CASCADE"), index=True)
    job_id: Mapped[int | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class SignalReview(Base):
    """The owner looked at a leakage signal (and what they found). A reviewed signal stays quiet
    unless something new happens, because the key includes the latest job it's based on."""

    __tablename__ = "signal_reviews"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(40))
    key: Mapped[str] = mapped_column(String(120))
    note: Mapped[str] = mapped_column(String(500), default="")
    reviewed_by: Mapped[str] = mapped_column(String(120))
    reviewed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    __table_args__ = (UniqueConstraint("kind", "key", name="uq_signal_review"),)


class TipPayout(Base):
    """Money handed to a technician from the tips customers paid (100% of tips are theirs)."""

    __tablename__ = "tip_payouts"
    id: Mapped[int] = mapped_column(primary_key=True)
    technician_id: Mapped[int | None] = mapped_column(ForeignKey("technicians.id", ondelete="SET NULL"), nullable=True, index=True)
    technician_name: Mapped[str] = mapped_column(String(120))
    amount_cents: Mapped[int] = mapped_column(Integer)
    note: Mapped[str] = mapped_column(String(300), default="")
    paid_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    recorded_by: Mapped[str] = mapped_column(String(120))


class AppSetting(Base):
    """Small switches that apply to the whole company (auto-dispatch on/off, its limits)."""

    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
    updated_by: Mapped[str | None] = mapped_column(String(120), nullable=True)


class AuditLog(Base):
    """Permanent record of changes to technicians and their licenses: who, what, when."""

    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    actor: Mapped[str] = mapped_column(String(120))
    action: Mapped[str] = mapped_column(String(40))
    technician_id: Mapped[int | None] = mapped_column(
        ForeignKey("technicians.id", ondelete="SET NULL"), nullable=True, index=True
    )
    detail: Mapped[str] = mapped_column(Text, default="")


class PushSubscription(Base):
    """One phone or browser that agreed to receive notifications, for a technician or a dispatcher."""

    __tablename__ = "push_subscriptions"
    id: Mapped[int] = mapped_column(primary_key=True)
    endpoint: Mapped[str] = mapped_column(Text, unique=True)
    p256dh: Mapped[str] = mapped_column(String(200))
    auth: Mapped[str] = mapped_column(String(100))
    technician_id: Mapped[int | None] = mapped_column(
        ForeignKey("technicians.id", ondelete="CASCADE"), nullable=True, index=True
    )
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    user_agent: Mapped[str] = mapped_column(String(300), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ApnsDevice(Base):
    """One iPhone running the technician app, and the APNs token Apple gave it.

    Separate from PushSubscription rather than folded into it: a Web Push subscription is an
    endpoint URL plus two encryption keys, an APNs device is an opaque token, and the two are
    sent to by completely different code. One technician can have both at once -- an iPhone with
    the app and an Android with the web page -- and both have to keep working.

    The row belongs to a technician and nothing else. Rotating their access token does not touch
    it directly; the app is simply logged out and stops being able to re-register, and the token
    ages out of Apple's system. Deleting the technician takes it with them.
    """

    __tablename__ = "apns_devices"
    id: Mapped[int] = mapped_column(primary_key=True)
    # Apple's tokens are 64 hex characters today and have been longer before; 200 is room.
    device_token: Mapped[str] = mapped_column(String(200), unique=True)
    technician_id: Mapped[int] = mapped_column(
        ForeignKey("technicians.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class DbprLicense(Base):
    """One license from Florida DBPR's public licensee extract, rebuilt by the nightly sync.
    Public record, not our data: the backup deliberately leaves its rows out."""

    __tablename__ = "dbpr_licenses"
    number: Mapped[str] = mapped_column(String(32), primary_key=True)  # full, e.g. EC13008123
    class_code: Mapped[str] = mapped_column(String(8), index=True)
    licensee_name: Mapped[str] = mapped_column(String(200), default="")
    dba_name: Mapped[str] = mapped_column(String(200), default="")
    county: Mapped[str] = mapped_column(String(4), default="")
    status_primary: Mapped[str] = mapped_column(String(2), default="")    # C current, P probation, S suspended
    status_secondary: Mapped[str] = mapped_column(String(2), default="")  # A active, I inactive
    expires_on: Mapped[date | None] = mapped_column(Date, nullable=True)


class DbprSync(Base):
    """One run of the DBPR download, so the board can say how fresh the check is."""

    __tablename__ = "dbpr_sync"
    id: Mapped[int] = mapped_column(primary_key=True)
    ran_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    ok: Mapped[bool] = mapped_column(Boolean, default=False)
    rows: Mapped[int] = mapped_column(Integer, default=0)
    note: Mapped[str] = mapped_column(String(500), default="")


class Job(Base):
    __tablename__ = "jobs"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str | None] = mapped_column(String(20), unique=True, nullable=True)
    tracking_token: Mapped[str] = mapped_column(String(64), unique=True, index=True, default=new_token)

    customer_name: Mapped[str] = mapped_column(String(120))
    customer_phone: Mapped[str] = mapped_column(String(20))
    address: Mapped[str] = mapped_column(String(300))  # one line, for display and Maps
    street: Mapped[str | None] = mapped_column(String(200), nullable=True)
    unit: Mapped[str | None] = mapped_column(String(60), nullable=True)
    zip_code: Mapped[str | None] = mapped_column(String(10), nullable=True)
    address_verified: Mapped[bool | None] = mapped_column(Boolean, nullable=True)  # None = not checked
    address_note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    lon: Mapped[float | None] = mapped_column(Float, nullable=True)
    service_id: Mapped[int] = mapped_column(ForeignKey("services.id"))
    trade: Mapped[str] = mapped_column(String(20))
    description: Mapped[str] = mapped_column(Text, default="")
    language: Mapped[str] = mapped_column(String(2), default="en")
    source: Mapped[str] = mapped_column(String(20), default="web")  # web | phone

    status: Mapped[str] = mapped_column(String(20), default="new", index=True)
    technician_id: Mapped[int | None] = mapped_column(
        ForeignKey("technicians.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Kept so a job still shows who worked it after that technician is deleted.
    # Set by a dispatcher when this job's price differs from the service's fixed price.
    amount_cents: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # "Request my favorite first": who the customer asked for (kept as a name too, for the record).
    favorite_technician_id: Mapped[int | None] = mapped_column(ForeignKey("technicians.id", ondelete="SET NULL"), nullable=True)
    favorite_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    # The tip the customer chose on the rating card (cents). 100% goes to the technician.
    tip_cents: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Invented work for the demo technician, so a reviewer sees a day's jobs instead of an empty
    # list. A column rather than "whose technician is a demo one", because Job.technician_id is
    # nullable and a NOT IN against it would evaluate to NULL for unassigned jobs -- quietly
    # hiding every unassigned job from the dispatch board, which is the one thing that must
    # never happen.
    demo: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", index=True)
    auto_assigned: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # A dispatcher assigned, reassigned or unassigned it by hand: auto-dispatch leaves it alone.
    auto_hold: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Why auto-dispatch couldn't place it yet (shown on the board), e.g. "Every licensed technician in Broward is busy."
    dispatch_note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    technician_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    dispatcher_notes: Mapped[str] = mapped_column(Text, default="")
    cancel_reason: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # Set when a WhatsApp message failed or wasn't delivered; cleared by the dispatcher.
    notify_problem: Mapped[str | None] = mapped_column(String(200), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
    assigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    en_route_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    arrived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    service: Mapped[Service] = relationship()
    technician: Mapped[Technician | None] = relationship(foreign_keys=[technician_id])
    review: Mapped["Review | None"] = relationship(cascade="all, delete-orphan", uselist=False)
    payments: Mapped[list["Payment"]] = relationship(cascade="all, delete-orphan", order_by="Payment.id")
    events: Mapped[list["JobEvent"]] = relationship(
        back_populates="job", cascade="all, delete-orphan", order_by="JobEvent.id"
    )


class JobEvent(Base):
    """Audit trail: who did what to a job, including blocked assignment attempts."""

    __tablename__ = "job_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("jobs.id", ondelete="CASCADE"), index=True)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    actor: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(30))
    detail: Mapped[str] = mapped_column(Text, default="")

    job: Mapped[Job] = relationship(back_populates="events")
