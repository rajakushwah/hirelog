"""Authenticator-app codes (TOTP, RFC 6238): 6 digits, 30-second steps, HMAC-SHA1.

HMAC-SHA1 is what RFC 6238 and every mainstream authenticator app use; HMAC's security doesn't rest on SHA-1
collision resistance, and apps such as Google and Microsoft Authenticator ignore other algorithms.
"""
import base64
import hmac
import io
import secrets
import struct
import time
from typing import Optional
from urllib.parse import quote, urlencode

import segno

STEP_S = 30
DIGITS = 6
ISSUER = "HireLog"


def new_secret() -> str:
    """160-bit secret, base32 without padding (the form authenticator apps expect)."""
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def _code(secret: str, step: int) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    digest = hmac.new(key, struct.pack(">Q", step), "sha1").digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(value % 10**DIGITS).zfill(DIGITS)


def current_step(now: Optional[float] = None) -> int:
    return int((time.time() if now is None else now) // STEP_S)


def verify(secret: str, code: str, last_step: int, now: Optional[float] = None) -> Optional[int]:
    """Accepts the current step and one either side (clock drift). Returns the matched step, or None.
    Steps at or before last_step are refused so an observed code can't be reused."""
    code = "".join(ch for ch in code if ch.isdigit())
    if len(code) != DIGITS:
        return None
    step = current_step(now)
    for candidate in (step - 1, step, step + 1):
        if candidate > last_step and hmac.compare_digest(_code(secret, candidate), code):
            return candidate
    return None


def provisioning_uri(secret: str, account: str) -> str:
    label = quote(f"{ISSUER}:{account}")
    params = urlencode({"secret": secret, "issuer": ISSUER, "algorithm": "SHA1", "digits": DIGITS, "period": STEP_S})
    return f"otpauth://totp/{label}?{params}"


def qr_svg_data_uri(uri: str) -> str:
    buf = io.BytesIO()
    segno.make(uri, error="m").save(buf, kind="svg", scale=5, border=2, dark="#1f2937", light="#ffffff")
    return "data:image/svg+xml;base64," + base64.b64encode(buf.getvalue()).decode()
