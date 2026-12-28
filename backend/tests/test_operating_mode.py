"""Persisted closed-beta / commercial operating mode. Disposable fixtures only."""

from __future__ import annotations

import uuid

from app import config
from app.db import SessionLocal
from app.models import AdminAuditLog, BetaPolicyConfig, CreditAccount, CreditLedgerEntry, Profile
from app.services import beta_policy
from tests.conftest import mint_token


def _h(user: uuid.UUID) -> dict:
    return {"Authorization": f"Bearer {mint_token(user)}"}


def _admin(monkeypatch, user: uuid.UUID) -> dict:
    monkeypatch.setattr(config, "ADMIN_USER_IDS", frozenset({str(user).lower()}))
    monkeypatch.setattr(config, "ADMIN_EMAILS", frozenset())
    return _h(user)


def _balance(uid: uuid.UUID) -> int:
    db = SessionLocal()
    try:
        acct = db.get(CreditAccount, uid)
        return int(acct.balance) if acct else 0
    finally:
        db.close()


def _set_balance(uid: uuid.UUID, amount: int) -> None:
    db = SessionLocal()
    try:
        acct = db.get(CreditAccount, uid)
        if acct is None:
            acct = CreditAccount(user_id=uid, balance=amount, version=1)
            db.add(acct)
        else:
            acct.balance = amount
        db.commit()
    finally:
        db.close()


def test_default_mode_is_commercial_without_auto_admission(client, monkeypatch, user_a, user_b):
    headers = _admin(monkeypatch, user_b)
    client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "commercial", "confirm": True})
    plans = client.get("/api/plans").json()
    assert plans["operating_mode"] == "commercial"
    assert plans["charging_enabled"] is False
    assert plans["billing_available"] is False
    console = client.get("/api/admin/beta", headers=headers)
    assert console.status_code == 200
    body = console.json()
    assert body["operating_mode"]["operating_mode"] == "commercial"
    assert body["operating_mode"]["admission_required"] is False
    assert body["operating_mode"]["checkout_enabled"] is False
    assert body["operating_mode"]["payment_readiness"]["missing"]
    db = SessionLocal()
    try:
        profile = db.get(Profile, user_a)
        assert profile is None or profile.beta_status in (None, "pending", "registered")
        assert db.query(BetaPolicyConfig).count() in (0, 1)
    finally:
        db.close()


def test_non_admin_cannot_change_operating_mode(client, monkeypatch, user_a, user_b):
    _admin(monkeypatch, user_b)
    denied = client.post(
        "/api/admin/beta/operating-mode",
        headers=_h(user_a),
        json={"mode": "closed_beta", "confirm": True},
    )
    assert denied.status_code == 404


def test_mode_change_requires_confirmation_and_is_audited(client, monkeypatch, user_b):
    headers = _admin(monkeypatch, user_b)
    client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "commercial", "confirm": True})
    refused = client.post(
        "/api/admin/beta/operating-mode",
        headers=headers,
        json={"mode": "closed_beta", "confirm": False},
    )
    assert refused.status_code == 400
    preview = client.post(
        "/api/admin/beta/operating-mode/preview",
        headers=headers,
        json={"mode": "closed_beta"},
    )
    assert preview.status_code == 200
    assert preview.json()["target_mode"] == "closed_beta"
    changed = client.post(
        "/api/admin/beta/operating-mode",
        headers=headers,
        json={"mode": "closed_beta", "confirm": True},
    )
    assert changed.status_code == 200
    effective = changed.json()["effective"]
    assert effective["operating_mode"] == "closed_beta"
    assert effective["admission_required"] is True
    assert effective["credits_enforced"] is True
    assert effective["checkout_enabled"] is False
    db = SessionLocal()
    try:
        row = db.query(AdminAuditLog).filter(AdminAuditLog.action == "operating_mode_change").order_by(AdminAuditLog.created_at.desc()).first()
        assert row is not None
        assert str(user_b) in (row.actor_user_id or "")
        assert "closed_beta" in (row.detail_json or "")
    finally:
        db.close()
    restored = client.post(
        "/api/admin/beta/operating-mode",
        headers=headers,
        json={"mode": "commercial", "confirm": True},
    )
    assert restored.status_code == 200
    assert restored.json()["effective"]["operating_mode"] == "commercial"


def test_closed_beta_enforces_admission_and_grants_once(client, monkeypatch, user_a, user_b):
    headers = _admin(monkeypatch, user_b)
    client.get("/api/me", headers=_h(user_a))
    assert client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "closed_beta", "confirm": True}).status_code == 200
    pending = client.get("/api/credits", headers=_h(user_a)).json()
    assert pending["beta_access"]["can_execute_research"] is False
    admitted = client.post(f"/api/admin/beta/users/{user_a}/admit", headers=headers, json={"note": "fixture"})
    assert admitted.status_code == 200
    first_grant = admitted.json()["initial_credits_granted"]
    assert first_grant > 0
    balance = _balance(user_a)
    again = client.post(f"/api/admin/beta/users/{user_a}/admit", headers=headers, json={"note": "retry"})
    assert again.status_code == 200
    assert again.json()["initial_credits_granted"] == 0
    assert _balance(user_a) == balance
    assert client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "commercial", "confirm": True}).status_code == 200
    assert _balance(user_a) == balance
    assert client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "closed_beta", "confirm": True}).status_code == 200
    assert _balance(user_a) == balance
    db = SessionLocal()
    try:
        grants = (
            db.query(CreditLedgerEntry)
            .filter(CreditLedgerEntry.user_id == user_a, CreditLedgerEntry.reason == "beta_initial_grant")
            .count()
        )
        assert grants == 1
    finally:
        db.close()
    client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "commercial", "confirm": True})


def test_commercial_transition_preserves_balances_and_skips_new_beta_grants(client, monkeypatch, user_a, user_b):
    headers = _admin(monkeypatch, user_b)
    client.get("/api/me", headers=_h(user_a))
    _set_balance(user_a, 42)
    assert client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "commercial", "confirm": True}).status_code == 200
    admitted = client.post(f"/api/admin/beta/users/{user_a}/admit", headers=headers, json={"note": "commercial"})
    assert admitted.status_code == 200
    assert admitted.json()["initial_credits_granted"] == 0
    assert _balance(user_a) == 42
    access = client.get("/api/credits", headers=_h(user_a)).json()["beta_access"]
    assert access["can_execute_research"] is True


def test_commercial_mode_is_not_fully_operational_without_billing(client, monkeypatch, user_b):
    headers = _admin(monkeypatch, user_b)
    monkeypatch.setattr(config, "BILLING_MODE", "off")
    changed = client.post(
        "/api/admin/beta/operating-mode",
        headers=headers,
        json={"mode": "commercial", "confirm": True},
    )
    assert changed.status_code == 200
    effective = changed.json()["effective"]
    assert effective["commercial_requested"] is True
    assert effective["payments_operational"] is False
    assert effective["checkout_enabled"] is False
    codes = {item["code"] for item in effective["payment_readiness"]["missing"]}
    assert "billing_mode_off" in codes
    checkout = client.post(
        "/api/billing/checkout",
        headers=headers,
        json={"kind": "topup", "item_id": "extra", "country": "CH"},
    )
    assert checkout.status_code in (400, 403, 404, 503)
    assert checkout.status_code != 200


def test_purchase_pause_and_research_pause_survive_mode_changes(client, monkeypatch, user_a, user_b):
    headers = _admin(monkeypatch, user_b)
    client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "commercial", "confirm": True})
    paused = client.put("/api/admin/beta/purchases", headers=headers, json={"paused": True})
    assert paused.status_code == 200
    assert paused.json()["effective"]["pause_new_purchases"] is True
    assert paused.json()["effective"]["checkout_enabled"] is False
    policy = client.put(
        "/api/admin/beta/policy",
        headers=headers,
        json={"pause_new_research": True},
    )
    assert policy.status_code == 200
    assert policy.json()["policy"]["pause_new_research"] is True
    assert client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "closed_beta", "confirm": True}).status_code == 200
    console = client.get("/api/admin/beta", headers=headers).json()
    assert console["policy"]["pause_new_research"] is True
    assert console["operating_mode"]["pause_new_purchases"] is True
    db = SessionLocal()
    try:
        from fastapi import HTTPException

        try:
            beta_policy.enforce_research_submission(db, str(user_a), tool="trainer")
            raise AssertionError("research pause must remain effective")
        except HTTPException as exc:
            assert exc.status_code == 503
            assert exc.detail["code"] == "global_research_paused"
    finally:
        db.close()
    client.put("/api/admin/beta/policy", headers=headers, json={"pause_new_research": False})
    client.put("/api/admin/beta/purchases", headers=headers, json={"paused": False})
    client.post("/api/admin/beta/operating-mode", headers=headers, json={"mode": "commercial", "confirm": True})


def test_invalid_mode_is_rejected(client, monkeypatch, user_b):
    headers = _admin(monkeypatch, user_b)
    bad = client.post(
        "/api/admin/beta/operating-mode/preview",
        headers=headers,
        json={"mode": "staging"},
    )
    assert bad.status_code == 400
