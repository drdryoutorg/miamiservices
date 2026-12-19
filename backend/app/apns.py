"""Apple Push Notifications, for the technician iPhone app.

Web Push covers every phone except one case: an iPhone running the technician app. Apple does
not deliver Web Push to a `WKWebView`, only to Safari and to a page added to the Home Screen, so
a technician who installs the app would otherwise lose the job alerts that are the whole reason
the app exists. This is that missing transport, sitting beside `push.py` rather than replacing
it — a technician may have one phone on each, and both must work.

Two things here are easy to get wrong and expensive to debug:

* **Sandbox and production are different services.** A token minted by a development build is
  never delivered to from `api.push.apple.com`, and the other way round. Neither returns an
  error that says so; the notification simply never arrives.
* **It is HTTP/2 only.** Apple's endpoint refuses HTTP/1.1 outright.
"""

import json
import logging
import time
from dataclasses import dataclass

import httpx
import jwt

from .config import settings

log = logging.getLogger("apns")

PRODUCTION = "https://api.push.apple.com"
SANDBOX = "https://api.sandbox.push.apple.com"

# Apple's limit is an hour; they also refuse tokens younger than a few seconds old when reused
# too eagerly. Just under an hour keeps one token for a whole burst of sends without ever
# presenting a stale one.
TOKEN_LIFETIME = 50 * 60


def enabled() -> bool:
    return bool(settings.apns_key and settings.apns_key_id
                and settings.apns_team_id and settings.apns_topic)


@dataclass
class _Cached:
    value: str
    made_at: float


_token: _Cached | None = None


def _auth_token() -> str:
    """The signed JWT Apple wants in the Authorization header.

    Cached because Apple rate-limits clients that mint a fresh one per notification, and because
    signing is the slowest part of sending a single alert.
    """
    global _token
    now = time.time()
    if _token and now - _token.made_at < TOKEN_LIFETIME:
        return _token.value

    # Stored in .env, where a PEM arrives with its newlines written as \n. Undo that, or
    # cryptography rejects the key with an error that never mentions line endings.
    key = settings.apns_key.replace("\\n", "\n").strip()
    value = jwt.encode(
        {"iss": settings.apns_team_id, "iat": int(now)},
        key,
        algorithm="ES256",
        headers={"kid": settings.apns_key_id},
    )
    _token = _Cached(value=value, made_at=now)
    return value


def _base() -> str:
    return SANDBOX if settings.apns_use_sandbox else PRODUCTION


def send(tokens: list[str], *, title: str, body: str, path: str = "",
         collapse: str = "") -> tuple[list[str], list[str]]:
    """Send one alert to many devices. Returns (delivered, gone).

    `gone` is the tokens Apple says no longer exist — an app deleted, or a device that has not
    been seen in a long time. The caller deletes those, the same way `push.py` deletes a Web Push
    subscription the browser's service reports as 410.
    """
    if not enabled() or not tokens:
        return [], []

    payload = {
        "aps": {
            "alert": {"title": title, "body": body},
            "sound": "default",
            # A job alert is worth waking the screen for; Apple throttles anything lower.
            "interruption-level": "time-sensitive",
        },
        # Read by the app when the alert is tapped, to open that job rather than the app in
        # general. Outside `aps`, which is Apple's half of the payload.
        "path": path,
    }
    data = json.dumps(payload).encode()

    headers = {
        "authorization": f"bearer {_auth_token()}",
        "apns-topic": settings.apns_topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        # An hour: a job alert that arrives the next morning is worse than one that never comes.
        "apns-expiration": str(int(time.time()) + 3600),
    }
    if collapse:
        headers["apns-collapse-id"] = collapse[:64]

    delivered: list[str] = []
    gone: list[str] = []

    try:
        # One client for the whole batch: the TLS handshake and HTTP/2 connection are by far the
        # expensive part, and Apple expects them to be reused.
        with httpx.Client(http2=True, base_url=_base(), timeout=10) as client:
            for token in tokens:
                try:
                    r = client.post(f"/3/device/{token}", content=data, headers=headers)
                except Exception as exc:  # noqa: BLE001 - one bad device must not stop the rest
                    log.warning("APNs send to %s… failed: %s", token[:8], exc)
                    continue

                if r.status_code == 200:
                    delivered.append(token)
                    continue

                reason = ""
                try:
                    reason = (r.json() or {}).get("reason", "")
                except Exception:  # noqa: BLE001 - Apple sends an empty body on success only
                    pass

                # 410 is "this token is dead". BadDeviceToken with a 400 usually means the token
                # belongs to the other environment, which is worth saying out loud rather than
                # silently deleting a token that is perfectly good on the other side.
                if r.status_code == 410 or reason == "Unregistered":
                    gone.append(token)
                elif reason == "BadDeviceToken":
                    log.warning(
                        "APNs rejected %s… as a bad token. The usual cause is a %s build's token "
                        "being sent to %s; check APNS_USE_SANDBOX.",
                        token[:8], "development" if not settings.apns_use_sandbox else "production",
                        "production" if not settings.apns_use_sandbox else "sandbox",
                    )
                else:
                    log.warning("APNs %s for %s…: %s", r.status_code, token[:8], reason or r.text[:120])
    except Exception as exc:  # noqa: BLE001 - never let a notification break the request
        log.warning("APNs batch failed: %s", exc)

    return delivered, gone
