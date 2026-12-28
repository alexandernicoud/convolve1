"""Ownership registration and local disk recovery. Synthetic users only."""

from __future__ import annotations

import json
import shutil
import uuid

import pytest
from fastapi import HTTPException

from app.config import auth_required_from_env
from app.db import SessionLocal
from app.models import PipelineRun, UserDataset, UserModel
from app.ownership import (
    _disk_owned_run_ids,
    heal_pipeline_run_from_disk,
    record_pipeline_run,
    record_user_dataset,
    record_user_model,
)
from app.paths import runs_root


def test_missing_auth_required_fails_closed(monkeypatch):
    monkeypatch.delenv("AUTH_REQUIRED", raising=False)
    assert auth_required_from_env() is True
    monkeypatch.setenv("AUTH_REQUIRED", "   ")
    assert auth_required_from_env() is True
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    assert auth_required_from_env() is False
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    assert auth_required_from_env() is True


def test_dataset_registration_does_not_rewrite_another_account(user_a, user_b):
    dataset_id = f"ds_{uuid.uuid4().hex[:10]}"
    record_user_dataset(dataset_id, str(user_a), source="uploaded", kind="training", path="/owned-by-a")
    record_user_dataset(dataset_id, str(user_a), source="uploaded", kind="training", path="/owned-by-a-again")
    with pytest.raises(HTTPException) as raised:
        record_user_dataset(dataset_id, str(user_b), source="local_disk", kind="validation", path="/stolen")
    assert raised.value.status_code == 404
    db = SessionLocal()
    try:
        row = db.get(UserDataset, dataset_id)
        assert row is not None
        assert uuid.UUID(str(row.user_id)) == user_a
        assert row.path == "/owned-by-a-again"
        assert row.kind == "training"
    finally:
        db.close()


def test_model_registration_does_not_rewrite_another_account(user_a, user_b):
    model_id = f"model_{uuid.uuid4().hex[:10]}"
    record_user_model(model_id, str(user_a), source="uploaded", path="/model-a", extra={"original_filename": "a.keras"})
    record_user_model(model_id, str(user_a), extra={"original_filename": "a.keras", "note": "same-owner"})
    with pytest.raises(HTTPException) as raised:
        record_user_model(model_id, str(user_b), source="trainer", path="/stolen-model")
    assert raised.value.status_code == 404
    db = SessionLocal()
    try:
        row = db.get(UserModel, model_id)
        assert row is not None
        assert uuid.UUID(str(row.user_id)) == user_a
        assert row.path == "/model-a"
        assert row.source == "uploaded"
    finally:
        db.close()


def test_pipeline_run_update_does_not_reassign(user_a, user_b):
    run_id = f"reg_{uuid.uuid4().hex[:10]}"
    record_pipeline_run(run_id, str(user_a), "trainer", status="running")
    with pytest.raises(HTTPException) as raised:
        record_pipeline_run(run_id, str(user_b), "trainer", status="succeeded", message="taken")
    assert raised.value.status_code == 404
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        assert row is not None
        assert uuid.UUID(str(row.user_id)) == user_a
        assert row.status == "running"
        assert row.message != "taken"
    finally:
        db.close()


def _write_run(owner: uuid.UUID | None, run_id: str, manifest_user: str | None) -> None:
    path = runs_root() / str(owner) / run_id if owner is not None else runs_root() / run_id
    path.mkdir(parents=True, exist_ok=True)
    if manifest_user is not None:
        (path / "run_manifest.json").write_text(
            json.dumps({"user_id": manifest_user, "tool": "trainer", "status": "succeeded"}),
            encoding="utf-8",
        )


def test_disk_recovery_does_not_assign_another_account(user_a, user_b):
    namespaced = f"disk_{uuid.uuid4().hex[:8]}"
    legacy = f"legacy_{uuid.uuid4().hex[:8]}"
    unstamped = f"plain_{uuid.uuid4().hex[:8]}"
    _write_run(user_a, namespaced, str(user_b))
    _write_run(None, legacy, str(user_a))
    _write_run(None, unstamped, None)
    try:
        assert namespaced in _disk_owned_run_ids(str(user_a))
        assert namespaced not in _disk_owned_run_ids(str(user_b))
        assert legacy in _disk_owned_run_ids(str(user_a))
        assert legacy not in _disk_owned_run_ids(str(user_b))
        assert unstamped not in _disk_owned_run_ids(str(user_a))
        assert unstamped not in _disk_owned_run_ids(str(user_b))
        assert heal_pipeline_run_from_disk(namespaced, str(user_b)) is None
        healed = heal_pipeline_run_from_disk(namespaced, str(user_a))
        assert healed is not None
        assert uuid.UUID(str(healed.user_id)) == user_a
        assert heal_pipeline_run_from_disk(legacy, str(user_b)) is None
    finally:
        shutil.rmtree(runs_root() / str(user_a) / namespaced, ignore_errors=True)
        shutil.rmtree(runs_root() / legacy, ignore_errors=True)
        shutil.rmtree(runs_root() / unstamped, ignore_errors=True)


def test_cloud_http_refuses_explicit_auth_off(monkeypatch):
    import app.config as config

    monkeypatch.setattr(config, "APP_PROFILE", "cloud")
    monkeypatch.setattr(config, "AUTH_REQUIRED", False)
    with pytest.raises(RuntimeError):
        config.assert_http_auth_enabled()
    monkeypatch.setattr(config, "AUTH_REQUIRED", True)
    config.assert_http_auth_enabled()
    monkeypatch.setattr(config, "APP_PROFILE", "local")
    monkeypatch.setattr(config, "AUTH_REQUIRED", False)
    config.assert_http_auth_enabled()


def test_run_dir_does_not_fall_back_to_another_account(user_a, user_b):
    from app.paths import run_dir_for

    foreign = f"path_{uuid.uuid4().hex[:8]}"
    plain = f"hist_{uuid.uuid4().hex[:8]}"
    shared = f"both_{uuid.uuid4().hex[:8]}"
    _write_run(None, foreign, str(user_b))
    _write_run(None, plain, None)
    _write_run(user_b, shared, None)
    _write_run(None, shared, None)
    try:
        assert run_dir_for(foreign, str(user_a)) != runs_root() / foreign
        assert run_dir_for(plain, str(user_a)) == runs_root() / plain
        assert run_dir_for(shared, str(user_a)) != runs_root() / shared
        assert run_dir_for(shared, str(user_b)) == runs_root() / str(user_b) / shared
    finally:
        shutil.rmtree(runs_root() / foreign, ignore_errors=True)
        shutil.rmtree(runs_root() / plain, ignore_errors=True)
        shutil.rmtree(runs_root() / shared, ignore_errors=True)
        shutil.rmtree(runs_root() / str(user_b) / shared, ignore_errors=True)


def test_state_mutation_requires_the_recorded_owner(user_a, user_b):
    from app.ownership import merge_run_extra, update_pipeline_run_state

    run_id = f"mut_{uuid.uuid4().hex[:10]}"
    record_pipeline_run(run_id, str(user_a), "trainer", status="running", extra={"kept": True})
    assert update_pipeline_run_state(run_id, status="failed", message="nope", owner_id=str(user_b)) is False
    with pytest.raises(HTTPException) as raised:
        merge_run_extra(run_id, {"stolen": True}, owner_id=str(user_b))
    assert raised.value.status_code == 404
    assert update_pipeline_run_state(run_id, message="worker progress") is True
    merge_run_extra(run_id, {"worker": True})
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        assert row is not None
        assert uuid.UUID(str(row.user_id)) == user_a
        assert row.status == "running"
        assert row.message == "worker progress"
        extra = json.loads(row.extra_json or "{}")
        assert extra.get("kept") is True
        assert extra.get("worker") is True
        assert "stolen" not in extra
    finally:
        db.close()
