"""Restricted ingress for isolated owner TestFlight, never production."""
import json
import os
from pathlib import Path

if (os.environ.get("URTRUCK_ENV") != "test" or os.environ.get("ENV") != "test"
        or Path(os.environ.get("DB_PATH", "")).resolve().name != "security.db"
        or not os.environ.get("DB_PATH", "").startswith("/var/lib/urtruck-test-20261220/")
        or os.environ.get("BETA_MODE") != "false"):
    raise RuntimeError("isolated TestFlight environment required")
EMAIL = os.environ.get("REVIEWER_DEMO_EMAIL", "").casefold()
CODE = os.environ.get("REVIEWER_DEMO_CODE", "")
if not EMAIL.startswith("testflight-") or not EMAIL.endswith("@example.invalid") or len(CODE) != 4 or not CODE.isdigit() or CODE in {"0000", "1975"}:
    raise RuntimeError("owner-only test identity required")

from main import app as backend
from database import registration_dal

LOGIN = {"/api/v1/register/email/send", "/api/v1/register/email/verify"}
PUBLIC = {"/health", "/api/version"}
DENIED = ("/api/v1/admin", "/api/v1/qa", "/api/v1/telegram", "/api/v1/register/social")

async def deny(send, status=401):
    await send({"type":"http.response.start","status":status,"headers":[(b"content-type", b"application/json"),(b"cache-control",b"no-store")]})
    await send({"type":"http.response.body","body":b'{"detail":"TEST authorization required"}'})

async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        return await backend(scope, receive, send)
    if scope["type"] == "websocket":
        return await send({"type":"websocket.close","code":1008})
    if scope["type"] != "http":
        return
    path, method = scope["path"], scope["method"]
    if path in PUBLIC and method in {"GET","HEAD"}:
        return await backend(scope, receive, send)
    if path in LOGIN and method == "POST":
        chunks = bytearray()
        while True:
            message = await receive()
            if message["type"] != "http.request":
                return await deny(send)
            chunks.extend(message.get("body", b""))
            if len(chunks) > 4096:
                return await deny(send, 413)
            if not message.get("more_body"):
                break
        try:
            body = json.loads(chunks)
            if not isinstance(body, dict) or str(body.get("email","")).strip().casefold() != EMAIL:
                return await deny(send, 403)
            if body.get("guest_token"):
                return await deny(send, 403)
        except (ValueError, TypeError):
            return await deny(send, 400)
        replayed = False
        async def replay():
            nonlocal replayed
            if replayed:
                return await receive()
            replayed = True
            return {"type":"http.request","body":bytes(chunks),"more_body":False}
        return await backend(scope, replay, send)
    if not path.startswith("/api/v1/") or path.startswith(DENIED) or (path.startswith("/api/v1/register/") and path != "/api/v1/register/logout"):
        return await deny(send, 403)
    values = [v for k,v in scope.get("headers",[]) if k.lower() == b"authorization"]
    if len(values) != 1 or not values[0].startswith(b"Bearer "):
        return await deny(send)
    try:
        token=values[0][7:].decode("ascii")
        if not 1 <= len(token) <= 256:
            return await deny(send)
        user_id=registration_dal.get_driver_by_token(token)
        user=registration_dal.get_driver(user_id) if user_id else None
    except (ValueError, UnicodeError):
        return await deny(send)
    if not user or str(user.get("email","")).casefold() != EMAIL:
        return await deny(send)
    return await backend(scope, receive, send)
