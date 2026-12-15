"""Authentication helpers for the ML service (no FastAPI import so they can be unit-tested)."""
from __future__ import annotations
import hmac, os


def service_ok(token) -> bool:
    expected = os.environ.get("ML_SERVICE_TOKEN", "")
    return bool(expected) and bool(token) and hmac.compare_digest(str(token), expected)


def jwt_ok(auth) -> bool:
    """Same rules as the Express backend: HS256 only, issuer/audience/exp/sub required."""
    secret = os.environ.get("JWT_SECRET", "")
    if len(secret) < 32 or not auth or not auth.lower().startswith("bearer "):
        return False
    try:
        import jwt
        jwt.decode(auth[7:].strip(), secret, algorithms=["HS256"], audience="agrisense-app", issuer="agrisense-api",
                   options={"require": ["exp", "sub", "iss", "aud"]})
        return True
    except Exception:
        return False
