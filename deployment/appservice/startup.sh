#!/bin/bash
set -eu
# Oryx activates its Python environment before executing this startup command.
# Database migrations are an explicit operator step, never an application startup action.
exec python -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1 --no-access-log
