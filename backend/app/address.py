"""Address checks for the pilot.

1. ZIP code: must be 5 digits and inside our service area (app/data/service_area.json).
2. Street: looked up in the free US Census Bureau geocoder (no API key). A match confirms the
   address exists and gives us coordinates for the future map / GPS phase.

The lookup never blocks an emergency: if the Census service is down or slow, the request goes
through and the dispatch board shows the address as "not checked".
"""

import json
import logging
import re
from dataclasses import dataclass
from pathlib import Path

import httpx

from .config import settings

log = logging.getLogger("address")
AREA_FILE = Path(__file__).parent / "data" / "service_area.json"


def _area_data() -> dict:
    return json.loads(AREA_FILE.read_text(encoding="utf-8"))


def service_zips() -> set[str]:
    return set(_area_data()["zips"])


def area_of(zip_code: str | None) -> str | None:
    """Which county we serve this ZIP in (Miami-Dade, Broward, Lee, Hillsborough), or None."""
    if not zip_code:
        return None
    for county, zips in _area_data().get("areas", {}).items():
        if zip_code in zips:
            return county
    return None


def clean_zip(raw: str) -> str | None:
    m = re.fullmatch(r"\s*(\d{5})(?:-\d{4})?\s*", raw or "")
    return m.group(1) if m else None


def in_service_area(zip_code: str) -> bool:
    return zip_code in service_zips()


def format_address(street: str, unit: str, zip_code: str, city_line: str | None = None) -> str:
    """One line for display, Maps links and WhatsApp."""
    parts = [street.strip()]
    if unit.strip():
        parts.append(unit.strip())
    parts.append(city_line or f"FL {zip_code}")
    return ", ".join(parts)


@dataclass
class Lookup:
    verified: bool | None  # True found, False not found, None couldn't check
    note: str
    city_line: str | None = None  # e.g. "MIAMI, FL 33130"
    lat: float | None = None
    lon: float | None = None


def census_lookup(street: str, zip_code: str) -> Lookup:
    if not settings.address_lookup:
        return Lookup(None, "Address lookup is turned off.")
    try:
        resp = httpx.get(
            settings.census_url,
            params={"street": street, "zip": zip_code, "state": "FL", "benchmark": "Public_AR_Current", "format": "json"},
            timeout=6,
        )
        resp.raise_for_status()
        matches = resp.json().get("result", {}).get("addressMatches", [])
    except Exception as exc:  # noqa: BLE001 - any failure means "couldn't check"
        log.warning("Census lookup failed: %s", exc)
        return Lookup(None, "Address couldn't be checked (lookup service unavailable). Confirm it with the customer.")
    if not matches:
        return Lookup(False, "Address not found in the US Census address database. Call the customer to confirm it.")
    m = matches[0]
    comp = m.get("addressComponents", {})
    coords = m.get("coordinates", {})
    matched_zip = comp.get("zip") or zip_code
    city = (comp.get("city") or "").title()
    city_line = f"{city}, FL {matched_zip}" if city else None
    note = f"Verified: {m.get('matchedAddress', '')}."
    if matched_zip != zip_code:
        note += f" The customer typed ZIP {zip_code}, but this address is in {matched_zip}."
    return Lookup(True, note, city_line, coords.get("y"), coords.get("x"))


def check(street: str, zip_code: str) -> dict:
    """Used by the form before sending, so customers can fix typos."""
    z = clean_zip(zip_code)
    if not z:
        return {"zip_valid": False, "in_area": False, "verified": None, "suggestion": None}
    if not in_service_area(z):
        return {"zip_valid": True, "in_area": False, "zip": z, "verified": None, "suggestion": None}
    result = census_lookup(street, z)
    matched = matched_zip(result) or z
    if result.verified and not in_service_area(matched):
        # The street exists, but in a ZIP we don't serve (the customer typed the wrong ZIP).
        return {"zip_valid": True, "in_area": False, "zip": matched, "verified": True, "suggestion": None}
    return {
        "zip_valid": True,
        "in_area": True,
        "zip": matched,
        "verified": result.verified,
        "strict": settings.address_strict,
        "suggestion": format_address(street, "", z, result.city_line) if result.verified else None,
    }


def matched_zip(result: "Lookup") -> str | None:
    """The ZIP the lookup found the address in (from "Miami, FL 33131")."""
    if result.city_line:
        m = re.search(r"(\d{5})$", result.city_line)
        return m.group(1) if m else None
    return None
