import re

from fastapi import HTTPException


def normalize_phone(raw: str) -> str:
    """Return E.164 (+13055550100). US numbers may be typed without the country code."""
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
    if not 11 <= len(number) <= 16:
        raise HTTPException(status_code=422, detail="Enter a valid phone number, for example 305 555 0100.")
    return number


def first_name(name: str) -> str:
    return (name or "").strip().split(" ")[0] if name else ""
