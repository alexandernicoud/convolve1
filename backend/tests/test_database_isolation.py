"""The disposable test database must not be the local research file."""

from __future__ import annotations

import sqlite3
import uuid
from pathlib import Path

import pytest

from app.config import DATABASE_URL, IN_TEST
from app.db import SessionLocal, engine
from app.models import Profile
from app.test_database import assert_isolated_test_database, developer_sqlite_paths, is_developer_database


def _developer_db() -> Path:
    path = Path(__file__).resolve().parent.parent / "app.db"
    assert path in developer_sqlite_paths()
    return path


def test_resolved_database_is_not_the_developer_file():
    assert IN_TEST
    assert not is_developer_database(DATABASE_URL)
    assert not is_developer_database(str(engine.url))
    live = Path(engine.url.database or "")
    if not live.is_absolute():
        live = Path.cwd() / live
    assert live.resolve() != _developer_db().resolve()


def test_developer_and_production_targets_are_refused():
    with pytest.raises(RuntimeError, match="local research database"):
        assert_isolated_test_database("sqlite:///./app.db")
    with pytest.raises(RuntimeError, match="production database host"):
        assert_isolated_test_database("postgresql://role:redacted@db.example.supabase.co:5432/postgres")
    with pytest.raises(RuntimeError, match="non-local database host"):
        assert_isolated_test_database("postgresql://role:redacted@db.internal:5432/postgres")


def test_fixture_insert_does_not_change_the_developer_database():
    developer = _developer_db()
    before = _profile_count(developer)
    db = SessionLocal()
    try:
        db.add(Profile(id=uuid.uuid4(), email="isolation-probe@test.local"))
        db.commit()
    finally:
        db.close()
    after = _profile_count(developer)
    assert before == after
    assert db_profile_count_on_engine() >= 1


def _profile_count(path: Path) -> int:
    if not path.exists():
        return 0
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return con.execute("select count(*) from profiles").fetchone()[0]
    finally:
        con.close()


def db_profile_count_on_engine() -> int:
    db = SessionLocal()
    try:
        return db.query(Profile).count()
    finally:
        db.close()
