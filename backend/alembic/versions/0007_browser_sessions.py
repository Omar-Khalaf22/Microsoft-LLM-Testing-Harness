"""Persistent browser authority, private suggestions and portable evidence ownership.

Only additive changes; no legacy evidence is assigned to anonymous visitors.
"""

from alembic import op

revision = "0007_browser_sessions"
down_revision = "0006_omar_storage"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
    CREATE TABLE browser_sessions (
      id text PRIMARY KEY,
      credential_hash text NOT NULL UNIQUE CHECK (length(credential_hash)=64),
      csrf_token text NOT NULL CHECK (length(csrf_token)=43),
      project_id text NOT NULL UNIQUE,
      subject text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL,
      last_activity_at timestamptz NOT NULL,
      expires_at timestamptz NOT NULL,
      absolute_expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      CHECK (created_at <= last_activity_at AND last_activity_at < expires_at),
      CHECK (expires_at <= absolute_expires_at)
    );
    CREATE INDEX ix_browser_sessions_expires_at ON browser_sessions(expires_at);
    ALTER TABLE criteria_recommendations
      ADD COLUMN project_id text NOT NULL DEFAULT 'prototype';
    CREATE INDEX ix_criteria_recommendations_project_id ON criteria_recommendations(project_id);
    CREATE TABLE evidence_imports (
      id text PRIMARY KEY,
      project_id text NOT NULL,
      bundle_hash text NOT NULL,
      source_bundle jsonb NOT NULL,
      identifier_map jsonb NOT NULL,
      UNIQUE (project_id, bundle_hash)
    );
    CREATE INDEX ix_evidence_imports_project_id ON evidence_imports(project_id);
    ALTER TABLE test_runs ADD COLUMN evidence_import_id text REFERENCES evidence_imports(id);
    CREATE INDEX ix_test_runs_evidence_import_id ON test_runs(evidence_import_id);
    CREATE TRIGGER immutable_evidence_imports BEFORE UPDATE OR DELETE ON evidence_imports
      FOR EACH ROW EXECUTE FUNCTION p3_immutable();
    """)


def downgrade():
    # Downgrade would discard authority/provenance. Do not imply source rollback
    # is database rollback, or silently destroy access to browser-owned evidence.
    raise RuntimeError("Browser workspace downgrade requires an operator retention/rollback plan.")
