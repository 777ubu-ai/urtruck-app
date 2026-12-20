"""ASGI ingress for isolated TestFlight; authentication remains in the canonical API."""
import json
import re
import time
from collections import deque
from .testflight_auth_policy import TestAuthPolicy

EMAIL_LOGIN = {"/api/v1/register/email/send", "/api/v1/register/email/verify"}
SOCIAL_LOGIN = "/api/v1/register/social/verify"
PUBLIC = {"/health", "/api/version"}
# Browser waybill links have no bearer header. Only the canonical read-only
# UUID route may receive the signed query; the downstream HMAC/expiry check
# is the authorization boundary and runs before any database access.
WAYBILL_PATH = re.compile(
    r"/api/v1/market/deals/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/waybill"
)
WAYBILL_QUERY = re.compile(
    rb"(?:exp=[1-9][0-9]{0,11}&sig=[0-9a-f]{64}|sig=[0-9a-f]{64}&exp=[1-9][0-9]{0,11})"
)
DENIED = ("/api/v1/admin", "/api/v1/qa", "/api/v1/telegram")
# Only authenticated registration actions required by the current UI.
REGISTRATION = {
    ("/api/v1/register/logout", "POST"),
    ("/api/v1/register/me", "GET"),
    ("/api/v1/register/status", "GET"),
    *{("/api/v1/register/" + path, "POST") for path in (
        "selfie", "photo", "documents/id-front", "documents/id-back",
        "license-selfie", "vehicle-photo", "cabin-photo", "documents/license",
        "documents/passport", "documents/tech-passport-back", "documents/license-back", "vehicle"
    )},
}


async def deny(send, status=401):
    await send({"type": "http.response.start", "status": status, "headers": [
        (b"content-type", b"application/json"), (b"cache-control", b"no-store")]})
    await send({"type": "http.response.body", "body": b'{"detail":"TEST authorization required"}'})


def make_testflight_ingress(backend, registration_dal, policy: TestAuthPolicy):
    # Small test-only global bound on unauthenticated external OAuth calls.
    # Do not trust forwarding headers or keep an unbounded IP dictionary.
    social_requests = deque()

    async def app(scope, receive, send):
        if scope["type"] == "lifespan":
            return await backend(scope, receive, send)
        if scope["type"] == "websocket":
            return await send({"type": "websocket.close", "code": 1008})
        if scope["type"] != "http":
            return
        path, method = scope["path"], scope["method"]
        if path in PUBLIC and method in {"GET", "HEAD"}:
            return await backend(scope, receive, send)
        if (policy.mode == "real" and method == "GET"
                and WAYBILL_PATH.fullmatch(path)
                and WAYBILL_QUERY.fullmatch(scope.get("query_string", b""))):
            return await backend(scope, receive, send)
        is_social = path == SOCIAL_LOGIN and policy.mode == "real"
        if method == "POST" and (path in EMAIL_LOGIN or is_social):
            chunks = bytearray()
            limit = 20_480 if is_social else 4096
            while True:
                message = await receive()
                if message["type"] != "http.request":
                    return await deny(send)
                chunks.extend(message.get("body", b""))
                if len(chunks) > limit:
                    return await deny(send, 413)
                if not message.get("more_body"):
                    break
            try:
                body = json.loads(chunks)
                if not isinstance(body, dict):
                    return await deny(send, 400)
                if body.get("guest_token"):
                    return await deny(send, 403)
                if is_social:
                    token = body.get("access_token")
                    if not isinstance(token, str) or not 1 <= len(token.strip()) <= 16_384:
                        return await deny(send, 400)
                    now = time.monotonic()
                    while social_requests and social_requests[0] <= now - 60:
                        social_requests.popleft()
                    if len(social_requests) >= 30:
                        return await deny(send, 429)
                    social_requests.append(now)
                    # Canonical social_auth verifies token and allowlists the
                    # *server-verified* email BEFORE provisioning a user.
                elif str(body.get("email", "")).strip().casefold() not in policy.emails:
                    return await deny(send, 403)
            except (ValueError, TypeError):
                return await deny(send, 400)
            replayed = False

            async def replay():
                nonlocal replayed
                if replayed:
                    return await receive()
                replayed = True
                return {"type": "http.request", "body": bytes(chunks), "more_body": False}

            return await backend(scope, replay, send)
        if not path.startswith("/api/v1/") or path.startswith(DENIED):
            return await deny(send, 403)
        if path.startswith("/api/v1/register/"):
            allowed = REGISTRATION if policy.mode == "real" else {("/api/v1/register/logout", "POST")}
            if (path, method) not in allowed:
                return await deny(send, 403)
        values = [v for k, v in scope.get("headers", []) if k.lower() == b"authorization"]
        if len(values) != 1 or not values[0].startswith(b"Bearer "):
            return await deny(send)
        try:
            token = values[0][7:].decode("ascii")
            if not 1 <= len(token) <= 256:
                return await deny(send)
            # The active role may be a secondary profile without its own email.
            # Resolve the verified account principal from the same authenticated
            # session; the DAL already verifies active-profile ownership.
            account_id = registration_dal.principal_driver_for_token(token)
            user = registration_dal.get_driver(account_id) if account_id else None
        except (ValueError, UnicodeError):
            return await deny(send)
        if (not user or user.get("status") == "deleted" or
                str(user.get("email", "")).strip().casefold() not in policy.emails):
            return await deny(send)
        return await backend(scope, receive, send)

    return app
