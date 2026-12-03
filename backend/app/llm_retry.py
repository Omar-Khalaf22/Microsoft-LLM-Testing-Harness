import logging
import socket
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from http.client import IncompleteRead
from urllib.error import HTTPError, URLError

import httpx

logger = logging.getLogger(__name__)
TRANSIENT_STATUSES = {429, 500, 502, 503, 504}


def transport_failure(error):
    while isinstance(error, RuntimeError) and error.__cause__ is not None:
        error = error.__cause__
    if isinstance(error, (HTTPError, httpx.HTTPStatusError)):
        if isinstance(error, HTTPError):
            status, headers = error.code, error.headers
        else:
            status, headers = error.response.status_code, error.response.headers
        if status in TRANSIENT_STATUSES:
            return f"http_{status}", retry_delay(headers.get("Retry-After") if headers else None)
        return None
    if isinstance(error, URLError):
        error = error.reason
    if isinstance(error, (TimeoutError, httpx.TimeoutException)):
        return "timeout", 0
    if isinstance(error, socket.gaierror) and error.errno == socket.EAI_AGAIN:
        return "connection", 0
    if isinstance(
        error, (ConnectionError, IncompleteRead, httpx.NetworkError, httpx.RemoteProtocolError)
    ):
        return "connection", 0
    return None


def retry_delay(value):
    if not value:
        return 0
    try:
        seconds = int(value)
    except ValueError:
        try:
            seconds = (parsedate_to_datetime(value) - datetime.now(UTC)).total_seconds()
        except (ValueError, TypeError, OverflowError):
            return 0
    return min(2, max(0, seconds))


def log_retry(feature, attempt, category, outcome):
    logger.info("feature=%s attempt=%d category=%s outcome=%s", feature, attempt, category, outcome)
