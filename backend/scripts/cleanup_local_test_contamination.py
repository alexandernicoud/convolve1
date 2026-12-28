"""Dry-run inventory of pytest rows written into the local research database.

The local profile used to replace the disposable test URL with backend/app.db.
This script lists only rows that match fixture constructors from the test suite.

It does not delete on its own. Mutation requires both ``--apply`` and
``--backup`` pointing at a separate SQLite copy of this file. Production
databases are refused.

Not selected, and therefore kept:
- profiles with an ordinary mailbox address
- ``admin@example.com`` (not a fixture constant in the suite)
- profiles with no email unless they own a fixture-prefixed resource
- every research row created before 2026-12-13
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
DEFAULT_DB = BACKEND / "app.db"
CUTOFF = "2026-12-13"
FIXTURE_EMAIL = "founder@example.com"
CONTACT_MESSAGE = "Hello there, a question about Convolve."
FIXTURE_BOT_IDS = ("bot-aaa-1", "bot-bbb-1", "bot_exa", "bot_exb")

RUN_ID = (
    r"run-admin-\d+",
    r"run-limit-\d+",
    r"reg_[0-9a-f]{10}",
    r"disk_[0-9a-f]{8}",
    r"mut_[0-9a-f]{10}",
    r"bt-v1-[0-9a-f]{10}",
    r"imp_[0-9a-f]{12}",
)
DATASET_ID = r"ds_[0-9a-f]{10}"
# Ownership tests use 10 hex characters; model lifecycle tests use 12.
MODEL_ID = r"model_[0-9a-f]{10,12}"

USER_TABLES = (
    "credit_lot_moves",
    "credit_lots",
    "credit_ledger",
    "feedback_responses",
    "pipeline_runs",
    "user_datasets",
    "user_models",
    "asset_labels",
    "citation_claims",
    "billing_events",
    "billing_payments",
    "billing_refunds",
    "founding_discounts",
    "user_plans",
    "referral_codes",
    "referrals",
    "experiment_folders",
    "bots",
    "credit_accounts",
    "profiles",
)


def _import_re():
    import re
    return re


def _matches(value: str, patterns: tuple[str, ...] | str) -> bool:
    re = _import_re()
    if isinstance(patterns, str):
        return re.fullmatch(patterns, value or "") is not None
    return any(re.fullmatch(p, value or "") for p in patterns)


def _refuse_production(path: Path) -> None:
    text = str(path).lower()
    if path.suffix not in {".db", ".sqlite", ".sqlite3"} and path.name != "app.db":
        raise SystemExit(f"Refusing {path}: cleanup only opens a local SQLite file.")
    for marker in ("supabase.co", "supabase.com", "cloudsql", "googleapis.com", ".run.app", "postgres"):
        if marker in text:
            raise SystemExit(f"Refusing {path}: production database access is not available to this script.")


def _connect(path: Path, readonly: bool) -> sqlite3.Connection:
    _refuse_production(path)
    if not path.is_file():
        raise SystemExit(f"Database file not found: {path}")
    if readonly:
        return sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    return sqlite3.connect(path)


def _mint(profile_id: str, email: str | None) -> bool:
    if not email or "@" not in email:
        return False
    local, domain = email.split("@", 1)
    return domain == "test.local" and local == profile_id.replace("-", "")[:8]


def _rows(con: sqlite3.Connection, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
    con.row_factory = sqlite3.Row
    return list(con.execute(sql, args))


def select_profiles(con: sqlite3.Connection) -> dict[str, str]:
    """Profile id -> rule name. Excludes anything that owns a pre-cutoff row."""
    profiles = _rows(con, "select id, email, created_at from profiles")
    owned: dict[str, list[tuple[str, str]]] = {p["id"]: [] for p in profiles}
    for table, column, id_column in (
        ("pipeline_runs", "user_id", "id"),
        ("user_datasets", "user_id", "id"),
        ("user_models", "user_id", "id"),
        ("bots", "user_id", "id"),
    ):
        for row in _rows(con, f"select {column} as uid, {id_column} as rid, created_at from {table}"):
            if row["uid"] in owned:
                owned[row["uid"]].append((row["rid"], row["created_at"] or ""))

    chosen: dict[str, str] = {}
    for profile in profiles:
        created = profile["created_at"] or ""
        if created < CUTOFF:
            continue
        resources = owned[profile["id"]]
        if any(stamp < CUTOFF for _, stamp in resources):
            continue
        if _mint(profile["id"], profile["email"]):
            chosen[profile["id"]] = "mint-token"
            continue
        if (profile["email"] or "") == FIXTURE_EMAIL:
            chosen[profile["id"]] = "founder-fixture-email"
            continue
        if (profile["email"] or "").strip():
            continue
        if any(
            _matches(rid, RUN_ID) or _matches(rid, DATASET_ID) or _matches(rid, MODEL_ID)
            for rid, _ in resources
        ):
            chosen[profile["id"]] = "fixture-resource"
    return chosen


def fixture_bot_ids(con: sqlite3.Connection) -> list[str]:
    found = []
    for row in _rows(con, "select id, created_at from bots"):
        if row["id"] in FIXTURE_BOT_IDS and (row["created_at"] or "") >= CUTOFF:
            found.append(row["id"])
    return found


def contact_ids(con: sqlite3.Connection) -> list[str]:
    rows = _rows(
        con,
        "select id from contact_messages where name = ? and email = ? and topic = ? and message = ?",
        ("Ann", "ann@example.com", "question", CONTACT_MESSAGE),
    )
    return [row["id"] for row in rows]


def _count_in(con: sqlite3.Connection, table: str, column: str, ids: list[str]) -> int:
    if not ids or not _has_column(con, table, column):
        return 0
    marks = ",".join("?" * len(ids))
    return con.execute(f"select count(*) from {table} where {column} in ({marks})", ids).fetchone()[0]


def _has_column(con: sqlite3.Connection, table: str, column: str) -> bool:
    tables = {row[0] for row in con.execute("select name from sqlite_master where type='table'")}
    if table not in tables:
        return False
    cols = {row[1] for row in con.execute(f"pragma table_info({table})")}
    return column in cols


def inventory(con: sqlite3.Connection) -> dict[str, int]:
    profiles = select_profiles(con)
    ids = list(profiles)
    bots = fixture_bot_ids(con)
    contacts = contact_ids(con)
    counts: dict[str, int] = {}
    for table in USER_TABLES:
        column = "owner_key" if table == "experiment_folders" else "user_id"
        if table == "referrals":
            if not ids:
                counts[table] = 0
                continue
            marks = ",".join("?" * len(ids))
            counts[table] = con.execute(
                f"select count(*) from referrals where referrer_id in ({marks}) or referee_id in ({marks})",
                ids + ids,
            ).fetchone()[0]
            continue
        counts[table] = len(ids) if table == "profiles" else _count_in(con, table, column, ids)
    if bots:
        marks = ",".join("?" * len(bots))
        for table in ("bot_runs", "bot_trades", "bot_equity_snapshots"):
            counts[table] = con.execute(
                f"select count(*) from {table} where bot_id in ({marks})", bots
            ).fetchone()[0]
        # Bots whose user_id is not one of the selected profiles are still fixture rows.
        already = counts.get("bots", 0)
        extra = con.execute(
            f"select count(*) from bots where id in ({marks})", bots
        ).fetchone()[0]
        counts["bots"] = max(already, extra)
    else:
        counts["bot_runs"] = counts["bot_trades"] = counts["bot_equity_snapshots"] = 0
    counts["contact_messages"] = len(contacts)
    counts["profiles_by_rule_mint-token"] = sum(1 for rule in profiles.values() if rule == "mint-token")
    counts["profiles_by_rule_founder-fixture-email"] = sum(1 for rule in profiles.values() if rule == "founder-fixture-email")
    counts["profiles_by_rule_fixture-resource"] = sum(1 for rule in profiles.values() if rule == "fixture-resource")
    return counts


def _delete_in(con: sqlite3.Connection, table: str, column: str, ids: list[str]) -> int:
    if not ids or not _has_column(con, table, column):
        return 0
    marks = ",".join("?" * len(ids))
    cur = con.execute(f"delete from {table} where {column} in ({marks})", ids)
    return cur.rowcount


def apply(con: sqlite3.Connection) -> dict[str, int]:
    profiles = list(select_profiles(con))
    bots = fixture_bot_ids(con)
    contacts = contact_ids(con)
    deleted: dict[str, int] = {}
    if bots:
        marks = ",".join("?" * len(bots))
        for table in ("bot_equity_snapshots", "bot_trades", "bot_runs"):
            deleted[table] = con.execute(f"delete from {table} where bot_id in ({marks})", bots).rowcount
        deleted["fixture_bots"] = con.execute(f"delete from bots where id in ({marks})", bots).rowcount
    lot_ids = [row[0] for row in con.execute(
        f"select id from credit_lots where user_id in ({','.join('?' * len(profiles))})", profiles
    )] if profiles else []
    if lot_ids and _has_column(con, "credit_lot_moves", "lot_id"):
        marks = ",".join("?" * len(lot_ids))
        deleted["credit_lot_moves"] = con.execute(
            f"delete from credit_lot_moves where lot_id in ({marks})", lot_ids
        ).rowcount
    for table in USER_TABLES:
        if table == "profiles":
            continue
        column = "owner_key" if table == "experiment_folders" else "user_id"
        if table == "referrals" and profiles:
            marks = ",".join("?" * len(profiles))
            deleted[table] = con.execute(
                f"delete from referrals where referrer_id in ({marks}) or referee_id in ({marks})",
                profiles + profiles,
            ).rowcount
            continue
        deleted[table] = _delete_in(con, table, column, profiles)
    if contacts:
        marks = ",".join("?" * len(contacts))
        deleted["contact_messages"] = con.execute(
            f"delete from contact_messages where id in ({marks})", contacts
        ).rowcount
    deleted["profiles"] = _delete_in(con, "profiles", "id", profiles)
    return deleted


def _backup_ok(live: Path, backup: Path) -> None:
    if not backup.is_file():
        raise SystemExit(f"Backup not found: {backup}")
    if backup.resolve() == live.resolve():
        raise SystemExit("The backup path is the database being cleaned.")
    header = backup.read_bytes()[:16]
    if not header.startswith(b"SQLite format 3"):
        raise SystemExit("The backup is not a SQLite file.")
    if backup.stat().st_size < 1024:
        raise SystemExit("The backup is too small to be a copy of the research database.")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Inventory pytest rows in the local research database.")
    parser.add_argument("--database", type=Path, default=DEFAULT_DB)
    parser.add_argument("--apply", action="store_true", help="Delete the confirmed fixture rows. Requires --backup.")
    parser.add_argument("--backup", type=Path, help="Verified SQLite copy. Required with --apply.")
    args = parser.parse_args(argv)
    path = args.database.resolve()
    _refuse_production(path)
    if path != DEFAULT_DB.resolve():
        print(f"database {path}")
    else:
        print(f"database {DEFAULT_DB}")
    print("mode dry-run" if not args.apply else "mode apply")

    readonly = not args.apply
    con = _connect(path, readonly)
    try:
        counts = inventory(con)
        print("would_remove")
        for key in sorted(counts):
            print(f"  {key} {counts[key]}")
        protected = _rows(con, "select count(*) as n from profiles")[0]["n"] - (
            counts["profiles_by_rule_mint-token"]
            + counts["profiles_by_rule_founder-fixture-email"]
            + counts["profiles_by_rule_fixture-resource"]
        )
        print(f"profiles_kept {protected}")
        if not args.apply:
            print("no rows deleted")
            return 0
        if args.backup is None:
            raise SystemExit("--apply requires --backup PATH to a separate SQLite copy.")
        _backup_ok(path, args.backup.resolve())
        con.close()
        con = _connect(path, readonly=False)
        con.execute("PRAGMA foreign_keys=ON")
        try:
            deleted = apply(con)
            con.commit()
        except Exception:
            con.rollback()
            raise
        print("deleted")
        for key in sorted(deleted):
            print(f"  {key} {deleted[key]}")
    finally:
        con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
