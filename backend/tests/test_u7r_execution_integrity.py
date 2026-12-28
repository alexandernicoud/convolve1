"""U7-R: durable enqueue intent, undelivered heal, reconcile enrichment, recovery.

Uses disposable test DB only (CONVOLVE_TEST=1). Never dispatches real workers.
"""

from __future__ import annotations

import json
import time
import uuid
import pytest
from fastapi import HTTPException

from app import config, pricing
from app.db import SessionLocal
from app.main import register_run
from app.models import PipelineRun
from app.ownership import update_pipeline_run_state
from app.services import credits, research_jobs, trainer_jobs
from tests.test_credits import _balance
from tests.test_isolation import _auth


@pytest.fixture
def enforce(monkeypatch):
    monkeypatch.setattr(config, "CREDITS_MODE", "enforce")


class _Req:
    def __init__(self, **headers: str):
        self.headers = {k.lower(): v for k, v in headers.items()}


def _set_extra(run_id: str, extra: dict, *, status="queued", worker_id=None, created_offset_s=0.0):
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        assert row is not None
        row.extra_json = json.dumps(extra)
        row.status = status
        row.worker_id = worker_id
        if created_offset_s:
            # SQLite stores naive timestamps; shift via epoch patch on heal age path.
            row.created_at = row.created_at  # keep; age mocked in tests via grace=0
        db.add(row)
        db.commit()
    finally:
        db.close()


def test_duplicate_charge_still_once_with_fingerprint(enforce, client, user_a):
    _auth(client, user_a)
    q = pricing.quote("analysis")
    key = f"u7r-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    first = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(
        first,
        "analysis",
        "/x",
        user_id=str(user_a),
        price=q,
        http_request=req,
        params={"dataset_id": "d1", "model_id": "m1"},
    )
    bal = _balance(user_a)
    with pytest.raises(HTTPException) as exc:
        register_run(
            f"u7r_{uuid.uuid4().hex[:10]}",
            "analysis",
            "/x",
            user_id=str(user_a),
            price=q,
            http_request=req,
            params={"dataset_id": "d1", "model_id": "m1"},
        )
    assert exc.value.detail["code"] == "duplicate_submission"
    assert _balance(user_a) == bal


def test_payload_mismatch_analysis_params(enforce, client, user_a):
    _auth(client, user_a)
    q = pricing.quote("analysis")
    key = f"u7r-mm-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    first = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(
        first,
        "analysis",
        "/x",
        user_id=str(user_a),
        price=q,
        http_request=req,
        params={"dataset_id": "d1"},
    )
    with pytest.raises(HTTPException) as exc:
        register_run(
            f"u7r_{uuid.uuid4().hex[:10]}",
            "analysis",
            "/x",
            user_id=str(user_a),
            price=q,
            http_request=req,
            params={"dataset_id": "d2"},
        )
    assert exc.value.detail["code"] == "operation_payload_mismatch"
    assert exc.value.detail["run_id"] == first


def test_queued_registration_does_not_set_host_pid(enforce, client, user_a):
    _auth(client, user_a)
    q = pricing.quote("training-chart-generator", {"symbols": ["AAPL"], "charts_per_label": 10, "image_dimension": 224})
    key = f"u7r-q-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(
        run_id,
        "training-chart-generator",
        "/tools/generator",
        user_id=str(user_a),
        status="queued",
        price=q,
        http_request=req,
        params={"symbols": ["AAPL"]},
    )
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        assert row is not None
        assert row.status == "queued"
        assert row.worker_id is None
    finally:
        db.close()


def test_heal_undelivered_fails_missing_payload_after_grace(enforce, client, user_a, monkeypatch):
    _auth(client, user_a)
    monkeypatch.setattr(research_jobs, "enabled", lambda: True)
    monkeypatch.setattr(research_jobs, "UNDELIVERED_GRACE_SECONDS", 0)
    q = pricing.quote("labeling-optimizer")
    key = f"u7r-heal-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(
        run_id,
        "labeling-optimizer",
        "/tools/optimizer",
        user_id=str(user_a),
        status="queued",
        price=q,
        http_request=req,
        params={"start": "2020-01-01", "end": "2021-01-01"},
    )
    bal_charged = _balance(user_a)
    healed = research_jobs.heal_undelivered()
    assert healed["failed"] >= 1
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        assert row is not None
        assert row.status == "failed"
    finally:
        db.close()
    # Existing refund path should restore credits for failed charged runs.
    assert _balance(user_a) > bal_charged


def test_heal_undelivered_requeues_payload_without_waiting(enforce, client, user_a, monkeypatch):
    _auth(client, user_a)
    monkeypatch.setattr(research_jobs, "enabled", lambda: True)
    monkeypatch.setattr(research_jobs, "UNDELIVERED_GRACE_SECONDS", 0)
    monkeypatch.setattr(research_jobs, "pump_queue", lambda failures=None: [])
    q = pricing.quote("labeling-optimizer")
    key = f"u7r-rq-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(
        run_id,
        "labeling-optimizer",
        "/tools/optimizer",
        user_id=str(user_a),
        status="queued",
        price=q,
        http_request=req,
        params={"start": "2020-01-01", "end": "2021-01-01"},
    )
    _set_extra(
        run_id,
        {research_jobs.JOB_KEY: {"tool": "labeling-optimizer", "payload": {"x": 1}, "requested_at": time.time()}},
        worker_id=None,
    )
    bal = _balance(user_a)
    healed = research_jobs.heal_undelivered()
    assert healed["requeued"] >= 1
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        assert row is not None
        assert row.status == "queued"
        assert row.worker_id == research_jobs.WAITING
    finally:
        db.close()
    assert _balance(user_a) == bal


def test_resolve_operation_reports_dispatch_and_accounting(enforce, client, user_a, monkeypatch):
    _auth(client, user_a)
    monkeypatch.setattr(research_jobs, "enabled", lambda: True)
    q = pricing.quote("labeling-optimizer")
    key = f"u7r-res-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(
        run_id,
        "labeling-optimizer",
        "/tools/optimizer",
        user_id=str(user_a),
        status="queued",
        price=q,
        http_request=req,
        params={"start": "2020-01-01", "end": "2021-01-01"},
    )
    _set_extra(
        run_id,
        {research_jobs.JOB_KEY: {"tool": "labeling-optimizer", "payload": {}, "requested_at": time.time()}},
        worker_id=research_jobs.WAITING,
    )
    bal = _balance(user_a)
    resolved = credits.resolve_operation(user_a, key)
    assert resolved["outcome"] == "accepted"
    assert resolved["run_id"] == run_id
    assert resolved["charged"] is True
    assert resolved["accounting_state"] == "charged"
    assert resolved["dispatch_state"] == "awaiting_dispatch"
    assert resolved["recovery_eligible"] is True
    assert resolved["retention_days"] == 30
    assert _balance(user_a) == bal


def test_safe_redispatch_reuses_run_and_does_not_charge(enforce, client, user_a, monkeypatch):
    _auth(client, user_a)
    monkeypatch.setattr(research_jobs, "enabled", lambda: True)
    monkeypatch.setattr(research_jobs, "pump_queue", lambda failures=None: [])
    q = pricing.quote("labeling-optimizer")
    key = f"u7r-rd-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(
        run_id,
        "labeling-optimizer",
        "/tools/optimizer",
        user_id=str(user_a),
        status="queued",
        price=q,
        http_request=req,
        params={"start": "2020-01-01", "end": "2021-01-01"},
    )
    _set_extra(
        run_id,
        {research_jobs.JOB_KEY: {"tool": "labeling-optimizer", "payload": {}, "requested_at": time.time()}},
        worker_id=None,
    )
    bal = _balance(user_a)
    result = research_jobs.attempt_safe_redispatch(run_id, str(user_a))
    assert result["ok"] is True
    assert result["run_id"] == run_id
    assert _balance(user_a) == bal
    # Ambiguous dispatch (PENDING with execution) must refuse.
    _set_extra(
        run_id,
        {
            research_jobs.JOB_KEY: {
                "tool": "labeling-optimizer",
                "payload": {},
                "requested_at": time.time(),
                "execution": "local/host/1",
                "dispatched_at": time.time(),
            }
        },
        worker_id=research_jobs.PENDING,
    )
    refused = research_jobs.attempt_safe_redispatch(run_id, str(user_a))
    assert refused["ok"] is False
    assert "uncertain" in refused["message"].lower() or "requested" in refused["message"].lower()
    assert _balance(user_a) == bal


def test_refund_idempotent_after_failed_undelivered(enforce, client, user_a):
    _auth(client, user_a)
    q = pricing.quote("analysis")
    key = f"u7r-rf-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(run_id, "analysis", "/x", user_id=str(user_a), price=q, http_request=req, params={"dataset_id": "a"})
    update_pipeline_run_state(run_id, status="failed", progress=0.0, stage="error", message="undelivered")
    bal = _balance(user_a)
    assert credits.refund_run(run_id, "again") is False
    assert _balance(user_a) == bal
    resolved = credits.resolve_operation(user_a, key)
    assert resolved["accounting_state"] == "refunded"


def test_account_isolation_on_safe_redispatch(enforce, client, user_a, user_b, monkeypatch):
    _auth(client, user_a)
    monkeypatch.setattr(research_jobs, "enabled", lambda: True)
    q = pricing.quote("labeling-optimizer")
    key = f"u7r-iso-{uuid.uuid4().hex}"
    req = _Req(**{"Idempotency-Key": key})
    run_id = f"u7r_{uuid.uuid4().hex[:10]}"
    register_run(
        run_id,
        "labeling-optimizer",
        "/tools/optimizer",
        user_id=str(user_a),
        status="queued",
        price=q,
        http_request=req,
        params={"start": "2020-01-01", "end": "2021-01-01"},
    )
    _set_extra(
        run_id,
        {research_jobs.JOB_KEY: {"tool": "labeling-optimizer", "payload": {}, "requested_at": time.time()}},
        worker_id=research_jobs.WAITING,
    )
    other = research_jobs.attempt_safe_redispatch(run_id, str(user_b))
    assert other["ok"] is False
    assert other["run_id"] == run_id


def test_trainer_save_job_payload_sets_waiting(monkeypatch):
    monkeypatch.setattr(trainer_jobs, "job_mode_enabled", lambda: True)
    # Unit-level: classify only (full trainer register needs datasets).
    assert trainer_jobs.classify_dispatch_state(
        {"status": "queued", "worker_id": trainer_jobs.WAITING, "extra": {trainer_jobs.JOB_KEY: {"config": {}}}}
    ) == "awaiting_dispatch"
    assert trainer_jobs.classify_dispatch_state(
        {"status": "queued", "worker_id": None, "extra": {}}
    ) == "registered_undispatched"
