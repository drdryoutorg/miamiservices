from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..models import User
from ..ratelimit import limit
from ..schemas import LoginIn
from ..security import COOKIE, current_user, make_session, verify_password

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/login")
def login(data: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    limit(request, "login", 10, 600, "Too many login attempts. Wait 10 minutes and try again.")
    user = db.scalar(select(User).where(func.lower(User.email) == data.email.lower()))
    if not user or not user.is_active or not verify_password(data.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Email or password is incorrect.")
    response.set_cookie(
        COOKIE, make_session(user), httponly=True, secure=settings.cookie_secure,
        samesite="lax", max_age=settings.session_hours * 3600, path="/",
    )
    return {"id": user.id, "name": user.name, "email": user.email, "role": user.role}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
def me(user: User = Depends(current_user)):
    return {"id": user.id, "name": user.name, "email": user.email, "role": user.role}
