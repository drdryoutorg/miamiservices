import re

from fastapi import HTTPException

from .config import settings

US_PHONE_ERROR = "Enter a US phone number, for example 305 555 0100."

# Shape of a real US number: area code and exchange can't start with 0 or 1, and N11 codes
# (211, 311, 411, 911...) are service numbers, not area codes.
US_NUMBER = re.compile(r"\+1[2-9](?!11)\d{2}[2-9]\d{6}")


def normalize_phone(raw: str, international: bool | None = None) -> str:
    """Return E.164 (+13055550100). US numbers may be typed without the country code.
    Only US numbers are accepted unless ALLOW_INTERNATIONAL_PHONES is on."""
    if international is None:
        international = settings.allow_international_phones
    raw = (raw or "").strip()
    digits = re.sub(r"\D", "", raw)
    if raw.startswith("+"):
        number = "+" + digits
    elif len(digits) == 10:
        number = "+1" + digits
    elif len(digits) == 11 and digits.startswith("1"):
        number = "+" + digits
    else:
        number = "+" + digits
    if number.startswith("+1"):
        if not US_NUMBER.fullmatch(number):
            raise HTTPException(status_code=422, detail=US_PHONE_ERROR)
        return number
    if not international:
        raise HTTPException(status_code=422, detail=US_PHONE_ERROR)
    if not 11 <= len(number) <= 16:
        raise HTTPException(status_code=422, detail="Enter a valid phone number with its country code.")
    return number


# A US street address starts with the house or building number: "123 SW 8th St", "1450-A Bay Rd".
STREET = re.compile(r"\d+[A-Za-z]?(-\w+)?\s+\S.*")
STREET_ERROR = "Start with the house or building number, for example 123 SW 8th St."


def check_street(street: str) -> str:
    street = (street or "").strip()
    if not STREET.fullmatch(street):
        raise HTTPException(status_code=422, detail=STREET_ERROR)
    return street


def first_name(name: str) -> str:
    return (name or "").strip().split(" ")[0] if name else ""
