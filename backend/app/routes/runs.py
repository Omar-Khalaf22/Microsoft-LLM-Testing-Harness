"""HTTP boundary for running tests and reading saved run history."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select

from app.config import get_settings
from app.database import SessionLocal
from app.evaluation.executor import TestExecutor
from app.evaluation.providers import DemoProvider, OpenAICompatibleProvider
from app.models import Test, TestVersion
from app.repositories.prototype_runs import PostgresResultRepository, UnknownTestError
from app.repositories.recommendations import RecommendationRepository
from app.routes.assistant import get_recommendation_repository
from app.schemas.runs import RunCreateRequest, RunResponse
from app.services.model_profiles import profiles
from app.services.run_service import create_run
from app.storage.access import AccessContext, get_access

router = APIRouter(dependencies=[Depends(get_access)])


def get_executor(
    request: RunCreateRequest, access: Annotated[AccessContext | None, Depends(get_access)] = None
) -> TestExecutor:
    """Choose the provider and store API runs in PostgreSQL.

    The body parameter requires validation before this dependency runs.
    """
    try:
        settings = get_settings()
        if settings.auth_mode == "browser_session" and request.model not in {
            profile.requested_model for profile in profiles(settings).values()
        }:
            raise HTTPException(422, "Choose a server-approved target model.")
        provider_name = settings.llm_provider.strip().lower()
        if provider_name == "demo":
            provider = DemoProvider()
        elif provider_name == "openai":
            provider = OpenAICompatibleProvider(
                api_key=settings.openai_api_key.get_secret_value().strip(),
                base_url=settings.openai_base_url,
            )
        else:
            raise ValueError("Unsupported provider configuration")
        return TestExecutor(provider, PostgresResultRepository(SessionLocal, access))
    except HTTPException:
        raise
    except Exception:
        # Dependency errors occur before the route function's error boundary.
        raise HTTPException(status_code=500, detail="The run could not be completed.") from None


def get_result_repository(
    access: Annotated[AccessContext, Depends(get_access)],
) -> PostgresResultRepository:
    return PostgresResultRepository(SessionLocal, access)


@router.get("/runs", response_model=list[RunResponse])
def list_runs(
    repository: Annotated[PostgresResultRepository, Depends(get_result_repository)],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[RunResponse]:
    try:
        return [RunResponse.model_validate(row) for row in repository.recent(limit)]
    except Exception:
        raise HTTPException(status_code=500, detail="Saved runs could not be loaded.") from None


@router.post("/runs", response_model=RunResponse, status_code=200)
def post_run(
    request: RunCreateRequest,
    executor: Annotated[TestExecutor, Depends(get_executor)],
    recommendations: Annotated[RecommendationRepository, Depends(get_recommendation_repository)],
    access: Annotated[AccessContext, Depends(get_access)],
) -> RunResponse:
    if request.test_id:
        try:
            with SessionLocal() as session:
                selected_test = session.get(Test, request.test_id)
                if selected_test is None or selected_test.project_id != access.project_id:
                    raise HTTPException(
                        status_code=404, detail="The selected test no longer exists."
                    )
                versions = select(TestVersion).where(TestVersion.test_id == request.test_id)
                if request.test_version is not None:
                    versions = versions.where(TestVersion.version == request.test_version)
                version = session.scalar(versions.order_by(TestVersion.version.desc()).limit(1))
                if request.test_version is not None and version is None:
                    raise HTTPException(
                        status_code=404, detail="The selected test version no longer exists."
                    )
                if version is not None and version.definition_hash:
                    raise HTTPException(409, "Use the saved-version workflow to execute this test.")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=500, detail="The run could not be completed.") from None
    recommendation = None
    if request.recommendation_id:
        try:
            recommendation = recommendations.get(request.recommendation_id)
        except Exception:
            raise HTTPException(500, detail="The recommendation could not be loaded.") from None
        if recommendation is None:
            raise HTTPException(404, detail="The selected recommendation no longer exists.")
        if (
            recommendation["test_prompt"] != request.prompt
            or recommendation["objective"] != request.objective
        ):
            raise HTTPException(
                422,
                detail=(
                    "The objective or prompt changed. Generate new suggestions or app"
                    "rove a manual configuration."
                ),
            )
    try:
        result = create_run(request, executor=executor, recommendation=recommendation)
        if result.error and result.error["code"] == "provider_failure":
            raise HTTPException(502, detail={**result.error, "run_id": result.id})
        return result
    except HTTPException:
        raise
    except UnknownTestError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except Exception:
        # Includes raw provider parsing errors and service response-validation errors.
        raise HTTPException(status_code=500, detail="The run could not be completed.") from None


@router.get("/runs/{run_id}", response_model=RunResponse)
def get_run(
    run_id: str, repository: Annotated[PostgresResultRepository, Depends(get_result_repository)]
):
    try:
        result = repository.get(run_id)
    except Exception:
        raise HTTPException(500, detail="The saved run could not be loaded.") from None
    if result is None:
        raise HTTPException(404, detail="The saved run does not exist.")
    return result
