"""U7: durable operation identity, duplicate prevention, read-only reconciliation.

Uses disposable test DB only (CONVOLVE_TEST=1). Never dispatches workers.
"""

from __future__ import annotations

import uuid

import pytest
from fastapi import HTTPException

from app import config, pricing
from app.main import register_run
from app.services import credits
from tests.test_credits import _balance
from tests.test_isolation import _auth


@pytest.fixture
def enforce(monkeypatch):
    monkeypatch.setattr(config, "CREDITS_MODE", "enforce")


class _Req:
    def __init__(self, **headers: str):
        self.headers = {k.lower(): v for k, v in headers.items()}


def test_duplicate_idempotency_key_returns_same_run_and_charges_once(enforce, client, user_a):
    _auth(client, user_a)
    q = pricing.quote("analysis")
    key = f"u7-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    first = f"u7_{uuid.uuid4().hex[:10]}"
    register_run(first, "analysis", "/x", user_id=str(user_a), price=q, http_request=req, params={"dataset": "a"})
    bal_after = _balance(user_a)
    with pytest.raises(HTTPException) as exc:
        register_run(
            f"u7_{uuid.uuid4().hex[:10]}",
            "analysis",
            "/x",
            user_id=str(user_a),
            price=q,
            http_request=req,
            params={"dataset": "a"},
        )
    assert exc.value.status_code == 409
    assert exc.value.detail["code"] == "duplicate_submission"
    assert exc.value.detail["run_id"] == first
    assert _balance(user_a) == bal_after


def test_payload_mismatch_does_not_silently_rerun(enforce, client, user_a):
    _auth(client, user_a)
    q = pricing.quote("analysis")
    key = f"u7-mm-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    first = f"u7_{uuid.uuid4().hex[:10]}"
    register_run(first, "analysis", "/x", user_id=str(user_a), price=q, http_request=req, params={"dataset": "a"})
    with pytest.raises(HTTPException) as exc:
        register_run(
            f"u7_{uuid.uuid4().hex[:10]}",
            "analysis",
            "/x",
            user_id=str(user_a),
            price=q,
            http_request=req,
            params={"dataset": "b"},
        )
    assert exc.value.status_code == 409
    assert exc.value.detail["code"] == "operation_payload_mismatch"
    assert exc.value.detail["run_id"] == first


def test_reconcile_operation_is_read_only(enforce, client, user_a):
    _auth(client, user_a)
    q = pricing.quote("analysis")
    key = f"u7-rec-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7_{uuid.uuid4().hex[:10]}"
    register_run(run_id, "analysis", "/x", user_id=str(user_a), price=q, http_request=req, params={"dataset": "a"})
    bal = _balance(user_a)
    resolved = credits.resolve_operation(user_a, key)
    assert resolved["outcome"] == "accepted"
    assert resolved["run_id"] == run_id
    assert resolved["charged"] is True
    assert _balance(user_a) == bal
    missing = credits.resolve_operation(user_a, f"missing-{uuid.uuid4().hex}")
    assert missing["outcome"] == "unresolved"
    assert missing["run_id"] is None
    assert _balance(user_a) == bal


def test_account_isolation_on_reconcile(enforce, client, user_a, user_b):
    _auth(client, user_a)
    q = pricing.quote("analysis")
    key = f"u7-iso-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7_{uuid.uuid4().hex[:10]}"
    register_run(run_id, "analysis", "/x", user_id=str(user_a), price=q, http_request=req)
    other = credits.resolve_operation(user_b, key)
    assert other["outcome"] == "unresolved"
    assert other["run_id"] is None


def test_stale_in_memory_all_runs_never_shadows_terminal_db_status(enforce, client, user_a):
    """Completed runs whose runner wrote terminal state to pipeline_runs must never reappear as running."""
    from app import main as app_main
    from app.ownership import update_pipeline_run_state

    headers = _auth(client, user_a)
    run_id = str(uuid.uuid4())
    key = f"u7-bt-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    q = pricing.quote("backtester", {"dataset_images": 100, "sample_size": "all", "engine": "v2"})
    register_run(
        run_id,
        "backtester",
        f"/tools/backtester/runs/{run_id}",
        user_id=str(user_a),
        price=q,
        http_request=req,
        params={"dataset_id": "ds-1", "position_size_pct": 20.0},
    )
    # Simulate a runner that updates pipeline_runs directly without updating main.all_runs.
    assert app_main.all_runs[run_id].status == "running"
    update_pipeline_run_state(
        run_id,
        status="succeeded",
        progress=1.0,
        stage="succeeded",
        message="Completed successfully",
    )

    # /runs, /runs/active, and /runs/{id} must all observe terminal "succeeded".
    active = client.get("/runs/active", headers=headers)
    assert active.status_code == 200
    assert all(r["id"] != run_id for r in active.json()["runs"])

    listed = client.get("/runs", headers=headers)
    assert listed.status_code == 200
    match = next((r for r in listed.json()["runs"] if r["id"] == run_id), None)
    assert match is not None
    assert match["status"] == "succeeded"

    single = client.get(f"/runs/{run_id}", headers=headers)
    assert single.status_code == 200
    assert single.json()["status"] == "succeeded"

