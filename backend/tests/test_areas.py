"""The service area: Miami-Dade, Broward, Lee and Hillsborough, residential ZIPs only."""
import json
import re
from pathlib import Path

import pytest

from app.address import area_of, in_service_area, service_zips

AREA_FILE = Path(__file__).resolve().parents[1] / "app" / "data" / "service_area.json"
DEMO = Path(__file__).resolve().parents[2] / "frontend" / "src" / "api" / "demo.js"


def test_four_counties_no_overlap():
    areas = json.loads(AREA_FILE.read_text())["areas"]
    assert {k: len(v) for k, v in areas.items()} == {"Miami-Dade": 80, "Broward": 55, "Lee": 32, "Hillsborough": 51}
    flat = [z for v in areas.values() for z in v]
    assert len(flat) == len(set(flat)) == len(service_zips()) == 218


@pytest.mark.parametrize("zip_code,county", [
    ("33130", "Miami-Dade"), ("33039", "Miami-Dade"),
    ("33301", "Broward"), ("33020", "Broward"), ("33065", "Broward"),
    ("33901", "Lee"), ("33904", "Lee"), ("34135", "Lee"),
    ("33602", "Hillsborough"), ("33511", "Hillsborough"), ("33566", "Hillsborough"),
])
def test_cities_in_each_county(zip_code, county):
    assert in_service_area(zip_code) and area_of(zip_code) == county


@pytest.mark.parametrize("zip_code,where", [
    ("33401", "West Palm Beach, Palm Beach County"), ("34102", "Naples, Collier"), ("33701", "St. Petersburg, Pinellas"),
    ("33544", "Wesley Chapel, Pasco"), ("33037", "Key Largo, Monroe"), ("32801", "Orlando"),
    ("33302", "Fort Lauderdale PO boxes"), ("33601", "Tampa PO boxes"), ("33902", "Fort Myers PO boxes"),
])
def test_outside_the_area(zip_code, where):
    assert not in_service_area(zip_code), where
    assert area_of(zip_code) is None


def test_demo_uses_the_same_zips():
    if not DEMO.exists():
        pytest.skip("frontend not checked out next to the backend")
    js = DEMO.read_text()
    block = js[js.index("const AREAS = {"):js.index("};", js.index("const AREAS = {"))]
    demo = {}
    for county, body in re.findall(r'"([\w-]+)": \((.*?)\)\.split', block, re.S):
        demo[county] = "".join(re.findall(r'"([^"]*)"', body)).split(" ")
    assert demo == json.loads(AREA_FILE.read_text())["areas"]


def test_jobs_carry_their_county(staff):
    from tests.test_pilot import job_id_by_code, make_request
    job = make_request(staff, service="water-damage", zip_code="33602")
    d = staff.get(f"/api/jobs/{job_id_by_code(staff, job['code'])}").json()
    assert d["area"] == "Hillsborough"
