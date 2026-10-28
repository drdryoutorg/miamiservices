import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from .db import SessionLocal
from .config import settings
from .notify import twilio_ready
from .routers import auth, public, staff, tech, twilio
from .seed import sync_services

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    with SessionLocal() as db:
        sync_services(db)
    if settings.whatsapp_mode == "twilio" and twilio_ready():
        logging.getLogger("startup").error(
            "WHATSAPP_MODE=twilio but these settings are empty: %s. Messages will fail; "
            "dispatchers still have the manual Send via WhatsApp buttons.", ", ".join(twilio_ready()))
    yield


app = FastAPI(
    title="Miami Rescue 24/7 — Pilot", lifespan=lifespan,
    docs_url="/api/docs" if settings.api_docs else None,
    redoc_url=None,
    openapi_url="/api/openapi.json" if settings.api_docs else None,
)
app.include_router(public.router)
app.include_router(auth.router)
app.include_router(staff.router)
app.include_router(tech.router)
app.include_router(twilio.router)


@app.get("/api/health")
def health():
    return {"ok": True}
