"""Fail-closed auth configuration exclusively for the UrTruck TEST ingress."""
from dataclasses import dataclass, field
from pathlib import Path
import base64
import json
import re

PROD_AUTH_HOST = "pymddxenwtjcbmrafvnc"
TEST_STATE_ROOT = Path("/var/lib/urtruck-test-20261220")
TEST_141_STATE_ROOT = Path("/var/lib/urtruck-test-141-20261220")
SHARED_AUTH_URL = "https://" + PROD_AUTH_HOST + ".supabase.co"
SHARED_VERIFY_SOCKET = "/run/urtruck-auth-test-20261220/shared-verify.sock"
HOSTED_URL = re.compile(r"https://([a-z0-9]{20})\.supabase\.co")
SELFHOSTED_AUTH_URL = "https://pro-test.urtruck.kz:18448"
SELFHOSTED_AUTH_REF = "urtruck-auth-test-20261220"
SELFHOSTED_VERIFY_SOCKET = "/run/urtruck-auth-test-20261220/verify.sock"
SELFHOSTED_SMTP_HOST = "smtp.gmail.com"
SELFHOSTED_SMTP_SOCKET = "/run/urtruck-test-smtp-20261220/gmail.sock"
MAIL = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")


@dataclass(frozen=True)
class TestAuthPolicy:
    mode: str
    emails: frozenset[str]
    issuer: str = ""
    public_key: str = field(default="", repr=False)


def _email(value):
    return str(value or "").strip().casefold()


def _public_key_matches(key, ref):
    if ref not in {SELFHOSTED_AUTH_REF, PROD_AUTH_HOST} and re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]{16,}", key):
        return True
    try:
        parts = key.split(".")
        if len(parts) != 3:
            return False
        encoded = parts[1] + "=" * (-len(parts[1]) % 4)
        claims = json.loads(base64.urlsafe_b64decode(encoded))
        return claims.get("role") == "anon" and claims.get("ref") == ref
    except (ValueError, TypeError, AttributeError):
        return False


def load_test_auth_policy(env):
    """Reject ambiguous deployment config before importing the backend."""
    db = Path(env.get("DB_PATH", "")).resolve()
    if (env.get("URTRUCK_ENV") != "test" or env.get("ENV") != "test"
            or env.get("BETA_MODE") != "false"
            or db not in {root.resolve() / "security.db" for root in (TEST_STATE_ROOT, TEST_141_STATE_ROOT)}):
        raise RuntimeError("isolated TestFlight environment required")
    mode = env.get("URTRUCK_TEST_AUTH_MODE", "reviewer")
    if mode == "reviewer":
        email, code = _email(env.get("REVIEWER_DEMO_EMAIL")), env.get("REVIEWER_DEMO_CODE", "")
        if (not email.startswith("testflight-") or not email.endswith("@example.invalid")
                or len(code) != 4 or not code.isdigit() or code in {"0000", "1975"}):
            raise RuntimeError("owner-only test identity required")
        return TestAuthPolicy(mode, frozenset({email}))
    if mode != "real":
        raise RuntimeError("invalid TEST authentication mode")
    if env.get("REVIEWER_DEMO_EMAIL") != "":
        raise RuntimeError("reviewer bypass must be disabled in real TEST")
    emails = frozenset(_email(e) for e in env.get("URTRUCK_TEST_AUTH_EMAILS", "").split(","))
    if (not 1 <= len(emails) <= 32 or
            any(not MAIL.fullmatch(e) or e.endswith(".invalid") for e in emails)):
        raise RuntimeError("explicit real TEST identity allowlist required")
    issuer = env.get("SUPABASE_AUTH_URL", "").rstrip("/")
    match = HOSTED_URL.fullmatch(issuer)
    key = env.get("SUPABASE_AUTH_ANON_KEY", "").strip()
    ref = SELFHOSTED_AUTH_REF if issuer == SELFHOSTED_AUTH_URL else (match[1] if match else "")
    shared = issuer == SHARED_AUTH_URL and env.get("URTRUCK_TEST_SHARED_IDENTITY") == "true"
    if not ref or (ref == PROD_AUTH_HOST and not shared) or not _public_key_matches(key, ref):
        raise RuntimeError("dedicated non-production TEST OAuth realm required")
    smtp = ("EMAIL_SMTP_HOST", "EMAIL_SMTP_USER", "EMAIL_SMTP_PASSWORD", "EMAIL_FROM")
    try:
        port = int(env.get("EMAIL_SMTP_PORT", "587"))
    except (ValueError, TypeError):
        port = 0
    if (not all(env.get(k, "").strip() for k in smtp) or not 1 <= port <= 65535
            or (port != 465 and env.get("EMAIL_USE_TLS", "").lower() not in {"true", "yes", "1"})):
        raise RuntimeError("real TLS email delivery required in TEST")
    if (issuer == SELFHOSTED_AUTH_URL or shared) and (env.get("EMAIL_SMTP_HOST") != SELFHOSTED_SMTP_HOST or port != 465):
        raise RuntimeError("self-hosted TEST requires its fixed TLS SMTP relay")
    return TestAuthPolicy(mode, emails, issuer, key)
