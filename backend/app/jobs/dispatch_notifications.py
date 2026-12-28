"""Bounded CLI job for processing pending external notification deliveries (D9).

    python -m app.jobs.dispatch_notifications

Safe by default: when ``NOTIFICATIONS_DISPATCH_ENABLED`` is false or the email provider
is ``disabled``, no external hosts are contacted and no local preview is reported as delivered.
"""

from __future__ import annotations

import json
import logging
import sys

from app.config import configure_logging
from app.db import SessionLocal, init_db
from app.services.notification_dispatcher import process_pending_deliveries

logger = logging.getLogger(__name__)


def dispatch_notifications_once() -> dict[str, int]:
    db = SessionLocal()
    try:
        return process_pending_deliveries(db)
    finally:
        db.close()


def main() -> int:
    configure_logging()
    init_db()
    summary = dispatch_notifications_once()
    print(json.dumps(summary, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
