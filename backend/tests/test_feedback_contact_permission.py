"""Optional feedback contact permission. Runs only against the disposable test database."""

from __future__ import annotations

import uuid

from sqlalchemy import inspect, text

from app import config
from app.db import SessionLocal, engine
from app.models import FeedbackResponse, Profile
from app.services import feedback
from app.test_database import assert_isolated_test_database
from tests.test_feedback_contact import ANSWERS, _balance, _h

REAL_EMAIL = "researcher@university.edu"


def _create_permission_table() -> None:
    assert_isolated_test_database(str(engine.url))
    if feedback.PERMISSION_TABLE in set(inspect(engine).get_table_names()):
        return
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE feedback_contact_permissions ("
            "user_id VARCHAR NOT NULL PRIMARY KEY, "
            "permitted BOOLEAN NOT NULL, "
            "permitted_at DATETIME, "
            "disclosure_version VARCHAR NOT NULL)"
        ))


def _email(user: uuid.UUID, email: str) -> None:
    db = SessionLocal()
    try:
        row = db.get(Profile, user)
        row.email = email
        db.commit()
    finally:
        db.close()


def _admin(client, monkeypatch, viewer: uuid.UUID):
    monkeypatch.setattr(config, "ADMIN_USER_IDS", frozenset({str(viewer)}))
    response = client.get("/api/admin/feedback", headers=_h(viewer))
    assert response.status_code == 200
    return response


def test_the_suite_is_not_using_the_research_database():
    assert_isolated_test_database(str(engine.url))


def test_a_grant_is_not_implied_and_is_not_stored_before_the_migration(monkeypatch, user_a):
    monkeypatch.setattr(feedback, "permission_schema_ready", lambda db: False)
    out = feedback.submit(str(user_a), ANSWERS, contact_permission=True)
    assert out["credits_granted"] == 5 and out["contact_permission"] == "unavailable"
    assert _balance(user_a) == 5
    state = feedback.status(str(user_a))
    assert state["contact_follow_up"]["available"] is False
    assert state["contact_follow_up"]["granted"] is None
    assert "email" not in state["contact_follow_up"]
    listed = feedback.admin_list()["responses"]
    mine = [row for row in listed if row["respondent"] == feedback._respondent(user_a)]
    assert mine and mine[0]["contact"] == {
        "status": "historical", "granted_at": None, "disclosure_version": None, "email": None,
    }


def test_describe_contact_returns_an_address_only_for_an_explicit_usable_grant():
    secret = REAL_EMAIL
    assert feedback.describe_contact(recorded=False, email=secret)["email"] is None
    declined = feedback.describe_contact(recorded=True, permitted=False, email=secret, disclosure_version="2026-12-14")
    assert declined["status"] == "not_granted" and declined["email"] is None
    missing = feedback.describe_contact(recorded=True, permitted=True, profile_exists=False, email=secret)
    assert missing["status"] == "account_unavailable" and missing["email"] is None
    fixture = feedback.describe_contact(recorded=True, permitted=True, profile_exists=True, email="abcd1234@test.local")
    assert fixture["status"] == "granted_unavailable" and fixture["email"] is None
    granted = feedback.describe_contact(recorded=True, permitted=True, profile_exists=True, email=secret)
    assert granted["status"] == "granted" and granted["email"] == secret


def test_leaving_the_box_unchecked_records_no_permission_and_keeps_the_credit(client, monkeypatch, user_a, user_b):
    _create_permission_table()
    _email(user_a, REAL_EMAIL)
    response = client.post("/api/feedback", json={"answers": ANSWERS}, headers=_h(user_a))
    assert response.status_code == 200 and response.json() == {"completed": True, "credits_granted": 5}
    assert _balance(user_a) == 5
    owner = client.get("/api/feedback", headers=_h(user_a)).json()
    assert owner["contact_follow_up"]["granted"] is False
    assert REAL_EMAIL not in client.get("/api/feedback", headers=_h(user_a)).text
    body = _admin(client, monkeypatch, user_b).json()
    mine = [row for row in body["responses"] if row["respondent"] == feedback._respondent(user_a)]
    assert mine[0]["contact"]["status"] == "not_granted"
    assert mine[0]["contact"]["email"] is None
    assert REAL_EMAIL not in str(mine[0])
    assert client.get("/api/admin/feedback", headers=_h(user_a)).status_code == 404
    assert client.get("/api/admin/feedback").status_code == 401


def test_an_explicit_grant_shows_the_account_email_only_to_an_administrator(client, monkeypatch, user_a, user_b):
    _create_permission_table()
    response = client.post(
        "/api/feedback", json={"answers": ANSWERS, "contact_permission": True}, headers=_h(user_a),
    )
    assert response.status_code == 200 and response.json()["credits_granted"] == 5
    assert _balance(user_a) == 5
    owner = client.get("/api/feedback", headers=_h(user_a))
    assert owner.json()["contact_follow_up"]["granted"] is True
    assert REAL_EMAIL not in owner.text
    assert client.get("/api/admin/feedback", headers=_h(user_a)).status_code == 404
    # The address is the account's current email, not anything sent with the questionnaire.
    _email(user_a, REAL_EMAIL)
    admin = _admin(client, monkeypatch, user_b)
    mine = [row for row in admin.json()["responses"] if row["respondent"] == feedback._respondent(user_a)]
    assert mine[0]["contact"]["status"] == "granted"
    assert mine[0]["contact"]["email"] == REAL_EMAIL
    assert mine[0]["contact"]["disclosure_version"] == feedback.CONTACT_DISCLOSURE_VERSION
    assert mine[0]["contact"]["granted_at"]
    csv_ok = client.get("/api/admin/feedback.csv", headers=_h(user_b))
    assert csv_ok.status_code == 200 and REAL_EMAIL in csv_ok.text
    csv_denied = client.get("/api/admin/feedback.csv", headers=_h(user_a))
    assert csv_denied.status_code == 404 and REAL_EMAIL not in csv_denied.text
    db = SessionLocal()
    try:
        exported = __import__("app.services.account", fromlist=["export_account"]).export_account(str(user_a))
    finally:
        db.close()
    questionnaire = exported["feedback_questionnaire"]
    assert questionnaire["contact_permission"] is True
    assert questionnaire["answers"] == ANSWERS
    assert REAL_EMAIL not in str(questionnaire)


def test_a_fixture_address_is_not_offered_as_a_contact(client, monkeypatch, user_a, user_b):
    _create_permission_table()
    response = client.post(
        "/api/feedback", json={"answers": ANSWERS, "contact_permission": True}, headers=_h(user_a),
    )
    assert response.status_code == 200
    body = _admin(client, monkeypatch, user_b).text
    assert "test.local" not in body
    mine = [
        row for row in _admin(client, monkeypatch, user_b).json()["responses"]
        if row["respondent"] == feedback._respondent(user_a)
    ]
    assert mine[0]["contact"]["status"] == "granted_unavailable"
    assert mine[0]["contact"]["email"] is None


def test_a_client_supplied_email_is_rejected_and_grants_nothing(client, user_a):
    response = client.post(
        "/api/feedback",
        json={"answers": ANSWERS, "contact_permission": True, "email": REAL_EMAIL},
        headers=_h(user_a),
    )
    assert response.status_code == 422
    assert _balance(user_a) == 0


def test_a_response_without_a_permission_row_stays_pseudonymous(client, monkeypatch, user_a, user_b):
    _create_permission_table()
    _email(user_a, REAL_EMAIL)
    db = SessionLocal()
    try:
        db.add(FeedbackResponse(
            user_id=user_a, survey_version=feedback.SURVEY_VERSION, answers_json="{}", credits_granted=5,
        ))
        db.commit()
    finally:
        db.close()
    mine = [
        row for row in _admin(client, monkeypatch, user_b).json()["responses"]
        if row["respondent"] == feedback._respondent(user_a)
    ]
    assert mine[0]["contact"]["status"] == "historical"
    assert mine[0]["contact"]["email"] is None
    assert REAL_EMAIL not in str(mine[0])


def test_a_grant_whose_account_row_is_gone_has_no_address(client, monkeypatch, user_b):
    _create_permission_table()
    orphan = uuid.uuid4()
    db = SessionLocal()
    try:
        db.add(FeedbackResponse(
            user_id=orphan, survey_version=feedback.SURVEY_VERSION, answers_json="{}", credits_granted=0,
        ))
        db.execute(
            text(
                "INSERT INTO feedback_contact_permissions "
                "(user_id, permitted, permitted_at, disclosure_version) "
                "VALUES (:user_id, :permitted, :permitted_at, :disclosure_version)"
            ),
            {
                "user_id": str(orphan),
                "permitted": True,
                "permitted_at": "2026-12-14T00:00:00+00:00",
                "disclosure_version": feedback.CONTACT_DISCLOSURE_VERSION,
            },
        )
        db.commit()
    finally:
        db.close()
    mine = [
        row for row in _admin(client, monkeypatch, user_b).json()["responses"]
        if row["respondent"] == feedback._respondent(orphan)
    ]
    assert mine[0]["contact"]["status"] == "account_unavailable"
    assert mine[0]["contact"]["email"] is None


def test_deleting_the_choice_removes_it_and_is_safe_before_the_migration(monkeypatch, user_a):
    _create_permission_table()
    feedback.submit(str(user_a), ANSWERS, contact_permission=True)
    db = SessionLocal()
    try:
        assert feedback.delete_contact_permission(db, user_a) == 1
        db.commit()
        assert feedback._load_permissions(db, [user_a]) == {}
    finally:
        db.close()
    monkeypatch.setattr(feedback, "permission_schema_ready", lambda db: False)
    db = SessionLocal()
    try:
        assert feedback.delete_contact_permission(db, user_a) == 0
    finally:
        db.close()
