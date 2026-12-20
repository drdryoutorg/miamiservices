"""One-time setup codes for the phone apps.

A technician has no account and no password: their private link *is* their credential. A phone app
downloaded from a store is the same file for everyone, so it can't carry anyone's link. Instead the
dispatcher reads out a short code, the technician types it once, and the app trades it for that
technician's `access_token` and keeps it from then on.

Two properties matter, and both are deliberate:

* The code is single-use and expires in minutes. It is read aloud, glanced at on a dispatcher's
  screen, maybe written on a hand. It must be worthless by the time anyone else sees it.
* Pairing hands back the ordinary `access_token`, nothing new. So "New private link" still cuts a
  lost phone off in one click, exactly as it does for the web link today. Pairing adds a way in;
  it must never add a way around revoking.
"""
import secrets
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Technician, utcnow

# No 0/O or 1/I/L: these codes get read down a phone line and written on whatever is to hand.
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
LENGTH = 8
VALID_FOR = timedelta(minutes=15)


def format_code(code: str) -> str:
    """ABCD-EFGH. Easier to read out and to type than eight unbroken characters."""
    return f"{code[:4]}-{code[4:]}" if len(code) == LENGTH else code


def normalize(raw: str) -> str:
    """What someone typed, as a code. Lowercase, spaces and dashes are all fine."""
    return "".join(c for c in (raw or "").upper() if c in ALPHABET)


def _unused_code(db: Session) -> str:
    """A code no other technician is holding. Collisions are vanishingly unlikely; a loop is
    cheaper than reasoning about whether 'vanishingly' is good enough."""
    for _ in range(20):
        code = "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
        if not db.scalar(select(Technician).where(Technician.pairing_code == code)):
            return code
    raise RuntimeError("could not generate an unused pairing code")


def issue(db: Session, tech: Technician) -> tuple[str, datetime]:
    """Give this technician a fresh code, replacing any they already had.

    Replacing matters: if a dispatcher issues a second code because the first went astray, the
    first must stop working, not sit there valid for the rest of its fifteen minutes.
    """
    tech.pairing_code = _unused_code(db)
    tech.pairing_expires_at = utcnow() + VALID_FOR
    return tech.pairing_code, tech.pairing_expires_at


def clear(tech: Technician) -> None:
    """Drop any outstanding code. Called when the private link is rotated, so revoking a lost
    phone can't be undone by a code that happened to still be in the air."""
    tech.pairing_code = None
    tech.pairing_expires_at = None


def redeem(db: Session, raw: str) -> Technician | None:
    """Trade a typed code for the technician it belongs to, spending it in the process.

    Returns None for anything that isn't a live code: unknown, expired, already used, or belonging
    to someone who has since been deactivated. The caller tells all of those apart to nobody.
    """
    code = normalize(raw)
    if len(code) != LENGTH:
        return None
    tech = db.scalar(select(Technician).where(Technician.pairing_code == code))
    if not tech or not tech.active:
        return None

    # The one exception, and the only place the demo technician differs at the door: their code
    # stands. It is not spent and it does not expire, because an App Store reviewer types it
    # days after it was written down, and a second reviewer may type it after the first.
    #
    # The real path below is deliberately untouched. Single use and a short life are what make a
    # code safe to read down a phone line, and that is not worth weakening for this. What the
    # demo code opens is a technician who can never be assigned real work, holding invented jobs.
    if tech.demo:
        return tech

    if not tech.pairing_expires_at or tech.pairing_expires_at <= utcnow():
        return None
    clear(tech)  # single use: spent whether or not the caller commits anything else
    return tech
