"""Idempotent Alembic helpers for additive schema changes.

Local SQLite research files often received later tables and columns from
``create_all`` / ``_sqlite_migrate`` while ``alembic_version`` stayed behind.
These helpers skip an object only when an equivalent definition is already
present. Clean installs and PostgreSQL still create missing objects.
"""

from __future__ import annotations

from typing import Iterable, Sequence

from alembic import op
import sqlalchemy as sa


def _insp() -> sa.Inspector:
    return sa.inspect(op.get_bind())


def has_table(name: str) -> bool:
    return _insp().has_table(name)


def column_map(table: str) -> dict:
    if not has_table(table):
        return {}
    return {col["name"]: col for col in _insp().get_columns(table)}


def has_column(table: str, column: str) -> bool:
    return column in column_map(table)


def _index_names(table: str) -> set[str]:
    if not has_table(table):
        return set()
    names = {ix.get("name") for ix in _insp().get_indexes(table) if ix.get("name")}
    try:
        names |= {uq.get("name") for uq in _insp().get_unique_constraints(table) if uq.get("name")}
    except NotImplementedError:
        pass
    return names


def has_index(table: str, name: str) -> bool:
    return name in _index_names(table)


def has_check(table: str, name: str) -> bool:
    if not has_table(table):
        return False
    try:
        checks = _insp().get_check_constraints(table)
        if any(ck.get("name") == name for ck in checks):
            return True
    except NotImplementedError:
        pass
    bind = op.get_bind()
    if bind.dialect.name != "sqlite":
        return False
    sql = bind.execute(sa.text("SELECT sql FROM sqlite_master WHERE type='table' AND name=:n"), {"n": table}).scalar()
    return bool(sql) and name in sql


def _affinity(type_obj: object) -> str:
    text = str(type_obj or "").upper()
    if "INT" in text:
        return "integer"
    if any(tok in text for tok in ("FLOAT", "REAL", "DOUBLE", "NUMERIC", "DECIMAL")):
        return "float"
    if "BOOL" in text:
        return "boolean"
    if any(tok in text for tok in ("DATE", "TIME")):
        return "datetime"
    if any(tok in text for tok in ("BLOB", "BINARY")):
        return "blob"
    return "text"


def assert_compatible_column(table: str, column: sa.Column) -> None:
    existing = column_map(table).get(column.name)
    if existing is None:
        raise RuntimeError(f"{table}.{column.name} is missing")
    expected = _affinity(column.type)
    actual = _affinity(existing.get("type"))
    compatible = {
        ("boolean", "integer"),
        ("integer", "boolean"),
        ("text", "datetime"),
        ("datetime", "text"),
        ("float", "integer"),
        ("text", "integer"),  # SQLite UUID/CHAR affinity
    }
    if expected != actual and (expected, actual) not in compatible and (actual, expected) not in compatible:
        raise RuntimeError(
            f"{table}.{column.name} exists with incompatible type {existing.get('type')!s}; "
            f"expected {column.type!s}"
        )


def add_column_if_missing(table: str, column: sa.Column) -> bool:
    if not has_table(table):
        raise RuntimeError(f"Cannot add {table}.{column.name}: table is missing")
    if has_column(table, column.name):
        assert_compatible_column(table, column)
        return False
    op.add_column(table, column)
    return True


def create_index_if_missing(
    name: str,
    table: str,
    columns: Sequence[str],
    *,
    unique: bool = False,
) -> bool:
    if not has_table(table):
        raise RuntimeError(f"Cannot create index {name}: table {table} is missing")
    if has_index(table, name):
        return False
    op.create_index(name, table, list(columns), unique=unique)
    return True


def create_unique_constraint_if_missing(name: str, table: str, columns: Sequence[str]) -> bool:
    if has_index(table, name):
        return False
    with op.batch_alter_table(table) as batch:
        batch.create_unique_constraint(name, list(columns))
    return True


def create_check_constraint_if_missing(name: str, table: str, condition: str) -> bool:
    if has_check(table, name):
        return False
    with op.batch_alter_table(table) as batch:
        batch.create_check_constraint(name, condition)
    return True


def require_columns(table: str, columns: Iterable[str]) -> None:
    missing = [col for col in columns if not has_column(table, col)]
    if missing:
        raise RuntimeError(f"{table} is missing required columns: {', '.join(missing)}")
