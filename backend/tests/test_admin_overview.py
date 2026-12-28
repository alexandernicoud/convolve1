"""Administrator console: access by user id or a confirmed token email."""

from __future__ import annotations

import uuid

from app import config
from app.db import SessionLocal
from app.models import PipelineRun
from app.services import contact, feedback
from tests.conftest import mint_token
from tests.test_feedback_contact import ANSWERS

ADMIN_EMAIL = "founder@example.com"
CONFIRMED = "2020-01-01T00:00:00Z"


def _h(user: uuid.UUID, **claims) -> dict:
    return {"Authorization": f"Bearer {mint_token(user, **claims)}"}


def _admin(user: uuid.UUID, **claims) -> dict:
    merged = {"email": ADMIN_EMAIL, "email_confirmed_at": CONFIRMED, **claims}
    return _h(user, **merged)


def test_overview_is_hidden_from_everyone_but_a_confirmed_admin_email(client, monkeypatch, user_a, user_b):
    monkeypatch.setattr(config, "ADMIN_EMAILS", frozenset({ADMIN_EMAIL}))
    assert client.get("/api/admin/overview", headers=_h(user_a)).status_code == 404
    assert client.get("/api/admin/overview", headers=_h(user_b, email=ADMIN_EMAIL)).status_code == 404
    assert client.get("/api/admin/overview", headers=_h(
        user_b, email=ADMIN_EMAIL, user_metadata={"email_verified": True},
    )).status_code == 404
    assert client.get("/api/admin/overview", headers=_h(
        user_b, email="founder@example.com.evil", email_confirmed_at=CONFIRMED,
    )).status_code == 404
    assert client.get("/api/admin/overview").status_code == 401
    assert client.get("/api/admin/overview", headers=_admin(user_b, email=ADMIN_EMAIL.upper())).status_code == 200
    assert client.get("/api/admin/overview", headers=_admin(
        user_b, user_metadata={"email_verified": False},
    )).status_code == 200


def test_listed_user_id_is_admin_without_an_email(client, monkeypatch, user_b):
    monkeypatch.setattr(config, "ADMIN_USER_IDS", frozenset({str(user_b).lower()}))
    monkeypatch.setattr(config, "ADMIN_EMAILS", frozenset())
    body = client.get("/api/me", headers=_h(user_b, user_metadata={"email_verified": False})).json()
    assert body["is_admin"] is True
    assert client.get("/api/admin/overview", headers=_h(user_b)).status_code == 200


def test_me_reports_admin_only_for_the_admin(client, monkeypatch, user_a, user_b):
    monkeypatch.setattr(config, "ADMIN_EMAILS", frozenset({ADMIN_EMAIL}))
    assert client.get("/api/me", headers=_h(user_a)).json()["is_admin"] is False
    assert client.get("/api/me", headers=_h(user_b, email=ADMIN_EMAIL)).json()["is_admin"] is False
    assert client.get("/api/me", headers=_admin(user_b)).json()["is_admin"] is True


def test_admin_email_also_opens_feedback_and_contact(client, monkeypatch, user_b):
    monkeypatch.setattr(config, "ADMIN_EMAILS", frozenset({ADMIN_EMAIL}))
    h = _admin(user_b)
    assert client.get("/api/admin/feedback", headers=h).status_code == 200
    assert client.get("/api/admin/contact", headers=h).status_code == 200


def test_admin_account_has_no_beta_limits(client, monkeypatch, user_a, user_b):
    import pytest
    from fastapi import HTTPException

    from app.services import beta_limits, research_jobs, unlimited

    monkeypatch.setattr(config, "ADMIN_USER_IDS", frozenset({str(user_b).lower()}))
    monkeypatch.setattr(config, "ADMIN_EMAILS", frozenset({ADMIN_EMAIL}))
    monkeypatch.setattr(config, "FREE_BETA", True)
    monkeypatch.setattr(config, "RESEARCH_MAX_RUNS_PER_DAY", 1)
    unlimited.clear_cache()
    client.get("/api/me", headers=_h(user_a))
    client.get("/api/me", headers=_h(user_b, email=ADMIN_EMAIL))
    db = SessionLocal()
    try:
        for i, uid in enumerate((user_a, user_b)):
            db.add(PipelineRun(id=f"run-limit-{i}", user_id=uid, tool="training-chart-generator", status="succeeded"))
        db.commit()
    finally:
        db.close()

    assert unlimited.is_unlimited(user_b) and not unlimited.is_unlimited(user_a)
    beta_limits.check_generator("A,B,C,D,E,F,G", 100_000, 1024, str(user_b))
    with pytest.raises(HTTPException):
        beta_limits.check_generator("A,B,C,D,E,F,G", 100_000, 1024, str(user_a))
    research_jobs.check_daily_limit(str(user_b), "training-chart-generator")
    with pytest.raises(research_jobs.AdmissionError):
        research_jobs.check_daily_limit(str(user_a), "training-chart-generator")
    unlimited.clear_cache()


def test_overview_lists_accounts_activity_and_inbox(client, monkeypatch, user_a, user_b):
    monkeypatch.setattr(config, "ADMIN_EMAILS", frozenset({ADMIN_EMAIL}))
    client.get("/api/me", headers=_h(user_a))  # creates the profile, as a first visit does
    db = SessionLocal()
    try:
        db.add(PipelineRun(id="run-admin-1", user_id=user_a, tool="trainer", status="succeeded"))
        db.add(PipelineRun(id="run-admin-2", user_id=user_a, tool="backtester", status="failed", error_summary="boom"))
        db.commit()
    finally:
        db.close()
    feedback.submit(str(user_a), ANSWERS)
    contact.submit(name="Ann", email="ann@example.com", message="Hello there, a question about Convolve.", topic="question",
                   website="", elapsed_ms=5000, ip="1.2.3.4", user_id=None)

    body = client.get("/api/admin/overview", headers=_admin(user_b)).json()
    me = next(u for u in body["users"] if u["id"] == str(user_a))
    assert me["email"] == f"{user_a.hex[:8]}@test.local"
    assert me["runs"] == 2 and me["runs_succeeded"] == 1 and me["runs_failed"] == 1 and me["feedback_done"] is True
    assert me["runs_completed"] == 0
    assert body["totals"]["feedback"] == 1 and body["totals"]["contact_messages"] == 1
    assert len(body["signups_daily"]) == 30
    assert {t["tool"] for t in body["tools"]} >= {"trainer", "backtester"}
    failed = next(r for r in body["recent_runs"] if r["id"] == "run-admin-2")
    assert failed["error"] == "boom" and failed["email"] == me["email"]
