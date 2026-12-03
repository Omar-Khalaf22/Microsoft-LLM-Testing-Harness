"""Source provenance is separate from recipient-owned relational identifiers."""

from typing import Any

from sqlalchemy import Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class EvidenceImport(Base):
    __tablename__ = "evidence_imports"
    __table_args__ = (UniqueConstraint("project_id", "bundle_hash"),)
    id: Mapped[str] = mapped_column(Text, primary_key=True)
    project_id: Mapped[str] = mapped_column(Text, index=True)
    bundle_hash: Mapped[str] = mapped_column(Text)
    source_bundle: Mapped[dict[str, Any]] = mapped_column(JSONB)
    identifier_map: Mapped[dict[str, Any]] = mapped_column(JSONB)
