from sqlalchemy.orm import Session, sessionmaker

from app.models.recommendation import CriteriaRecommendation
from app.storage.access import AccessContext


class RecommendationRepository:
    def __init__(self, session_factory: sessionmaker[Session], access: AccessContext | None = None):
        self.session_factory = session_factory
        self.project_id = access.project_id if access else "prototype"

    def save(self, snapshot: dict) -> None:
        with self.session_factory.begin() as session:
            session.add(
                CriteriaRecommendation(
                    id=snapshot["recommendation_id"], snapshot=snapshot, project_id=self.project_id
                )
            )

    def get(self, recommendation_id: str) -> dict | None:
        with self.session_factory() as session:
            row = session.get(CriteriaRecommendation, recommendation_id)
            return row.snapshot if row and row.project_id == self.project_id else None
