"""Manual local process-restart acceptance check, using a disposable fixture only.

From backend: python tests/check_browser_restart.py
Requires the explicit disposable loopback DATABASE_URL from START_HERE.md.
No cookies/CSRF values are printed, persisted, or passed on process command lines.
"""

import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
from sqlalchemy.engine import make_url


def main():
    url = make_url(os.environ["DATABASE_URL"])
    if (
        url.host != "127.0.0.1"
        or url.port != 55489
        or url.database not in ("harness_cookie_test", "harness_cookie_browser")
    ):
        raise RuntimeError("Use only the explicitly created disposable cookie-test database.")
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    environment = dict(
        os.environ,
        APP_ENV="development",
        AUTH_MODE="browser_session",
        LLM_PROVIDER="demo",
        BROWSER_SESSION_SECURE_COOKIE="false",
        BROWSER_SESSION_TRUSTED_ORIGINS=f'["{origin}"]',
        CORS_ORIGINS="[]",
        LLM_ENV_FILE=str(Path(__file__).parent / "no-runtime-env-file"),
    )
    process = None
    with (
        tempfile.TemporaryFile() as log,
        httpx.Client(base_url=origin, headers={"Origin": origin}, timeout=5) as browser,
    ):

        def start():
            nonlocal process
            process = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "app.main:app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(port),
                    "--no-access-log",
                ],
                cwd=Path(__file__).resolve().parents[1],
                env=environment,
                stdout=log,
                stderr=subprocess.STDOUT,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError("Local fixture server exited before readiness.")
                try:
                    if browser.get("/ready").status_code == 200:
                        return
                except httpx.TransportError:
                    pass
                time.sleep(0.05)
            raise RuntimeError("Local fixture server did not become ready.")

        def stop():
            if process is not None and process.poll() is None:
                process.terminate()
                process.wait(timeout=10)

        try:
            start()
            response = browser.post("/auth/browser-session")
            assert response.status_code == 200
            first = response.json()
            browser.headers["X-CSRF-Token"] = first["csrf_token"]
            created = browser.post(
                "/tests",
                json={
                    "name": "Process restart fixture",
                    "objective": "Return JSON",
                    "prompt": "Return JSON with count 3",
                    "base_system_prompt": None,
                    "custom_system_prompt": None,
                    "criteria": [{"criterion_id": "valid_json", "parameters": {}, "weight": 100}],
                },
            )
            assert created.status_code == 201
            test_id = created.json()["test_id"]
            first_process = process.pid
            stop()
            start()
            assert process.pid != first_process
            identity = browser.get("/auth/me")
            assert identity.status_code == 200
            assert identity.json()["project_id"] == first["project_id"]
            assert identity.json()["subject"] == first["subject"]
            assert browser.get(f"/tests/{test_id}/versions/1").status_code == 200
            assert (
                browser.post(
                    "/tests",
                    json={
                        "name": "After process restart",
                        "objective": "Return JSON",
                        "prompt": "Return JSON",
                        "base_system_prompt": None,
                        "custom_system_prompt": None,
                        "criteria": [
                            {"criterion_id": "valid_json", "parameters": {}, "weight": 100}
                        ],
                    },
                ).status_code
                == 201
            )
            print(
                "Process restart passed: same retained cookie, database workspace, principal, "
                "saved definition and CSRF authority survived a real backend process replacement."
            )
        finally:
            stop()


if __name__ == "__main__":
    main()
