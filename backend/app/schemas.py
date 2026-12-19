from decimal import Decimal
from datetime import date
from typing import Literal

from pydantic import field_validator, BaseModel, ConfigDict, EmailStr, Field


class Trimmed(BaseModel):
    """Spaces around text are removed before the length checks, so "   " counts as empty."""

    model_config = ConfigDict(str_strip_whitespace=True)

Lang = Literal["en", "es"]
Trade = Literal["hvac", "electrical", "plumbing", "water", "mold"]
Status = Literal["new", "assigned", "en_route", "arrived", "done", "cancelled"]


class AddressCheckIn(Trimmed):
    street: str = Field(default="", max_length=200)
    zip_code: str = Field(default="", max_length=10)


class RequestIn(Trimmed):
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=7, max_length=30)
    street: str = Field(min_length=1, max_length=200)
    unit: str = Field(default="", max_length=60)
    zip_code: str = Field(min_length=5, max_length=10)
    service_code: str = Field(max_length=40)
    description: str = Field(min_length=3, max_length=2000)
    language: Lang = "en"
    favorite_first: bool = False   # "Request my favorite first"
    website: str = ""  # honeypot: real people never fill this hidden field


class StaffJobIn(Trimmed):
    """Dispatcher entering a job taken by phone."""

    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=7, max_length=30)
    street: str = Field(min_length=1, max_length=200)
    unit: str = Field(default="", max_length=60)
    zip_code: str = Field(min_length=5, max_length=10)
    service_code: str = Field(max_length=40)
    description: str = Field(default="", max_length=2000)
    language: Lang = "en"
    dispatcher_notes: str = Field(default="", max_length=2000)
    favorite_first: bool = False   # the customer asked for their favorite technician


class JobUpdateIn(Trimmed):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    phone: str | None = Field(default=None, min_length=7, max_length=30)
    street: str | None = Field(default=None, min_length=1, max_length=200)
    unit: str | None = Field(default=None, max_length=60)
    zip_code: str | None = Field(default=None, min_length=5, max_length=10)
    service_code: str | None = Field(default=None, max_length=40)
    description: str | None = Field(default=None, max_length=2000)
    language: Lang | None = None
    dispatcher_notes: str | None = Field(default=None, max_length=2000)


class AssignIn(BaseModel):
    technician_id: int
    allow_trade_mismatch: bool = False


class StatusIn(BaseModel):
    status: Status
    reason: str | None = Field(default=None, max_length=300)


class NoteIn(Trimmed):
    text: str = Field(min_length=1, max_length=2000)


class WhatsappLogIn(BaseModel):
    target: Literal["customer", "technician"]


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=200)


def _check_areas(areas):
    """Counties must be ones we serve (the keys of service_area.json)."""
    if areas is None:
        return areas
    from .address import _area_data
    known = set(_area_data().get("areas", {}))
    bad = [a for a in areas if a not in known]
    if bad:
        raise ValueError(f"Unknown county: {', '.join(bad)}. Use: {', '.join(sorted(known))}.")
    return sorted(set(areas))


class TechnicianIn(Trimmed):
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=7, max_length=30)
    trades: list[Trade] = Field(min_length=1)
    areas: list[str] = Field(default_factory=list)

    _areas = field_validator("areas")(classmethod(lambda cls, v: _check_areas(v)))


class TechnicianUpdateIn(Trimmed):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    phone: str | None = Field(default=None, min_length=7, max_length=30)
    trades: list[Trade] | None = Field(default=None, min_length=1)
    active: bool | None = None
    areas: list[str] | None = None
    available: bool | None = None

    _areas = field_validator("areas")(classmethod(lambda cls, v: _check_areas(v)))


class LicenseIn(Trimmed):
    trade: Literal["hvac", "electrical", "plumbing", "mold"]
    license_type: str = Field(min_length=1, max_length=80)  # class code: EC, ER, CFC, RF, CAC, CMC, RA, RM
    number: str = Field(min_length=3, max_length=60)
    expires_on: date


class VerifyIn(BaseModel):
    # The owner ticks "I checked this on DBPR: active, name matches, same expiry date".
    confirmed: bool


class PasswordIn(BaseModel):
    """Deleting asks for the person's own login password again."""

    password: str = Field(min_length=1, max_length=200)


class TechStatusIn(BaseModel):
    status: Literal["en_route", "arrived", "done"]


# Browsers' real push services. Anything else is refused, so a subscription can never make the
# server send requests to an address of an attacker's choosing (or inside our own network).
PUSH_HOSTS = (".push.apple.com", "fcm.googleapis.com", ".push.services.mozilla.com", ".notify.windows.com")


class PushKeys(BaseModel):
    p256dh: str = Field(min_length=20, max_length=200)
    auth: str = Field(min_length=8, max_length=100)


class ApnsDeviceIn(BaseModel):
    """An APNs device token, as the iPhone app's native half handed it to the page.

    Hex only and bounded: it goes into a URL path when sending, so anything else has no business
    reaching Apple, and a pattern here is cheaper than finding out from a 400 later.
    """

    device_token: str = Field(min_length=32, max_length=200, pattern=r"^[0-9a-fA-F]+$")


class PushSubIn(BaseModel):
    endpoint: str = Field(max_length=1000)
    keys: PushKeys

    def check_endpoint(self, extra_hosts: tuple[str, ...] = ()) -> None:
        from urllib.parse import urlparse
        from fastapi import HTTPException
        u = urlparse(self.endpoint)
        host = (u.hostname or "").lower()
        allowed = PUSH_HOSTS + extra_hosts
        if u.scheme != "https" or not any(host == h.lstrip(".") or host.endswith(h) for h in allowed):
            raise HTTPException(status_code=422, detail="Not a browser push address.")


class PushEndpointIn(BaseModel):
    endpoint: str = Field(max_length=1000)


class CompanyLicenseIn(Trimmed):
    """A Florida license held for a company that technicians work under."""

    company_name: str = Field(min_length=2, max_length=200)
    trade: Literal["hvac", "electrical", "plumbing", "mold"]
    license_type: str = Field(min_length=1, max_length=80)
    number: str = Field(min_length=3, max_length=60)
    expires_on: date


class CoverageIn(BaseModel):
    company_license_id: int


class CardIn(Trimmed):
    """A county journeyman certificate."""

    county: str = Field(default="Miami-Dade", min_length=2, max_length=60)
    trade: Literal["hvac", "electrical", "plumbing"]
    number: str = Field(min_length=3, max_length=40)
    expires_on: date


class LocationIn(BaseModel):
    """A position from the technician's phone (browser geolocation)."""

    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    accuracy: float | None = Field(default=None, ge=0, le=100000)
    heading: float | None = Field(default=None, ge=0, le=360)


class DispatchSettingsIn(BaseModel):
    on: bool | None = None
    max_open_jobs: int | None = Field(default=None, ge=1, le=5)


class AvailabilityIn(BaseModel):
    available: bool


class CaptureIn(BaseModel):
    order_id: str = Field(min_length=5, max_length=64)


class AmountIn(BaseModel):
    """The job's price in dollars; null goes back to the service's fixed price."""

    amount_usd: Decimal | None = Field(default=None, gt=0, le=100000, decimal_places=2)


class ReviewIn(BaseModel):
    stars: int = Field(ge=1, le=5)
    tags: list[str] = Field(default_factory=list, max_length=10)
    comment: str = Field(default="", max_length=500)
    tip_cents: int = Field(default=0, ge=0, le=50000)    # no tip, or $1 to $500 (100% to the technician)

    @field_validator("tip_cents")
    @classmethod
    def _tip(cls, v):
        if 0 < v < 100:
            raise ValueError("A tip is at least $1.")
        return v


class TipPayoutIn(BaseModel):
    amount_usd: Decimal = Field(gt=0, le=100000, decimal_places=2)
    note: str = Field(default="", max_length=300)


class FollowUpIn(BaseModel):
    note: str = Field(default="", max_length=500)


class VisibilityIn(BaseModel):
    hidden: bool


class SignalReviewIn(BaseModel):
    kind: Literal["repeat_quiet", "cancelled_after_arrival"]
    key: str = Field(min_length=1, max_length=120)
    note: str = Field(default="", max_length=500)


class PairIn(BaseModel):
    # Generous: the app sends what the technician typed, dashes, spaces and lowercase included,
    # and the server decides what counts as a code.
    code: str = Field(min_length=1, max_length=40)
