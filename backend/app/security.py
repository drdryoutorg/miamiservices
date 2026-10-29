import hashlib
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import User

COOKIE = "mr_session"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode())
    except ValueError:
        return False


def password_stamp(user: User) -> str:
    """Changes whenever the password changes, so a reset logs out every existing session."""
    return hashlib.sha256(user.password_hash.encode()).hexdigest()[:16]


def make_session(user: User) -> str:
    payload = {
        "sub": str(user.id),
        "pw": password_stamp(user),
        "exp": datetime.now(timezone.utc) + timedelta(hours=settings.session_hours),
    }
    return jwt.encode(payload, settings.secret_key, algorithm="HS256")


def require_owner_role(user: User) -> User:
    if user.role != "owner":
        raise HTTPException(status_code=403, detail="Only the owner account can do this.")
    return user


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(status_code=401, detail="Log in to continue.")
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Your session expired. Log in again.")
    user = db.get(User, int(payload["sub"]))
    if not user or not user.is_active or payload.get("pw") != password_stamp(user):
        raise HTTPException(status_code=401, detail="Log in to continue.")
    return user


def confirm_password(user: User, password: str, request) -> None:
    """Second check before deleting anything: the logged-in person types their password again."""
    from .ratelimit import limit
    limit(request, f"confirm-{user.id}", 8, 600, "Too many attempts. Wait 10 minutes and try again.")
    if not verify_password(password, user.password_hash):
        raise HTTPException(status_code=403, detail="That password isn't right.")


def current_owner(user: User = Depends(current_user)) -> User:
    return require_owner_role(user)
