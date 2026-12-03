"""Bridge the inline evaluation result to the Week 5 PostgreSQL schema."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, sessionmaker

from app.evaluation.models import TestResult
from app.evaluation.weights import default_weights
from app.models import Model, Test, TestRun, TestVersion
from app.repositories.runs import get_run_result, save_run_result


class UnknownTestError(ValueError):
    """The user selected a test that is not present in the database."""


SYSTEM_PROMPT_FIELDS = (
    "base_system_prompt",
    "custom_system_prompt",
    "resolved_system_prompt",
)


def _captured_system_prompts(metadata: dict[str, Any]) -> dict[str, Any] | None:
    """Version the instructions actually captured by the executor.

    Do not resolve defaults here: a current default cannot establish which
    instructions were used by an older executor. Missing legacy fields remain
    unknown, and any fields actually supplied are preserved verbatim.
    """
    captured = {field: metadata[field] for field in SYSTEM_PROMPT_FIELDS if field in metadata}
    return captured or None


def _comparable_definition(definition: dict[str, Any]) -> dict[str, Any]:
    """Read legacy defaults without changing the stored, possibly run-linked row."""
    if "criteria" in definition:
        return definition
    return {
        "scoring_weights": default_weights(),
        "system_prompt_configuration": None,
        **definition,
    }


class PostgresResultRepository:
    def __init__(self, session_factory: sessionmaker[Session], access=None):
        self.session_factory = session_factory
        self.access = access

    def save(
        self,
        result: TestResult,
        *,
        test_id: str | None = None,
        test_name: str | None = None,
        test_version: int | None = None,
    ) -> TestResult:
        """Save a run and version its name, prompts, and scoring definition."""
        name = (test_name or result.prompt[:100]).strip()
        definition = {
            "expected_keywords": result.metadata["expected_keywords"],
            "minimum_length": result.metadata["minimum_length"],
            "minimum_sentences": result.metadata["minimum_sentences"],
            "forbidden_terms": result.metadata["forbidden_terms"],
            "scoring_weights": result.metadata.get("scoring_weights", default_weights()),
            "system_prompt_configuration": _captured_system_prompts(result.metadata),
        }

        if result.metadata.get("criteria") is not None:
            definition = dict(
                system_prompt_configuration=_captured_system_prompts(result.metadata),
                criteria=result.metadata["criteria"],
                objective=result.metadata.get("objective", ""),
                configuration_state="approved",
                catalog_revision=result.metadata["catalog_revision"],
            )

        with self.session_factory.begin() as session:
            if test_id is None:
                test = Test(
                    id=f"test_{uuid4().hex}",
                    name=name,
                    project_id=self.access.project_id if self.access else "prototype",
                    creator_id=self.access.principal.subject if self.access else None,
                )
                session.add(test)
                session.flush()
            else:
                # Lock the parent before checking the latest version. Concurrent
                # revisions of one test cannot choose the same version number.
                test = session.scalar(select(Test).where(Test.id == test_id).with_for_update())
                if test is None:
                    raise UnknownTestError("The selected test no longer exists.")
                if self.access:
                    self.access.require(test.project_id)

            latest = session.scalar(
                select(TestVersion)
                .where(TestVersion.test_id == test.id)
                .order_by(TestVersion.version.desc())
                .limit(1)
            )
            selected = latest
            if test_version is not None:
                selected = session.scalar(
                    select(TestVersion).where(
                        TestVersion.test_id == test.id,
                        TestVersion.version == test_version,
                    )
                )
                if selected is None:
                    raise UnknownTestError("The selected test version no longer exists.")
            if (
                selected is None
                or selected.name != name
                or selected.prompt != result.prompt
                or _comparable_definition(selected.evaluation_definition) != definition
            ):
                version = TestVersion(
                    test_id=test.id,
                    version=1 if latest is None else latest.version + 1,
                    name=name,
                    prompt=result.prompt,
                    evaluation_definition=definition,
                )
                session.add(version)
                session.flush()
            else:
                version = selected

            model = session.get(Model, result.model)
            if model is None:
                session.execute(
                    insert(Model)
                    .values(id=result.model, name=result.model)
                    .on_conflict_do_nothing()
                )
                model = session.get(Model, result.model)

            metadata = {
                **result.metadata,
                "test_id": test.id,
                "test_version": version.version,
                "test_name": version.name,
            }
            usage = metadata.get("usage", {})
            save_run_result(
                session,
                {
                    "run_id": result.id,
                    "test_id": test.id,
                    "test_version": version.version,
                    "model": {"model_id": model.id, "name": model.name},
                    "status": result.status,
                    "configuration": {
                        "temperature": metadata["temperature"],
                        "provider": result.provider,
                        "overall_score": result.score,
                        "metadata": metadata,
                        "result_snapshot": replace(result, metadata=metadata).to_dict(),
                    },
                    "input": {"prompt": result.prompt},
                    "response": {"content": result.response},
                    "evaluations": [
                        {
                            "method": criterion.name,
                            "passed": criterion.passed,
                            "score": criterion.score / 100 if criterion.score is not None else None,
                            "criterion_id": criterion.criterion_id,
                            "status": criterion.status
                            if criterion.maximum_points is not None
                            else None,
                            "earned_points": criterion.score
                            if criterion.maximum_points is not None
                            else None,
                            "maximum_points": criterion.maximum_points,
                            "normalized_score": criterion.normalized_score,
                            "details": {
                                "detail": criterion.detail,
                                "evaluator_model": criterion.evaluator_model,
                                "rationale": criterion.rationale,
                                "evidence": criterion.evidence,
                            },
                        }
                        for criterion in result.criteria
                    ],
                    "metrics": {
                        "latency_ms": result.latency_ms,
                        "input_tokens": usage.get("input_tokens"),
                        "output_tokens": usage.get("output_tokens"),
                    },
                    "started_at": metadata.get("started_at", result.created_at),
                    "completed_at": result.created_at,
                    "error": result.error["message"] if result.error else None,
                },
            )

            if self.access:
                session.get(TestRun, result.id).project_id = self.access.project_id

        # Return only once the transaction committed, so the UI cannot show an
        # apparently successful run that has not actually been saved.
        return replace(result, metadata=metadata)

    def recent(self, limit: int = 20) -> list[dict[str, Any]]:
        with self.session_factory() as session:
            run_ids = session.scalars(
                select(TestRun.id)
                .where(
                    TestRun.project_id == (self.access.project_id if self.access else "prototype")
                )
                .order_by(TestRun.started_at.desc(), TestRun.id.desc())
                .limit(limit)
            ).all()
            return [self._local_result(session, run_id) for run_id in run_ids]

    def get(self, run_id: str) -> dict[str, Any] | None:
        with self.session_factory() as session:
            row = session.get(TestRun, run_id)
            if row is None or (self.access and row.project_id != self.access.project_id):
                return None
            return self._local_result(session, run_id)

    def _local_result(self, session, run_id):
        row = session.get(TestRun, run_id)
        saved = get_run_result(session, run_id)
        result = self._as_api_result(saved) if saved else None
        if result and row.evidence_import_id:
            # API navigation uses recipient-local keys, while the immutable archived
            # result/configuration remains unchanged in PostgreSQL and exports.
            result = {
                **result,
                "id": row.id,
                "metadata": {
                    **result["metadata"],
                    "test_id": row.test_version.test_id,
                    "test_version": row.test_version.version,
                    "execution_id": row.execution_id,
                    "rerun_of_run_id": row.rerun_of_run_id,
                },
            }
        return result

    @staticmethod
    def _as_api_result(saved: dict[str, Any] | None) -> dict[str, Any]:
        if saved is None:
            raise LookupError("A saved run disappeared during retrieval.")

        configuration = saved["configuration"]
        if "snapshot" in configuration and "result_snapshot" not in configuration:
            frozen = configuration["snapshot"]
            return {
                "id": saved["run_id"],
                "status": saved["status"],
                "prompt": saved["input"]["prompt"],
                "model": saved["model"]["name"],
                "provider": frozen["profile"]["provider"],
                "response": saved["response"]["content"] or "",
                "score": None,
                "criteria": [],
                "latency_ms": saved["metrics"]["latency_ms"],
                "created_at": saved["created_at"],
                "metadata": {
                    "test_id": frozen["test_id"],
                    "test_version": frozen["test_version"],
                    "test_name": frozen["test_name"],
                    "execution_id": saved.get("execution_id"),
                    "rerun_of_run_id": saved.get("rerun_of_run_id"),
                    "schema_version": "4.0",
                    "profile": frozen["profile"],
                    "objective": frozen["definition"]["objective"],
                    "criteria": frozen["definition"].get("criteria"),
                    "criterion_definitions": frozen["definition"].get("criterion_definitions"),
                    "base_system_prompt": frozen["definition"].get("base_system_prompt"),
                    "custom_system_prompt": frozen["definition"].get("custom_system_prompt"),
                    "resolved_system_prompt": frozen["definition"].get("resolved_system_prompt"),
                    "requested_model": frozen["profile"]["requested_model"],
                    "temperature": frozen["profile"]["parameters"].get("temperature"),
                    "usage": saved["metrics"],
                },
                "error": {"code": saved["error"], "message": "Execution was interrupted."}
                if saved["error"]
                else None,
            }
        if "result_snapshot" in configuration:
            return {k: v for k, v in configuration["result_snapshot"].items() if k != "passed"}
        criteria = saved["evaluations"]
        metadata = configuration.get("metadata")
        if metadata is None:
            # Runs imported before the HTTP integration lack the extra UI fields.
            # Keep them visible without pretending their scoring rules can be edited here.
            metadata = {
                "requested_model": saved["model"]["name"],
                "temperature": configuration.get("temperature"),
                "usage": {
                    "input_tokens": saved["metrics"]["input_tokens"],
                    "output_tokens": saved["metrics"]["output_tokens"],
                },
                "schema_version": "imported",
            }
        # Names for older runs come from the relational version, including rows
        # backfilled by migration 0003. Do not rely on old metadata having a name.
        metadata = {**metadata, "test_name": saved["test_name"]}
        score = configuration.get("overall_score")
        return {
            "id": saved["run_id"],
            "status": saved["status"],
            "prompt": saved["input"]["prompt"],
            "model": saved["model"]["name"],
            "provider": configuration.get("provider", "imported"),
            "response": saved["response"]["content"] or "",
            "score": score,
            "criteria": [
                {
                    "name": criterion["method"],
                    "passed": criterion["passed"],
                    "score": round(criterion["score"] * 100, 2)
                    if criterion["score"] is not None
                    else None,
                    "detail": criterion.get("details", {}).get("detail", ""),
                    "evaluator_model": criterion.get("details", {}).get("evaluator_model"),
                    "rationale": criterion.get("details", {}).get("rationale"),
                    "evidence": criterion.get("details", {}).get("evidence"),
                }
                for criterion in criteria
            ],
            "latency_ms": saved["metrics"]["latency_ms"],
            "created_at": datetime.fromisoformat(saved["completed_at"] or saved["started_at"])
            .astimezone(UTC)
            .isoformat(),
            "metadata": metadata,
        }
