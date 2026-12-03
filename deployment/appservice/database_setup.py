"""Explicit, interactive migration step inside the private-network App Service shell."""

import getpass
import os
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from psycopg import sql
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

ROLE = "llm_harness_app"
LOCK = 741260026


def setup(runtime_url: str, admin_password: str, root: Path) -> None:
    """Migrate with the operator identity, then grant only the runtime privileges needed."""
    runtime = make_url(runtime_url)
    if runtime.username != ROLE or runtime.database != "llm_harness":
        raise ValueError("Expected the dedicated harness runtime database and login.")
    if not runtime.password:
        raise ValueError("Runtime password is not configured.")
    if os.environ.get("APP_ENV") == "production" and (
        not runtime.host
        or not runtime.host.endswith(".postgres.database.azure.com")
        or runtime.query.get("sslmode") != "verify-full"
    ):
        raise ValueError("Production database setup requires the Azure host and verified TLS.")
    admin = runtime.set(username="harness_admin", password=admin_password)
    engine = create_engine(admin, hide_parameters=True, echo=False)
    old_url = os.environ.get("DATABASE_URL")
    try:
        # Migration imports initialize app.database, so provide the migration connection
        # only to this short-lived process. Nothing writes it to App Service settings.
        os.environ["DATABASE_URL"] = admin.render_as_string(hide_password=False)
        with engine.connect() as connection:
            connection.execute(text("SELECT pg_advisory_lock(:key)"), {"key": LOCK})
            connection.commit()
            try:
                with connection.begin():
                    cursor = connection.connection.cursor()
                    try:
                        if not cursor.execute(
                            "SELECT 1 FROM pg_roles WHERE rolname = %s", (ROLE,)
                        ).fetchone():
                            cursor.execute(
                                sql.SQL("CREATE ROLE {} LOGIN").format(sql.Identifier(ROLE))
                            )
                        attributes = cursor.execute(
                            "SELECT rolsuper, rolcreatedb, rolcreaterole, "
                            "rolreplication, rolbypassrls "
                            "FROM pg_roles WHERE rolname = %s",
                            (ROLE,),
                        ).fetchone()
                        memberships = cursor.execute(
                            "SELECT count(*) FROM pg_auth_members "
                            "WHERE member = (SELECT oid FROM pg_roles WHERE rolname = %s)",
                            (ROLE,),
                        ).fetchone()
                        if any(attributes) or memberships[0]:
                            raise RuntimeError(
                                "An existing runtime role has unexpected privileges."
                            )
                        cursor.execute(
                            sql.SQL(
                                "ALTER ROLE {} WITH LOGIN NOCREATEDB "
                                "NOCREATEROLE NOINHERIT PASSWORD {}"
                            ).format(sql.Identifier(ROLE), sql.Literal(runtime.password))
                        )
                    finally:
                        cursor.close()
                config = Config(str(root / "alembic.ini"))
                config.set_main_option("script_location", str(root / "alembic"))
                config.attributes["connection"] = connection
                command.upgrade(config, "head")
                if connection.in_transaction():
                    connection.commit()
                with connection.begin():
                    connection.execute(
                        text("REVOKE CONNECT, TEMPORARY ON DATABASE llm_harness FROM PUBLIC")
                    )
                    connection.execute(text("REVOKE CREATE ON SCHEMA public FROM PUBLIC"))
                    connection.execute(
                        text("GRANT CONNECT ON DATABASE llm_harness TO llm_harness_app")
                    )
                    connection.execute(text("GRANT USAGE ON SCHEMA public TO llm_harness_app"))
                    connection.execute(
                        text(
                            "GRANT SELECT, INSERT, UPDATE ON ALL TABLES "
                            "IN SCHEMA public TO llm_harness_app"
                        )
                    )
                    connection.execute(
                        text(
                            "GRANT USAGE, SELECT ON ALL SEQUENCES "
                            "IN SCHEMA public TO llm_harness_app"
                        )
                    )
                    connection.execute(
                        text("REVOKE ALL ON TABLE public.alembic_version FROM llm_harness_app")
                    )
                    connection.execute(
                        text("GRANT SELECT ON TABLE public.alembic_version TO llm_harness_app")
                    )
            finally:
                if connection.in_transaction():
                    connection.rollback()
                connection.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": LOCK})
                connection.commit()
    finally:
        engine.dispose()
        if old_url is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = old_url
    runtime_engine = create_engine(runtime, hide_parameters=True, echo=False)
    try:
        with runtime_engine.connect() as connection:
            revision = connection.scalar(text("SELECT version_num FROM public.alembic_version"))
            privileges = connection.execute(
                text(
                    "SELECT rolcreatedb, rolcreaterole, rolsuper, rolreplication, rolbypassrls "
                    "FROM pg_roles WHERE rolname = current_user"
                )
            ).one()
            can_create = connection.scalar(
                text("SELECT has_schema_privilege(current_user, 'public', 'CREATE')")
            )
            if revision != "0006_omar_storage" or any(privileges) or can_create:
                raise RuntimeError("Runtime schema or privilege verification failed.")
    finally:
        runtime_engine.dispose()


def main() -> None:
    if not sys.stdin.isatty():
        raise SystemExit(
            "Use an interactive App Service shell. "
            "Do not put the administrator password in a command."
        )
    runtime_url = os.environ.get("DATABASE_URL", "")
    if not runtime_url:
        raise SystemExit(
            "DATABASE_URL is missing. Use the application shell and its active Python environment."
        )
    password = getpass.getpass("PostgreSQL administrator password (hidden): ")
    try:
        setup(runtime_url, password, Path(__file__).resolve().parent.parent)
    except Exception:
        # Some database exceptions include connection strings or SQL literals.
        raise SystemExit(
            "Database setup failed. No credentials were printed. "
            "Check the host, password, and deployment logs."
        ) from None
    finally:
        password = ""
    print(
        "Database setup passed. Runtime login verified "
        "without schema creation or role-management rights."
    )


if __name__ == "__main__":
    main()
