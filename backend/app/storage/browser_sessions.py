"""Opaque database sessions and OWASP synchronizer-token CSRF protection.

No signing scheme, IP binding, client-selected scope, or in-memory session store.
CSRF tokens are independent random values, stable for the session's lifetime.
"""

import hashlib
import re
import secrets
from datetime import UTC, timedelta
from uuid import uuid4

from fastapi import HTTPException, Request, Response
from sqlalchemy import func, select

from app.config import Settings
from app.database import SessionLocal
from app.models.browser_session import BrowserSession
from app.storage.access import AccessContext, Principal

TOKEN = re.compile(r"[A-Za-z0-9_-]{43}\Z")
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def access_error(code="session_required"):
    return HTTPException(
        401,
        {
            "code": code,
            "message": (
                "Browser access expired or is unavailable. Reload to open a fresh workspace; "
                "the pending action was not retried."
            ),
        },
    )


def require_origin(request: Request, settings: Settings) -> None:
    # Configuration is authoritative, including behind a proxy. Never derive trust
    # from Host, X-Forwarded-Host, Referer, or caller-supplied workspace values.
    if request.headers.get("origin") not in settings.browser_session_trusted_origins:
        raise HTTPException(403, {"code": "untrusted_origin", "message": "Untrusted origin."})


def credential_hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("ascii")).hexdigest()


def _lookup(session, secret):
    if not secret or not TOKEN.fullmatch(secret):
        return None
    return session.scalar(
        select(BrowserSession)
        .where(BrowserSession.credential_hash == credential_hash(secret))
        .with_for_update()
    )


def _valid(record, now):
    return (
        record is not None
        and record.revoked_at is None
        and now < record.expires_at
        and now < record.absolute_expires_at
    )


def _renew(record, now, settings):
    record.last_activity_at = now
    record.expires_at = min(
        now + timedelta(days=settings.browser_session_idle_days), record.absolute_expires_at
    )


def _cookie(response, record, secret, now, settings):
    response.set_cookie(
        settings.browser_session_cookie_name,
        secret,
        secure=settings.browser_session_secure_cookie,
        httponly=True,
        samesite="lax",
        path="/",
        expires=record.expires_at.astimezone(UTC),
        max_age=max(0, int((record.expires_at - now).total_seconds())),
    )
    response.headers["Cache-Control"] = "no-store"


def bootstrap(request: Request, response: Response, settings: Settings) -> dict:
    require_origin(request, settings)
    secret = request.cookies.get(settings.browser_session_cookie_name)
    with SessionLocal.begin() as session:
        record = _lookup(session, secret)
        now = session.scalar(select(func.clock_timestamp()))
        fresh = not _valid(record, now)
        if fresh:
            secret = secrets.token_urlsafe(32)  # 256 bits; only the verifier is stored.
            record = BrowserSession(
                id=str(uuid4()),
                credential_hash=credential_hash(secret),
                csrf_token=secrets.token_urlsafe(32),
                project_id="browser_" + uuid4().hex,
                subject="browser:" + str(uuid4()),
                created_at=now,
                last_activity_at=now,
                absolute_expires_at=now + timedelta(days=settings.browser_session_absolute_days),
            )
            session.add(record)
        _renew(record, now, settings)
        session.flush()
        result = {
            "subject": record.subject,
            "project_id": record.project_id,
            "csrf_token": record.csrf_token,
            "new_workspace": fresh,
        }
        _cookie(response, record, secret, now, settings)
    return result


def authenticate(request: Request, response: Response, settings: Settings) -> AccessContext:
    with SessionLocal.begin() as session:
        secret = request.cookies.get(settings.browser_session_cookie_name)
        record = _lookup(session, secret)
        now = session.scalar(select(func.clock_timestamp()))
        if not _valid(record, now):
            raise access_error()
        if request.method not in SAFE_METHODS:
            require_origin(request, settings)
            supplied = request.headers.get("x-csrf-token", "")
            if not TOKEN.fullmatch(supplied) or not secrets.compare_digest(
                record.csrf_token, supplied
            ):
                raise HTTPException(403, {"code": "csrf_failed", "message": "Invalid CSRF token."})
        # Only session lifecycle metadata changes during reads, never user evidence.
        _renew(record, now, settings)
        access = AccessContext(Principal(record.subject, record.project_id))
        _cookie(response, record, secret, now, settings)
    return access
