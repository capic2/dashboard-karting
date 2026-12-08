from __future__ import annotations

from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request, status

from .config import settings


def issue_token(email: str) -> str:
    expires = datetime.now(timezone.utc) + timedelta(hours=12)
    return jwt.encode({"sub": email, "exp": expires}, settings.jwt_secret, algorithm="HS256")


def verify_password(candidate: str) -> bool:
    configured = settings.admin_password.encode()
    try:
        return bcrypt.checkpw(candidate.encode(), configured)
    except ValueError:
        return candidate == settings.admin_password


def require_auth(request: Request) -> str:
    token = request.cookies.get("karting_token")
    if not token:
        authorization = request.headers.get("authorization", "")
        token = authorization.removeprefix("Bearer ") if authorization.startswith("Bearer ") else ""
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Connexion requise")
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
        return str(payload["sub"])
    except (jwt.PyJWTError, KeyError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expirée") from None


AuthUser = Depends(require_auth)
