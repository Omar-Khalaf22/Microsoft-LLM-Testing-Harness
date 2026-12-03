"""Independent HTTPS cookie jars against the shared disposable PostgreSQL store.

Providers are deterministic local demos. No external identity/model calls occur.
"""

import copy
import secrets
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func, select, text

from app import main
from app.config import Settings
from app.database import SessionLocal, engine
from app.models import BrowserSession, EvidenceImport, HumanReview, TestRun
from app.models import Test as SavedTest
from app.routes import assistant, runs, saved
from app.services.execution_coordinator import dispatch_next
from app.storage import access
from app.storage.browser_sessions import credential_hash
from app.storage.records import canonical_hash

ORIGIN = "https://harness.test"
DRAFT = {
    "name": "Private JSON evidence",
    "objective": "Return structured data",
    "prompt": "Return JSON with count 3",
    "base_system_prompt": None,
    "custom_system_prompt": None,
    "criteria": [{"criterion_id": "valid_json", "parameters": {}, "weight": 100}],
}


@pytest.fixture
def browsers(monkeypatch):
    settings = Settings(
        _env_file=None,
        database_url=engine.url.render_as_string(hide_password=False),
        app_env="production",
        auth_mode="browser_session",
        llm_provider="demo",
        browser_session_trusted_origins=[ORIGIN],
        cors_origins=[],
        oidc_issuer="",
        oidc_audience="",
        oidc_jwks_url="",
        authorized_subjects=[],
    )
    monkeypatch.setattr(main, "settings", settings)
    for module in (access, saved, runs, assistant):
        monkeypatch.setattr(module, "get_settings", lambda: settings)
    clients = [TestClient(main.app, base_url=ORIGIN, headers={"Origin": ORIGIN}) for _ in range(2)]
    yield clients[0], clients[1], settings
    for client in clients:
        client.close()


def bootstrap(client):
    response = client.post("/auth/browser-session")
    assert response.status_code == 200
    identity = response.json()
    client.headers["X-CSRF-Token"] = identity["csrf_token"]
    return identity, response


def ref(version):
    return {"test_id": version["test_id"], "test_version": version["test_version"]}


def new_test(client, name=None):
    body = {**DRAFT, "name": name or ("Private " + uuid4().hex)}
    response = client.post("/tests", json=body)
    assert response.status_code == 201
    draft = response.json()
    approved = client.post(f"/tests/{draft['test_id']}/versions/{draft['test_version']}/approve")
    assert approved.status_code == 201
    return approved.json()


def run_test(client, settings, version, **changes):
    response = client.post(
        "/executions",
        json={
            "test": ref(version),
            "profile_ids": ["demo-json-v1"],
            "idempotency_key": uuid4().hex,
            **changes,
        },
    )
    assert response.status_code == 202
    execution = response.json()
    # Dispatch uses each accepted reservation's scope, even though settings.project_id
    # points elsewhere. No live browser cookie is needed by the worker.
    for _ in range(20):
        state = client.get(f"/executions/{execution['execution_id']}").json()
        if state["status"] in ("completed", "failed"):
            return state
        dispatch_next(settings)
    pytest.fail("Deterministic reservation did not complete")


def test_persistent_cookie_bootstrap_restart_ip_change_and_clear(browsers):
    a, b, _ = browsers
    with SessionLocal() as session:
        before = session.scalar(select(func.count()).select_from(BrowserSession))
    assert a.get("/health").status_code == a.get("/ready").status_code == 200
    assert a.get("/tests").status_code == 401
    with SessionLocal() as session:
        assert session.scalar(select(func.count()).select_from(BrowserSession)) == before
    first, response = bootstrap(a)
    cookie = response.headers["set-cookie"]
    assert all(
        flag in cookie
        for flag in (
            "__Host-harness_session=",
            "Secure",
            "HttpOnly",
            "SameSite=lax",
            "Path=/",
            "Max-Age=",
            "expires=",
        )
    )
    assert "domain=" not in cookie.lower()
    secret = a.cookies.get("__Host-harness_session")
    assert len(secret) == 43 and first["subject"].startswith("browser:")
    assert secret not in response.text and credential_hash(secret) not in response.text
    again, _ = bootstrap(a)
    assert first["project_id"] == again["project_id"]
    assert secrets.compare_digest(first["csrf_token"], again["csrf_token"])
    assert first["subject"] == again["subject"] and not again["new_workspace"]
    version = new_test(a)
    # A new SQLAlchemy connection pool/client simulates loss of process-local state.
    engine.dispose()
    restarted = TestClient(main.app, base_url=ORIGIN)
    restarted.cookies.update(a.cookies)
    changed = restarted.get(
        "/auth/me", headers={"User-Agent": "Another agent", "X-Forwarded-For": "198.51.100.9"}
    )
    assert changed.json()["project_id"] == first["project_id"]
    restarted.close()
    second, _ = bootstrap(b)
    assert second["project_id"] != first["project_id"]
    assert b.get("/tests").json()["items"] == []
    a.cookies.clear()
    third, _ = bootstrap(a)
    assert third["project_id"] != first["project_id"]
    assert a.get(f"/tests/{version['test_id']}/versions/2").status_code == 404
    with SessionLocal() as session:
        assert session.get(SavedTest, version["test_id"]).project_id == first["project_id"]


@pytest.mark.parametrize(
    "kind", ["missing", "malformed", "unknown", "tampered", "expired", "revoked"]
)
def test_unusable_authority_never_recovers_old_workspace(browsers, kind):
    a, _, _ = browsers
    original, _ = bootstrap(a)
    secret = a.cookies.get("__Host-harness_session")
    if kind in ("expired", "revoked"):
        with SessionLocal.begin() as session:
            row = session.scalar(
                select(BrowserSession).where(
                    BrowserSession.credential_hash == credential_hash(secret)
                )
            )
            if kind == "revoked":
                row.revoked_at = datetime.now(UTC)
            else:
                row.created_at = datetime.now(UTC) - timedelta(days=40)
                row.last_activity_at = datetime.now(UTC) - timedelta(days=31)
                row.expires_at = datetime.now(UTC) - timedelta(days=1)
    else:
        a.cookies.clear()
        value = {
            "missing": None,
            "malformed": "bad!",
            "unknown": secrets.token_urlsafe(32),
            "tampered": ("A" if secret[0] != "A" else "B") + secret[1:],
        }[kind]
        if value:
            a.cookies.set("__Host-harness_session", value, domain="harness.test", path="/")
    # Manually retained expired cookies are still rejected by the database check.
    assert a.get("/tests").status_code == 401
    assert a.post("/tests", json=DRAFT).status_code == 401
    fresh, _ = bootstrap(a)
    assert fresh["project_id"] != original["project_id"]
    assert a.get("/tests").json()["items"] == []


def test_activity_renewal_is_bounded_and_cookie_agrees(browsers):
    a, _, _ = browsers
    identity, _ = bootstrap(a)
    with SessionLocal.begin() as session:
        row = session.scalar(
            select(BrowserSession).where(BrowserSession.project_id == identity["project_id"])
        )
        row.created_at = datetime.now(UTC) - timedelta(days=89)
        row.last_activity_at = datetime.now(UTC) - timedelta(days=10)
        row.absolute_expires_at = datetime.now(UTC) + timedelta(hours=3)
        row.expires_at = row.absolute_expires_at - timedelta(hours=1)
    response = a.get("/auth/me")
    assert response.status_code == 200
    with SessionLocal() as session:
        row = session.scalar(
            select(BrowserSession).where(BrowserSession.project_id == identity["project_id"])
        )
        assert row.expires_at == row.absolute_expires_at
        assert row.last_activity_at > datetime.now(UTC) - timedelta(seconds=10)
    max_age = int(response.headers["set-cookie"].split("Max-Age=")[1].split(";")[0])
    assert 10780 <= max_age <= 10800


def test_csrf_all_mutations_bootstrap_origin_multitab_and_provider_boundary(browsers, monkeypatch):
    a, b, _ = browsers
    assert (
        b.post("/auth/browser-session", headers={"Origin": "https://foreign.test"}).status_code
        == 403
    )
    b.headers.pop("Origin")
    assert b.post("/auth/browser-session").status_code == 403
    bootstrap(a)
    old_csrf = a.headers["X-CSRF-Token"]
    bootstrap(a)
    a.headers["X-CSRF-Token"] = old_csrf
    assert a.post("/tests", json=DRAFT).status_code == 201

    def forbidden(*args, **kwargs):
        pytest.fail("Provider invoked by a rejected or read-only request")

    monkeypatch.setattr("app.evaluation.providers.DemoProvider.generate", forbidden)
    for path in (
        "/tests",
        "/tests/foreign/versions",
        "/tests/foreign/versions/1/approve",
        "/previews",
        "/executions",
        "/runs",
        "/runs/foreign/rerun",
        "/runs/foreign/reviews",
        "/suites",
        "/suites/foreign/revisions",
        "/assistant/suggest-criteria",
        "/evidence/import",
        "/evidence/export",
    ):
        assert a.post(path, json={}, headers={"X-CSRF-Token": ""}).status_code == 403
        assert a.post(path, json={}, headers={"Origin": "https://foreign.test"}).status_code == 403
        assert a.post(path, json={}, headers={"X-CSRF-Token": "a" * 43}).status_code == 403
    assert a.get("/model-profiles").status_code == a.get("/tests").status_code == 200
    assert (
        a.post(
            "/runs",
            json={
                "test_name": "Forbidden model",
                "prompt": "Return JSON",
                "model": "unapproved-model",
                "temperature": 0.2,
                "configuration_state": "approved",
                "criteria": DRAFT["criteria"],
            },
        ).status_code
        == 422
    )
    assert a.post("/auth/config", json={"mode": "development"}).status_code == 405
    assert a.put("/model-profiles", json={"endpoint": "https://foreign.test"}).status_code == 405


def test_complete_isolation_review_attribution_and_safe_uploaded_transfer(browsers):
    a, b, settings = browsers
    identity_a, _ = bootstrap(a)
    identity_b, _ = bootstrap(b)
    version = new_test(a)
    suite = a.post("/suites", json={"name": "Private suite", "items": [ref(version)]}).json()
    preview = a.post("/previews", json={"test": ref(version), "profile_id": "demo-json-v1"})
    assert preview.status_code == 201
    execution = run_test(a, settings, version)
    run_id = execution["attempts"][0]["run_id"]
    for rating in (0, 87):
        response = a.post(
            f"/runs/{run_id}/reviews",
            json={
                "rating": rating,
                "rationale": "Human opinion",
                "reviewer_id": identity_b["subject"],
            },
        )
        assert response.status_code == 201
        assert response.json()["reviewer_id"] == identity_a["subject"]
    assert [r["revision"] for r in a.get(f"/runs/{run_id}/reviews").json()] == [1, 2]
    before = a.get(f"/runs/{run_id}").json()
    assert before["score"] == 100
    for route in ("/tests", "/suites", "/history/runs"):
        assert (
            b.get(
                route,
                params={"project_id": identity_a["project_id"]},
                headers={"X-Project-ID": identity_a["project_id"]},
            ).json()["items"]
            == []
        )
    assert b.get("/runs").json() == []
    for route in (
        f"/tests/{version['test_id']}/versions",
        f"/tests/{version['test_id']}/versions/2",
        f"/suites/{suite['suite_id']}/revisions/1",
        f"/runs/{run_id}",
        f"/runs/{run_id}/reviews",
        f"/executions/{execution['execution_id']}",
    ):
        assert b.get(route).status_code == 404
    foreign_posts = (
        (f"/tests/{version['test_id']}/versions", {"expected_version": 2, "definition": DRAFT}),
        (f"/tests/{version['test_id']}/versions/1/approve", None),
        (
            "/executions",
            {"test": ref(version), "profile_ids": ["demo-json-v1"], "idempotency_key": uuid4().hex},
        ),
        ("/previews", {"test": ref(version), "profile_id": "demo-json-v1"}),
        (f"/runs/{run_id}/rerun", {"idempotency_key": uuid4().hex}),
        (f"/runs/{run_id}/reviews", {"rating": 1, "rationale": "Spoofed"}),
        ("/evidence/export", {"run_ids": [run_id]}),
    )
    for path, body in foreign_posts:
        assert b.post(path, json=body).status_code == 404
    export = a.post("/evidence/export", json={"run_ids": [run_id]})
    assert export.status_code == 200
    bundle = export.json()
    corrupt = copy.deepcopy(bundle)
    corrupt["definitions"][0]["definition"]["prompt"] = "Tampered"
    assert b.post("/evidence/import", json=corrupt).status_code == 422
    imported = b.post("/evidence/import", json=bundle)
    assert imported.status_code == 201
    local_id = imported.json()["imported_run_ids"][0]
    assert local_id != run_id
    own = b.get(f"/runs/{local_id}").json()
    assert own["id"] == local_id and own["metadata"]["test_id"] != version["test_id"]
    assert own["response"] == before["response"] and own["score"] == before["score"]
    assert a.get(f"/runs/{local_id}").status_code == b.get(f"/runs/{run_id}").status_code == 404
    assert b.post("/evidence/import", json=bundle).status_code == 409
    with SessionLocal() as session:
        local = session.get(TestRun, local_id)
        original = session.get(TestRun, run_id)
        assert local.project_id == identity_b["project_id"]
        assert canonical_hash(local.configuration) == canonical_hash(original.configuration)
        archive = session.get(EvidenceImport, local.evidence_import_id)
        assert archive.source_bundle == bundle
    revised = b.post(
        f"/runs/{local_id}/reviews", json={"rating": 90, "rationale": "Recipient review"}
    )
    assert revised.json()["reviewer_id"] == identity_b["subject"]
    portable = b.post("/evidence/export", json={"run_ids": [local_id]})
    assert portable.status_code == 200
    assert portable.json()["runs"][0]["configuration"] == bundle["runs"][0]["configuration"]
    assert len(portable.json()["runs"][0]["reviews"]) == 3
    # Imported historical rerun resolves recipient-owned definitions, and its
    # export preserves both native and source lineage without rewriting hashes.
    rerun = b.post(f"/runs/{local_id}/rerun", json={"idempotency_key": uuid4().hex})
    assert rerun.status_code == 202
    assert dispatch_next(settings)
    new_id = rerun.json()["attempts"][0]["run_id"]
    mixed = b.post("/evidence/export", json={"run_ids": [new_id]})
    assert mixed.status_code == 200
    assert len(mixed.json()["runs"]) == 2
    for response in (export, portable, mixed):
        assert response.headers["cache-control"] == "no-store"
        assert a.cookies.get("__Host-harness_session") not in response.text
        assert b.cookies.get("__Host-harness_session") not in response.text
    with SessionLocal() as session:
        assert (
            session.scalar(
                select(func.count()).select_from(HumanReview).where(HumanReview.run_id == run_id)
            )
            == 2
        )


def test_concurrent_private_creation_and_recommendation_scope(browsers):
    a, b, _ = browsers
    ia, _ = bootstrap(a)
    ib, _ = bootstrap(b)
    with ThreadPoolExecutor(max_workers=2) as pool:
        created = list(pool.map(lambda pair: new_test(*pair), [(a, "Only A"), (b, "Only B")]))
    assert [item["name"] for item in a.get("/tests").json()["items"]] == ["Only A"]
    assert [item["name"] for item in b.get("/tests").json()["items"]] == ["Only B"]
    assert created[0]["test_id"] != created[1]["test_id"]
    suggestion = a.post(
        "/assistant/suggest-criteria",
        json={"objective": "Return JSON", "test_prompt": "Return JSON with count 3"},
    )
    assert suggestion.status_code == 200
    recommendation = suggestion.json()["recommendation_id"]
    attempt = b.post(
        "/runs",
        json={
            "test_name": "Attempt",
            "objective": "Return JSON",
            "prompt": "Return JSON with count 3",
            "model": "demo-json-v1",
            "temperature": 0.2,
            "configuration_state": "approved",
            "recommendation_id": recommendation,
            "criteria": DRAFT["criteria"],
        },
    )
    assert attempt.status_code == 404
    assert ia["project_id"] != ib["project_id"]


def test_readiness_rejects_wrong_schema_and_storage_failure(browsers, monkeypatch):
    a, _, _ = browsers
    assert a.get("/ready").status_code == 200
    with SessionLocal.begin() as session:
        revision = session.scalar(text("SELECT version_num FROM alembic_version"))
        session.execute(text("UPDATE alembic_version SET version_num='wrong_schema'"))
    try:
        assert a.get("/ready").status_code == 503
    finally:
        with SessionLocal.begin() as session:
            session.execute(
                text("UPDATE alembic_version SET version_num=:revision"), {"revision": revision}
            )

    def unavailable():
        raise RuntimeError("Storage unavailable")

    monkeypatch.setattr(main, "SessionLocal", unavailable)
    assert a.get("/ready").status_code == 503 and a.get("/health").status_code == 200


@pytest.mark.parametrize(
    "changes",
    [
        {"auth_mode": "disabled"},
        {"auth_mode": "unknown"},
        {"auth_mode": "development", "app_env": "production"},
        {"auth_mode": "oidc"},
        {"app_env": "production", "browser_session_secure_cookie": False},
        {"app_env": "production", "browser_session_trusted_origins": ["http://127.0.0.1:5174"]},
        {"browser_session_trusted_origins": ["https://*.test"]},
        {"browser_session_trusted_origins": ["https://harness.test/path"]},
        {"browser_session_idle_days": 90, "browser_session_absolute_days": 30},
        {"cors_origins": ["https://other.test"]},
    ],
)
def test_invalid_security_configuration_fails_clearly(changes):
    values = {
        "database_url": "unused",
        "app_env": "development",
        "auth_mode": "browser_session",
        "browser_session_trusted_origins": [ORIGIN],
        "cors_origins": [],
    }
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **{**values, **changes})


def test_loopback_cookie_exception_has_a_different_name():
    settings = Settings(
        _env_file=None,
        database_url="unused",
        app_env="development",
        auth_mode="browser_session",
        browser_session_secure_cookie=False,
        browser_session_trusted_origins=["http://127.0.0.1:5174"],
        cors_origins=[],
    )
    assert settings.browser_session_cookie_name == "harness_session_dev"
