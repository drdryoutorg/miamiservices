"""Keeps the services table in sync with app/data/services.json (edit the file, redeploy)."""

import json
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Service
from .trades import TRADES

SERVICES_FILE = Path(__file__).parent / "data" / "services.json"


def sync_services(db: Session) -> None:
    items = json.loads(SERVICES_FILE.read_text(encoding="utf-8"))
    codes = []
    for order, item in enumerate(items):
        if item["trade"] not in TRADES:
            raise ValueError(f"Unknown trade {item['trade']} in services.json")
        codes.append(item["code"])
        service = db.scalar(select(Service).where(Service.code == item["code"]))
        if not service:
            service = Service(code=item["code"])
            db.add(service)
        service.trade = item["trade"]
        service.name_en = item["name_en"]
        service.name_es = item["name_es"]
        price = item.get("price_usd")
        service.price_cents = round(float(price) * 100) if price is not None else None
        service.sort_order = order
        service.active = True
    for service in db.scalars(select(Service).where(Service.code.not_in(codes))):
        service.active = False  # keep old jobs readable, hide from the form
    db.commit()
