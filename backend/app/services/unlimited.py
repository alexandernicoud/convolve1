"""Accounts exempt from beta limits, queue caps, the questionnaire gate and size limits.

Admins are ``ADMIN_USER_IDS``, or a profile email that exactly matches ``ADMIN_EMAILS`` and is
confirmed in ``auth.users``. The profile email is copied from the signed token. Editable metadata
is not an authority. Checked without a request because queue pumps run outside one.
"""

from __future__ import annotations

import threading
import time
import uuid
from typing import Dict, Optional, Tuple

from app import config

_TTL_SECONDS = 300.0
_cache: Dict[str, Tuple[float, bool]] = {}
_lock = threading.Lock()


def is_unlimited(user_id: Optional[object]) -> bool:
    if not user_id:
        return False
    key = str(user_id).lower()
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
