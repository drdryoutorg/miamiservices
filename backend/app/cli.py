"""Admin commands.

  python -m app.cli create-dispatcher --name "Ernesto Oliva" --email info@miamirescue247.com --owner
  python -m app.cli set-role --email info@miamirescue247.com --role owner
  python -m app.cli set-password --email info@miamirescue247.com
  python -m app.cli list-dispatchers
  python -m app.cli test-whatsapp --to +13055550100 [--lang es | --tech]
  python -m app.cli generate-push-keys
  python -m app.cli sync-dbpr
"""

import argparse
import getpass
import sys

from sqlalchemy import func, select

from .db import SessionLocal
from .models import User
from .security import hash_password


def ask_password() -> str:
    password = getpass.getpass("Password (min 10 characters): ")
    if len(password) < 10:
        sys.exit("Password must be at least 10 characters.")
    if getpass.getpass("Repeat password: ") != password:
        sys.exit("Passwords don't match.")
    return password


def generate_push_keys() -> None:
    import base64

    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    key = ec.generate_private_key(ec.SECP256R1())
    raw_private = key.private_numbers().private_value.to_bytes(32, "big")
    raw_public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()  # noqa: E731
    print("Add these two lines to .env, then: docker compose up -d")
    print(f"VAPID_PUBLIC_KEY={b64(raw_public)}")
    print(f"VAPID_PRIVATE_KEY={b64(raw_private)}")
    print("Keep the private key secret. Changing the keys later means everyone turns notifications on again.")


def sync_dbpr() -> None:
    """Download Florida's licensee extracts and re-check every license on file against them."""
    from .dbpr import run_sync

    ok, note, changes = run_sync()
    print(note)
    for line in changes:
        print(f"  {line}")
    if not ok:
        sys.exit(1)


def test_whatsapp(args) -> None:
    from .config import settings
    from .notify import twilio_ready, twilio_send
    from .utils import normalize_phone

    missing = twilio_ready()
    if missing:
        sys.exit("Missing in .env: " + ", ".join(missing))
    to = normalize_phone(args.to)
    if args.tech:
        sid, variables = settings.twilio_template_tech, {
            "1": "MR-TEST", "2": "Test job", "3": "123 SW 8th St, Miami, FL 33130",
            "4": f"{settings.staff_base_url}/t/test"}
    else:
        sid = settings.twilio_template_customer_es if args.lang == "es" else settings.twilio_template_customer_en
        variables = {"1": "Test", "2": "Carlos Méndez", "3": "Electrical" if args.lang == "en" else "Electricidad",
                     "4": "MR-TEST", "5": f"{settings.public_base_url}/track/test"}
    try:
        msg = twilio_send(to, "", sid, variables)
    except Exception as exc:  # noqa: BLE001
        sys.exit(f"Twilio refused the message: {exc}")
    print(f"Twilio accepted message {msg}. Check WhatsApp on {to}.")
    print("If nothing arrives within a minute, look it up in Twilio Console > Monitor > Logs > Messaging.")


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    create = sub.add_parser("create-dispatcher")
    create.add_argument("--name", required=True)
    create.add_argument("--email", required=True)
    create.add_argument("--owner", action="store_true", help="can verify licenses (Ernesto)")
    role = sub.add_parser("set-role")
    role.add_argument("--email", required=True)
    role.add_argument("--role", choices=["owner", "dispatcher"], required=True)
    reset = sub.add_parser("set-password")
    reset.add_argument("--email", required=True)
    disable = sub.add_parser("disable-dispatcher")
    disable.add_argument("--email", required=True)
    sub.add_parser("list-dispatchers")
    sub.add_parser("generate-push-keys", help="make the VAPID keys for phone notifications")
    rp = sub.add_parser("reconcile-payments", help="check payments with PayPal (refunds, late completions)")
    rp.add_argument("--loop", type=int, default=0, help="keep running, checking every N seconds")
    sub.add_parser("sync-dbpr", help="refresh Florida's licensee data and re-check every license")
    test = sub.add_parser("test-whatsapp", help="send one sample WhatsApp through Twilio to check the setup")
    test.add_argument("--to", required=True, help="your own phone, e.g. +13055550100")
    test.add_argument("--lang", choices=["en", "es"], default="en")
    test.add_argument("--tech", action="store_true", help="send the technician template instead")
    dm = sub.add_parser("demo-technician",
                        help="the standing setup code an App Store reviewer uses, and its invented jobs")
    dm.add_argument("--code", help="set or change the code, e.g. RVTK-8M2P. Re-seeds the demo jobs.")
    dm.add_argument("--off", action="store_true", help="clear the code and delete the invented jobs")
    args = parser.parse_args()

    if args.cmd == "reconcile-payments":
        import logging
        from . import reconcile
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
        if args.loop:
            reconcile.loop(args.loop)
        else:
            changes = reconcile.run_once()
            print("\n".join(changes) if changes else "Everything matches PayPal.")
        return

    if args.cmd == "generate-push-keys":
        generate_push_keys()
        return

    if args.cmd == "sync-dbpr":
        sync_dbpr()
        return

    if args.cmd == "test-whatsapp":
        test_whatsapp(args)
        return

    if args.cmd == "demo-technician":
        from . import demo
        with SessionLocal() as db:
            if args.off:
                had = demo.off(db)
                db.commit()
                print("Demo access is off." if had else "There was no demo technician to turn off.")
            elif args.code:
                try:
                    tech, shown, seeded = demo.set_up(db, args.code)
                except ValueError as exc:
                    raise SystemExit(str(exc))
                db.commit()
                print(f"Demo technician #{tech.id} is ready.")
                print(f"  Setup code: {shown}   (does not expire, and is not used up)")
                print(f"  Jobs seeded: {seeded}")
                print("  Put that code in App Review notes. Turn it off after review with --off.")
            else:
                st = demo.status(db)
                if not st["set_up"]:
                    print("No demo technician. Make one with --code ABCD-EFGH.")
                else:
                    state = "on" if st["active"] and st["code"] else "off"
                    print(f"Demo technician: {st['name']}  ({state})")
                    print(f"  Setup code: {st['code'] or '(cleared)'}")
                    print(f"  Invented jobs present: {'yes' if st['has_jobs'] else 'no'}")
        return

    with SessionLocal() as db:
        if args.cmd == "list-dispatchers":
            for u in db.scalars(select(User).order_by(User.id)):
                print(f"{u.id}\t{u.email}\t{u.name}\t{u.role}\t{'active' if u.is_active else 'disabled'}")
            return
        exists = db.scalar(select(User).where(func.lower(User.email) == args.email.lower())) is not None
    if args.cmd == "create-dispatcher" and exists:
        sys.exit("A dispatcher with that email already exists.")
    if args.cmd != "create-dispatcher" and not exists:
        sys.exit("No dispatcher with that email.")

    # Ask for the password with no database session open. Someone typing at a prompt can easily
    # take longer than idle_in_transaction_session_timeout (10 min), and the dead connection then
    # fails to roll back, burying the real message under a page of traceback.
    new_password = ask_password() if args.cmd in ("create-dispatcher", "set-password") else None

    with SessionLocal() as db:
        user = db.scalar(select(User).where(func.lower(User.email) == args.email.lower()))
        if args.cmd == "create-dispatcher":
            role = "owner" if args.owner else "dispatcher"
            db.add(User(name=args.name, email=args.email.lower(), role=role,
                        password_hash=hash_password(new_password)))
            db.commit()
            print(f"Created {role} {args.email}")
        elif args.cmd == "set-role":
            user.role = args.role
            db.commit()
            print(f"{user.email} is now {args.role}.")
        elif args.cmd == "set-password":
            user.password_hash = hash_password(new_password)
            user.is_active = True
            db.commit()
            print("Password updated.")
        elif args.cmd == "disable-dispatcher":
            user.is_active = False
            db.commit()
            print("Dispatcher disabled.")


if __name__ == "__main__":
    main()
