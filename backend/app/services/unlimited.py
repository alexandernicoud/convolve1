"""Accounts exempt from beta limits, queue caps, the questionnaire gate and size limits.

Admins are ``ADMIN_USER_IDS``, or a profile email that exactly matches ``ADMIN_EMAILS`` and is
confirmed in ``auth.users``. The profile email is copied from the signed token. Editable metadata
is not an authority. Checked without a request because queue pumps run outside one.
"""

from __future__ import annotations

import threading
import time
import uuid
from contextvars import ContextVar
from typing import Dict, Optional, Tuple

from app import config

_TTL_SECONDS = 300.0
_cache: Dict[str, Tuple[float, bool]] = {}
_lock = threading.Lock()
_request_admin: ContextVar[Optional[Tuple[str, bool]]] = ContextVar("convolve_request_admin", default=None)


def remember_request_admin(user_id: Optional[object], is_admin: bool) -> None:
    """Bind the request-authoritative administrator decision for this task."""
    if not user_id:
        _request_admin.set(None)
        return
    _request_admin.set((str(user_id).lower(), bool(is_admin)))


def clear_request_admin() -> None:
    _request_admin.set(None)


def is_unlimited(user_id: Optional[object]) -> bool:
    if not user_id:
        return False
    key = str(user_id).lower()
    request_admin = _request_admin.get()
    if request_admin and request_admin[0] == key:
        return request_admin[1]
    if key in config.ADMIN_USER_IDS:
        return True
    if not config.ADMIN_EMAILS:
        return False
    now = time.monotonic()
    with _lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < _TTL_SECONDS:
            return hit[1]
    result, cacheable = _email_is_admin(key)
    if cacheable:
        with _lock:
            _cache[key] = (now, result)
    return result


def _email_is_admin(user_id: str) -> Tuple[bool, bool]:
    """Return (is admin by confirmed email, whether that answer may be cached)."""
    from app.auth import account_email_confirmed
    from app.db import SessionLocal
    from app.models import Profile

    try:
        uid = uuid.UUID(user_id)
    except (ValueError, TypeError):
        return False, True
    db = SessionLocal()
    try:
        row = db.get(Profile, uid)
        email = (row.email or "").strip().lower() if row else ""
        if not email:
            try:
                from sqlalchemy import text

                found = db.execute(text("SELECT email FROM auth.users WHERE id = :id"), {"id": str(uid)}).scalar()
                email = str(found or "").strip().lower()
            except Exception:
                email = ""
    except Exception:
        return False, False
    finally:
        db.close()
    if not email or email not in config.ADMIN_EMAILS:
        return False, True
    confirmed = account_email_confirmed(user_id)
    if confirmed is None:
        return False, False
    return confirmed, True


def clear_cache() -> None:
    with _lock:
        _cache.clear()
