"""Авторизация узкого серверного канала чтения публичного рынка для TEST."""
from collections import deque
from hashlib import sha256
import hmac
import logging
import os
import re
from threading import Lock
from time import monotonic

from fastapi import Header, HTTPException, Request, Response

import config

logger = logging.getLogger(__name__)
_PATH = re.compile(
    r"^/api/v1/test-readonly/(?:market/(?:cargos|trips)(?:/[A-Za-z0-9_-]{1,200})?"
    r"|external-freight(?:/count|/directory|/items/[A-Za-z0-9_-]{1,200})?)$"
)
_WINDOW_SECONDS = 60.0
_MAX_REQUESTS_PER_WINDOW = 120
_REQUESTS = deque()
_LOCK = Lock()


def authorize_test_readonly(
    request: Request,
    response: Response,
    authorization: str | None = Header(None, alias="Authorization"),
    role: str | None = Header(None, alias="X-UrTruck-Readonly-Role"),
):
    """Проверяет один токен только на allowlist GET-эндпоинтов production."""
    if config.URTRUCK_ENV != "production":
        raise HTTPException(status_code=404, detail="readonly_source_unavailable")
    if request.method != "GET" or not _PATH.fullmatch(request.url.path):
        raise HTTPException(status_code=403, detail="readonly_scope_denied")
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Vary"] = "Authorization, X-UrTruck-Readonly-Role"

    configured_hash = os.getenv("URTRUCK_TEST_READONLY_TOKEN_SHA256", "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", configured_hash):
        raise HTTPException(status_code=503, detail="readonly_source_unavailable")
    if not isinstance(authorization, str) or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="readonly_auth_required")
    token = authorization[7:]
    if not token or len(token) > 512:
        raise HTTPException(status_code=401, detail="readonly_auth_required")
    supplied_hash = sha256(token.encode("utf-8")).hexdigest()
    if not hmac.compare_digest(supplied_hash, configured_hash):
        logger.warning("test_readonly_denied path=%s reason=invalid_token", request.url.path)
        raise HTTPException(status_code=401, detail="readonly_auth_required")

    if request.url.path.startswith("/api/v1/test-readonly/external-freight"):
        if role not in {"driver", "client"}:
            raise HTTPException(status_code=403, detail="readonly_role_required")
    elif role is not None:
        raise HTTPException(status_code=403, detail="readonly_role_not_allowed")

    now = monotonic()
    with _LOCK:
        while _REQUESTS and now - _REQUESTS[0] >= _WINDOW_SECONDS:
            _REQUESTS.popleft()
        if len(_REQUESTS) >= _MAX_REQUESTS_PER_WINDOW:
            raise HTTPException(status_code=429, detail="readonly_rate_limited")
        _REQUESTS.append(now)

    logger.info("test_readonly_allowed path=%s role=%s", request.url.path, role or "public")
    return {"id": "test-readonly-service", "role": role}


def reset_rate_limit_for_tests():
    with _LOCK:
        _REQUESTS.clear()
