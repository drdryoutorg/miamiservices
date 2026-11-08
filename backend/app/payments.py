"""PayPal payments on the tracking page, when a job is done.

Flow (PayPal Orders v2):
  1. The customer taps PayPal's button; the browser asks OUR server to create the order. The amount
     comes from our records (the job's price), never from the browser.
  2. The customer approves in PayPal; the browser asks our server to capture it.
  3. Our server captures with PayPal and checks the answer itself: status COMPLETED, the expected
     amount, USD, and our job id. Only then is the job marked paid.
  4. PayPal's webhook (optional, recommended) confirms completed payments and refunds even if the
     customer closed the page; each webhook's signature is checked with PayPal first.

The job number is sent as PayPal's invoice_id, so PayPal itself refuses a second payment for the
same job. No database transaction is held open while talking to PayPal.
"""

import logging
import time
import uuid
from decimal import Decimal

import httpx
from fastapi import HTTPException

from .config import settings

log = logging.getLogger("payments")

BASE = {"sandbox": "https://api-m.sandbox.paypal.com", "live": "https://api-m.paypal.com"}
_token: dict = {"value": None, "expires": 0.0, "mode": None}


def mode() -> str:
    return "live" if settings.paypal_mode.strip().lower() == "live" else "sandbox"


def client_id() -> str:
    return settings.paypal_live_client_id if mode() == "live" else settings.paypal_test_client_id


def secret() -> str:
    return settings.paypal_live_secret if mode() == "live" else settings.paypal_test_secret


def enabled() -> bool:
    return bool(client_id() and secret())


def money(cents: int) -> str:
    return f"{Decimal(cents) / 100:.2f}"


def cents(value: str) -> int:
    return int((Decimal(value) * 100).to_integral_value())


# ---- HTTP (one place, so tests can stand in for PayPal) ----

def _http(method: str, path: str, **kw) -> httpx.Response:
    base = settings.paypal_api_base.rstrip("/") or BASE[mode()]
    return httpx.request(method, base + path, timeout=20, **kw)


def access_token() -> str:
    if _token["value"] and _token["mode"] == mode() and _token["expires"] > time.monotonic() + 60:
        return _token["value"]
    r = _http("POST", "/v1/oauth2/token", auth=(client_id(), secret()), data={"grant_type": "client_credentials"})
    if r.status_code != 200:
        log.error("PayPal refused our keys (%s mode): HTTP %s %s", mode(), r.status_code, r.text[:200])
        raise HTTPException(status_code=502, detail="Payments are unavailable right now. Please call us to pay.")
    body = r.json()
    _token.update(value=body["access_token"], expires=time.monotonic() + int(body.get("expires_in", 300)), mode=mode())
    return _token["value"]


def _api(method: str, path: str, json: dict | None = None, request_id: str | None = None) -> httpx.Response:
    headers = {"Authorization": f"Bearer {access_token()}", "Content-Type": "application/json"}
    if request_id:
        headers["PayPal-Request-Id"] = request_id
    return _http(method, path, json=json, headers=headers)


# ---- Orders ----

def create_order(job_id: int, invoice_id: str, description: str, items: list[tuple[str, int]]) -> str:
    """items: (name, cents) lines, e.g. the service and the tip; PayPal's receipt lists them."""
    total = sum(c for _, c in items)
    body = {
        "intent": "CAPTURE",
        "purchase_units": [{
            "reference_id": invoice_id,
            "custom_id": str(job_id),
            "invoice_id": invoice_id,       # PayPal refuses a second payment on the same invoice
            "description": description[:127],
            "amount": {"currency_code": "USD", "value": money(total),
                       "breakdown": {"item_total": {"currency_code": "USD", "value": money(total)}}},
            "items": [{"name": name[:127], "quantity": "1", "category": "DIGITAL_GOODS",
                       "unit_amount": {"currency_code": "USD", "value": money(c)}} for name, c in items],
        }],
        "application_context": {
            "brand_name": (settings.company_name or "Miami Rescue 24/7")[:127],
            "shipping_preference": "NO_SHIPPING",
            "user_action": "PAY_NOW",
        },
    }
    r = _api("POST", "/v2/checkout/orders", json=body, request_id=f"order-{uuid.uuid4()}")
    if r.status_code not in (200, 201):
        log.error("PayPal create order failed: HTTP %s %s", r.status_code, r.text[:300])
        raise HTTPException(status_code=502, detail="Couldn't start the payment. Please try again or call us.")
    return r.json()["id"]


def capture_order(order_id: str) -> dict:
    """Capture, or (if it was already captured) read the order back. Returns the parsed result."""
    r = _api("POST", f"/v2/checkout/orders/{order_id}/capture", json={}, request_id=f"capture-{order_id}")
    if r.status_code == 422 and "ORDER_ALREADY_CAPTURED" in r.text:
        r = _api("GET", f"/v2/checkout/orders/{order_id}")
    if r.status_code == 422 and "DUPLICATE_INVOICE_ID" in r.text:
        raise HTTPException(status_code=409, detail="This job has already been paid.")
    if r.status_code == 422 and "INSTRUMENT_DECLINED" in r.text:
        raise HTTPException(status_code=402, detail="The payment method was declined. Try another card or account.")
    if r.status_code not in (200, 201):
        log.error("PayPal capture failed: HTTP %s %s", r.status_code, r.text[:300])
        raise HTTPException(status_code=502, detail="The payment didn't go through. Please try again or call us.")
    return parse_order(r.json())


def get_order(order_id: str) -> tuple[dict | None, int]:
    """PayPal's view of a checkout, with the HTTP status beside it.

    The status matters: 404 means PayPal has dropped the checkout for good (it expires unapproved
    ones), while 5xx or a rate limit is temporary and the order may still be alive. Only the caller
    can tell those apart, so it gets both.
    """
    r = _api("GET", f"/v2/checkout/orders/{order_id}")
    return (r.json() if r.status_code == 200 else None), r.status_code


def get_capture(capture_id: str) -> dict | None:
    """PayPal's current view of a capture: COMPLETED, PENDING, REFUNDED, PARTIALLY_REFUNDED, DECLINED or FAILED."""
    r = _api("GET", f"/v2/payments/captures/{capture_id}")
    return r.json() if r.status_code == 200 else None


def parse_order(order: dict) -> dict:
    unit = (order.get("purchase_units") or [{}])[0]
    capture = ((unit.get("payments") or {}).get("captures") or [{}])[0]
    amount = capture.get("amount") or {}
    return {
        "order_status": order.get("status"),
        "capture_id": capture.get("id"),
        "capture_status": capture.get("status"),
        "currency": amount.get("currency_code"),
        "amount_cents": cents(amount["value"]) if amount.get("value") else None,
        "custom_id": capture.get("custom_id") or unit.get("custom_id"),
        "payer_email": (order.get("payer") or {}).get("email_address"),
    }


def problem_with(result: dict, job_id: int, expected_cents: int) -> str | None:
    """Why a capture must not count as payment for this job, or None if it's good."""
    if result["capture_status"] not in ("COMPLETED", "PENDING"):
        return f"PayPal says the payment is {result['capture_status'] or 'not completed'}."
    if result["currency"] != "USD":
        return f"Paid in {result['currency']}, not USD."
    if result["amount_cents"] != expected_cents:
        return f"Paid {money(result['amount_cents'] or 0)} instead of {money(expected_cents)}."
    if result["custom_id"] and result["custom_id"] != str(job_id):
        return "The payment belongs to a different job."
    return None


# ---- Webhooks ----

def verify_webhook(headers, event: dict) -> bool:
    """Ask PayPal whether this webhook really came from PayPal for our webhook id."""
    if not settings.paypal_webhook_id or not enabled():
        return False
    body = {
        "auth_algo": headers.get("paypal-auth-algo"),
        "cert_url": headers.get("paypal-cert-url"),
        "transmission_id": headers.get("paypal-transmission-id"),
        "transmission_sig": headers.get("paypal-transmission-sig"),
        "transmission_time": headers.get("paypal-transmission-time"),
        "webhook_id": settings.paypal_webhook_id,
        "webhook_event": event,
    }
    if not all(body[k] for k in ("auth_algo", "cert_url", "transmission_id", "transmission_sig", "transmission_time")):
        return False
    try:
        r = _api("POST", "/v1/notifications/verify-webhook-signature", json=body)
        return r.status_code == 200 and r.json().get("verification_status") == "SUCCESS"
    except Exception as exc:  # noqa: BLE001
        log.warning("Webhook verification failed: %s", exc)
        return False
