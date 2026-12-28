"""Test-mode database destination checks.

Pytest sets ``DATABASE_URL`` to a disposable database before the application is
imported. The local research profile must not replace that URL with
``backend/app.db``, and test mode must not open a production database.

A path is accepted or refused by where it resolves, not by whether its name
contains the word "test".
"""

from __future__ import annotations

from pathlib import Path

from sqlalchemy.engine.url import make_url

_BACKEND_ROOT = Path(__file__).resolve().parent.parent
_PRODUCTION_MARKERS = ("supabase.co", "supabase.com", "cloudsql", "googleapis.com", ".run.app")


def developer_sqlite_paths() -> set[Path]:
    """Files that hold local research. Relative URLs follow the process working directory."""
    repo = _BACKEND_ROOT.parent
    candidates = (
        _BACKEND_ROOT / "app.db",
        repo / "app.db",
        repo / "backend" / "app.db",
        Path.cwd() / "app.db",
        Path.cwd() / "backend" / "app.db",
    )
    found: set[Path] = set()
    for path in candidates:
        try:
            found.add(path.resolve())
        except OSError:
            continue
    return found


def _sqlite_file(url: str) -> Path | None:
    parsed = make_url(url)
    if not parsed.drivername.startswith("sqlite"):
        return None
    database = parsed.database
    if not database or database == ":memory:":
        return None
    path = Path(database)
    if not path.is_absolute():
        path = Path.cwd() / path
    return path.resolve()


def is_developer_database(url: str) -> bool:
    path = _sqlite_file(url)
    if path is None:
        return False
    for candidate in developer_sqlite_paths():
        if path == candidate:
            return True
        try:
            if candidate.exists() and path.exists() and path.samefile(candidate):
                return True
        except OSError:
            continue
    return False


def assert_isolated_test_database(url: str) -> None:
    """Raise before any connection, migration, or fixture write if ``url`` is unsafe."""
    cleaned = (url or "").strip()
    if not cleaned:
        raise RuntimeError("Test mode requires DATABASE_URL to name an isolated database.")
    lowered = cleaned.lower()
    if any(marker in lowered for marker in _PRODUCTION_MARKERS):
        raise RuntimeError("Test mode refused a production database host.")
    parsed = make_url(cleaned)
    driver = parsed.drivername
    if driver.startswith("sqlite"):
        if is_developer_database(cleaned):
            raise RuntimeError(
                "Test mode refused the local research database. "
                "DATABASE_URL must stay on the disposable test database."
            )
        return
    if driver.startswith("postgres"):
        host = (parsed.host or "").lower()
        if host not in {"", "localhost", "127.0.0.1", "::1"}:
            raise RuntimeError("Test mode refused a non-local database host.")
        return
    raise RuntimeError("Test mode refused an unrecognized database URL.")
