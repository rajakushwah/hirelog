"""Authenticator-app codes (TOTP, RFC 6238): 6 digits, 30-second steps, HMAC-SHA1."""

import base64
import hmac
import io
import secrets
import struct
import time
from typing import Optional
from urllib.parse import quote, urlencode

STEP_S = 30
DIGITS = 6
ISSUER = "HireLog"


def new_secret() -> str:
    """160-bit secret, base32 without padding."""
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
    """Accept current step +/- 1 for clock drift while blocking replay of used steps."""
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


def qr_payload(uri: str) -> tuple[str, list[str]]:
    """Return (svg_data_uri, binary_matrix_rows) using segno or qrcode when available."""
    try:
        import segno  # type: ignore

        qr = segno.make(uri, error="m")
        buf = io.BytesIO()
        qr.save(buf, kind="svg", scale=5, border=2, dark="#1f2937", light="#ffffff")
        data_uri = "data:image/svg+xml;base64," + base64.b64encode(buf.getvalue()).decode()
        matrix = ["".join("1" if cell else "0" for cell in row) for row in qr.matrix]
        return data_uri, matrix
    except ImportError:
        pass

    try:
        import qrcode  # type: ignore

        qr = qrcode.QRCode(border=2, box_size=5)
        qr.add_data(uri)
        qr.make(fit=True)
        mat = qr.get_matrix()
        matrix = ["".join("1" if cell else "0" for cell in row) for row in mat]
        return "", matrix
    except ImportError:
        return "", []
