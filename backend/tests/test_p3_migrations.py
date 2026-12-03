"""Fresh install and populated P2 migration preserve actual historical evidence."""

from uuid import uuid4

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, text

from alembic import command
from app.config import get_settings
from app.database import SessionLocal


def test_populated_p3_upgrade_preserves_versions_scores_reviews_and_blocks_unsafe_downgrade():
    import json

    from test_p3_storage import definition

    from app.storage.records import canonical_hash

    schema = "p3_upgrade_" + uuid4().hex
    with SessionLocal.begin() as session:
        session.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(
        get_settings().database_url, connect_args={"options": f"-csearch_path={schema}"}
    )
    try:
        with engine.begin() as connection:
            cfg = Config("alembic.ini")
            cfg.attributes["connection"] = connection
            command.upgrade(cfg, "0006_omar_storage")
            frozen = definition().frozen()
            connection.execute(
                text("""
                INSERT INTO tests(id,name,project_id,creator_id)
                  VALUES ('existing-test','Existing saved test','old-project','old-actor');
                INSERT INTO models(id,name) VALUES ('existing-model','existing-model');
            """)
            )
            connection.execute(
                text("""
                INSERT INTO test_versions(test_id,version,name,prompt,evaluation_definition,
                  definition_hash,approval) VALUES ('existing-test',1,'Existing saved test',
                  :prompt,CAST(:definition AS jsonb),:digest,
                  '{"state":"approved","actor_id":"old-actor"}'::jsonb)
            """),
                {
                    "prompt": frozen["prompt"],
                    "definition": json.dumps(frozen),
                    "digest": canonical_hash(frozen),
                },
            )
            connection.execute(
                text("""
                INSERT INTO version_criteria(test_version_id,criterion_id,maximum_points,definition)
                  SELECT id,'valid_json',100,'{}' FROM test_versions;
                INSERT INTO test_runs(id,test_version_id,model_id,status,project_id,configuration,
                  input_prompt,started_at,completed_at)
                  SELECT 'existing-run',id,'existing-model','completed','old-project',
                  '{"overall_score": 75}',prompt,'2026-09-01T00:00:00Z','2026-09-01T00:00:01Z'
                  FROM test_versions;
                INSERT INTO model_responses(run_id,content)
                  VALUES ('existing-run','Original immutable response');
                INSERT INTO evaluation_results(run_id,method,criterion_id,passed,score,
                  earned_points,maximum_points,normalized_score,status)
                  VALUES ('existing-run','valid_json','valid_json',true,
                    0.75,75,100,0.75,'completed');
                INSERT INTO human_reviews(run_id,reviewer_id,rating,rationale,revision)
                  VALUES ('existing-run','old-reviewer',87,'Before upgrade',1);
            """)
            )
        tables = (
            "tests",
            "test_versions",
            "version_criteria",
            "test_runs",
            "model_responses",
            "evaluation_results",
            "human_reviews",
            "executions",
        )
        with engine.begin() as connection:
            before = {
                table: connection.execute(text(f"SELECT row_to_json(r) FROM {table} r"))
                .scalars()
                .all()
                for table in tables
            }
            cfg = Config("alembic.ini")
            cfg.attributes["connection"] = connection
            command.upgrade(cfg, "head")
            after = {
                table: connection.execute(text(f"SELECT row_to_json(r) FROM {table} r"))
                .scalars()
                .all()
                for table in tables
            }
            for table in tables:
                assert len(before[table]) == len(after[table])
                for old, new in zip(before[table], after[table], strict=True):
                    assert {key: new[key] for key in old} == old
            assert connection.scalar(text("SELECT count(*) FROM browser_sessions")) == 0
            assert connection.scalar(text("SELECT count(*) FROM evidence_imports")) == 0
            with pytest.raises(RuntimeError, match="operator retention/rollback plan"):
                command.downgrade(cfg, "0006_omar_storage")
            assert connection.scalar(text("SELECT version_num FROM alembic_version")) == (
                "0007_browser_sessions"
            )
    finally:
        engine.dispose()
        with SessionLocal.begin() as session:
            session.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))


def test_upgrade_populated_p2_preserves_old_meaning_and_one_head():
    schema = "migration_" + uuid4().hex
    with SessionLocal.begin() as s:
        s.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(
        get_settings().database_url, connect_args={"options": f"-csearch_path={schema}"}
    )
    try:
        with engine.begin() as connection:
            cfg = Config("alembic.ini")
            cfg.attributes["connection"] = connection
            command.upgrade(cfg, "0004_prototype2")
            connection.execute(
                text("""
                INSERT INTO tests(id,name) VALUES ('legacy','Original name');
                INSERT INTO test_versions(test_id,version,name,prompt,evaluation_definition)
                  VALUES ('legacy',1,'Original name','Original  prompt', '{}');
                INSERT INTO models(id,name) VALUES ('legacy-model','legacy-model');
                INSERT INTO test_runs(id,test_version_id,model_id,status,configuration,
                  input_prompt,started_at,completed_at,latency_ms,input_tokens,output_tokens)
                  SELECT 'legacy-run',id,'legacy-model','completed','{"overall_score": 0}',
                  'Original  prompt','2026-09-01T00:00:00Z','2026-09-01T00:00:01Z',1000,0,NULL
                  FROM test_versions;
                INSERT INTO model_responses(run_id,content)
                  VALUES ('legacy-run','Original response');
                INSERT INTO evaluation_results(run_id,method,passed,score)
                  VALUES ('legacy-run','legacy-method',false,0);
            """)
            )
            before = connection.execute(text("SELECT row_to_json(r) FROM test_runs r")).scalar_one()
            command.upgrade(cfg, "head")
            after = connection.execute(text("SELECT row_to_json(r) FROM test_runs r")).scalar_one()
            assert {key: after[key] for key in before} == before
            evaluation = connection.execute(
                text("SELECT score,maximum_points,normalized_score FROM evaluation_results")
            ).one()
            assert (
                evaluation.score == 0
                and evaluation.maximum_points is None
                and evaluation.normalized_score is None
            )
            assert (
                connection.scalar(text("SELECT content FROM model_responses"))
                == "Original response"
            )
            assert connection.scalar(text("SELECT approval FROM test_versions")) is None
            assert connection.execute(
                text("SELECT version_num FROM alembic_version")
            ).scalars().all() == ["0007_browser_sessions"]
            assert connection.scalar(text("SELECT count(*) FROM browser_sessions")) == 0
    finally:
        engine.dispose()
        with SessionLocal.begin() as s:
            s.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
