import os
from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class TargetProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    profile_id: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
    profile_revision: int = Field(default=1, gt=0)
    model: str = Field(min_length=1, max_length=256, pattern=r"\S")
    temperature: float | None = Field(default=None, ge=0, le=2, allow_inf_nan=False)
    supports_temperature: bool | None = None
    temperature_minimum: float = Field(default=0, ge=0, le=2, allow_inf_nan=False)
    temperature_maximum: float = Field(default=2, ge=0, le=2, allow_inf_nan=False)

    @model_validator(mode="after")
    def temperature_capability(self):
        # Existing profiles that omit temperature keep omitting it. Operators may
        # explicitly declare support even when the profile uses the model default.
        if self.supports_temperature is None:
            self.supports_temperature = self.temperature is not None
        if self.temperature_minimum > self.temperature_maximum:
            raise ValueError("Temperature minimum must not exceed maximum.")
        if self.temperature is not None and (
            not self.supports_temperature
            or not self.temperature_minimum <= self.temperature <= self.temperature_maximum
        ):
            raise ValueError("Profile temperature is outside its declared capability.")
        return self


class Settings(BaseSettings):
    app_env: str = "development"
    database_url: str
    llm_provider: str = "demo"
    target_profiles: list[TargetProfile] = Field(default_factory=list, max_length=100)
    assistant_enabled: bool = True
    assistant_model: str = "gpt-4o-mini"
    assistant_base_url: str = ""
    assistant_api_key: SecretStr = SecretStr("")
    judge_model: str = ""
    judge_base_url: str = ""
    judge_api_key: SecretStr = SecretStr("")
    judge_profile_id: str = ""
    judge_profile_revision: int = 1
    project_id: str = "prototype"
    auth_mode: Literal["browser_session", "oidc", "development"] = "browser_session"
    browser_session_idle_days: int = Field(default=30, ge=1, le=90)
    browser_session_absolute_days: int = Field(default=90, ge=1, le=365)
    browser_session_secure_cookie: bool = True
    browser_session_trusted_origins: list[str] = Field(default_factory=list, max_length=20)
    dev_subject: str = ""
    oidc_issuer: str = ""
    oidc_audience: str = ""
    oidc_jwks_url: str = ""
    authorized_subjects: list[str] = Field(default_factory=list)
    assistant_timeout_seconds: float = Field(default=30.0, gt=0, le=120, allow_inf_nan=False)
    openai_base_url: str = "https://api.openai.com/v1"
    approved_model_endpoints: list[str] = Field(
        default_factory=lambda: ["https://api.openai.com/v1"]
    )
    openai_api_key: SecretStr = SecretStr("")
    cors_origins: list[AnyHttpUrl] = Field(
        default_factory=lambda: [AnyHttpUrl("http://localhost:5173")]
    )

    model_config = SettingsConfigDict(
        env_file=("../.env", ".env"), extra="ignore", hide_input_in_errors=True
    )

    def model_connection(
        self, role: Literal["target", "assistant", "judge"] = "target"
    ) -> tuple[str, str]:
        """Use an explicit role connection, or the legacy shared connection when omitted."""
        if role != "target":
            base_url = getattr(self, f"{role}_base_url")
            api_key = getattr(self, f"{role}_api_key").get_secret_value().strip()
            if base_url or api_key:
                return base_url, api_key
        return self.openai_base_url, self.openai_api_key.get_secret_value().strip()

    def model_connection_is_approved(
        self, role: Literal["target", "assistant", "judge"] = "target"
    ) -> bool:
        base_url, api_key = self.model_connection(role)
        try:
            endpoint = urlsplit(base_url)
            return (
                base_url in self.approved_model_endpoints
                and endpoint.scheme in ("http", "https")
                and bool(endpoint.hostname)
                and not (
                    endpoint.username or endpoint.password or endpoint.query or endpoint.fragment
                )
                and bool(api_key)
                and api_key != "your-openai-api-key-here"
            )
        except ValueError:
            return False

    @model_validator(mode="after")
    def shared_endpoints(self):
        # Older App Service helpers wrote the adapter name. Keep those deployments
        # working while documenting openai as the canonical operator setting.
        self.llm_provider = self.llm_provider.strip().lower()
        if self.llm_provider == "openai_compatible":
            self.llm_provider = "openai"
        if len({p.profile_id for p in self.target_profiles}) != len(self.target_profiles):
            raise ValueError("Target profile identifiers must be unique.")
        for role in ("assistant", "judge"):
            base_url = getattr(self, f"{role}_base_url")
            api_key = getattr(self, f"{role}_api_key").get_secret_value().strip()
            if bool(base_url) != bool(api_key):
                raise ValueError(f"Configure both the {role} endpoint and API key.")
        if self.app_env != "development":
            for role in ("target", "assistant", "judge"):
                base_url, _ = self.model_connection(role)
                if base_url not in self.approved_model_endpoints or not base_url.startswith(
                    "https://"
                ):
                    raise ValueError("Shared mode requires a server-approved HTTPS model endpoint.")
            if (
                self.auth_mode == "oidc"
                and self.oidc_jwks_url
                and not self.oidc_jwks_url.startswith("https://")
            ):
                raise ValueError("Shared mode requires an HTTPS JWKS endpoint.")
        if self.auth_mode == "development" and self.app_env != "development":
            raise ValueError("Development identity is prohibited outside development.")
        if self.auth_mode == "oidc" and not all(
            (self.oidc_issuer, self.oidc_audience, self.oidc_jwks_url, self.authorized_subjects)
        ):
            raise ValueError("OIDC requires issuer, audience, JWKS URL and authorized subjects.")
        if self.auth_mode == "browser_session":
            if self.browser_session_idle_days > self.browser_session_absolute_days:
                raise ValueError("Session inactivity lifetime must not exceed absolute lifetime.")
            if not self.browser_session_trusted_origins:
                raise ValueError("Browser sessions require explicit trusted origins.")
            origins = self.browser_session_trusted_origins
            for origin in [*origins, *(str(o).rstrip("/") for o in self.cors_origins)]:
                parsed = urlsplit(origin)
                if (
                    parsed.scheme not in ("https", "http")
                    or not parsed.hostname
                    or parsed.username
                    or parsed.password
                    or parsed.query
                    or parsed.fragment
                    or parsed.path
                    or origin != f"{parsed.scheme}://{parsed.netloc}"
                    or "*" in origin
                ):
                    raise ValueError("Use exact HTTP(S) origins without paths or credentials.")
                if parsed.scheme == "http" and (
                    self.app_env != "development"
                    or parsed.hostname not in ("localhost", "127.0.0.1", "::1")
                ):
                    raise ValueError("HTTP origins are allowed only for development loopback.")
            if not self.browser_session_secure_cookie and (
                self.app_env != "development"
                or any(
                    urlsplit(o).hostname not in ("localhost", "127.0.0.1", "::1") for o in origins
                )
            ):
                raise ValueError("Insecure cookies are allowed only for development loopback.")
            if any(str(o).rstrip("/") not in origins for o in self.cors_origins):
                raise ValueError("Credentialed CORS origins must also be explicit trusted origins.")
        return self

    @property
    def browser_session_cookie_name(self) -> str:
        return (
            "__Host-harness_session"
            if self.browser_session_secure_cookie
            else "harness_session_dev"
        )


@lru_cache
def get_settings() -> Settings:
    env_file = os.getenv("LLM_ENV_FILE")
    if env_file:
        return Settings(_env_file=env_file)  # type: ignore[call-arg]
    return Settings()  # type: ignore[call-arg]
