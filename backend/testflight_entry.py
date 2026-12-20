"""Restricted ingress for isolated owner TestFlight, never production."""
import os

from services.testflight_auth_policy import load_test_auth_policy
from services.testflight_ingress import make_testflight_ingress

policy = load_test_auth_policy(os.environ)

# Import the backend only after the deployment was verified.
from main import app as backend
from database import registration_dal

if policy.mode == "real":
    from api import social_auth
    from services import email_service
    if social_auth.SUPABASE_AUTH_URL != policy.issuer or social_auth.SUPABASE_AUTH_ANON_KEY != policy.public_key:
        raise RuntimeError("TEST backend issuer mismatch")
    if not email_service.is_configured() or not email_service.info()["tls_config_valid"]:
        raise RuntimeError("TEST email transport is not real TLS SMTP")

app = make_testflight_ingress(backend, registration_dal, policy)
