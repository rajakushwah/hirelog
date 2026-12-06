import io
import secrets
import time
from datetime import timedelta

import pytest
from pypdf import PdfReader
from sqlalchemy import select, update
from starlette.requests import Request

from app import mfa
from app.config import get_settings
from app.db import get_sessionmaker
from app.deps import client_ip
from app.models import User, UserSession, utcnow
from app.routers import auth, exports as exports_router
from app.security import limiter
from app.services.exports import build_pdf

from .conftest import make_admin, make_client, signup
from .test_billing import _period_end, _webhook, razorpay  # noqa: F401  (fixture)
from .test_data import make_app, make_round, png_bytes


def _code(secret: str, offset: int = 0) -> str:
    return mfa._code(secret, mfa.current_step() + offset)


# ---------- Authenticator codes ----------
def test_totp_matches_rfc6238_vector():
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"  # base32 of "12345678901234567890"
    assert mfa._code(secret, 59 // 30) == "287082"
    assert mfa._code(secret, 1111111109 // 30) == "081804"
    assert mfa.verify(secret, "287082", 0, now=59) == 1
    assert mfa.verify(secret, "287082", 1, now=59) is None  # already used
    assert mfa.verify(secret, "000000", 0, now=59) is None


async def test_admin_must_set_up_and_verify_mfa(client):
    me = (await client.get("/api/auth/me")).json()
    async with get_sessionmaker()() as db:
        await db.execute(update(User).where(User.user_id == me["user_id"]).values(is_admin=True))
        await db.commit()

    async with make_client() as second:
        await second.post("/api/auth/login", json={"email": me["email"], "password": "correct horse battery"})
        assert (await second.get("/api/auth/me")).status_code == 200

        assert (await client.get("/api/admin/overview")).json()["detail"] == "mfa_setup_required"
        setup = (await client.post("/api/auth/mfa/setup")).json()
        assert setup["uri"].startswith("otpauth://totp/HireLog") and setup["qr"].startswith("data:image/svg+xml;base64,")
        assert (await client.post("/api/auth/mfa/enable", json={"code": "123456"})).status_code == 400
        r = await client.post("/api/auth/mfa/enable", json={"code": _code(setup["secret"])})
        assert r.status_code == 200 and r.json() == {"required": True, "enabled": True, "verified": True}
        assert (await client.get("/api/admin/overview")).status_code == 200
        # The password-only session elsewhere was ended when the authenticator was turned on.
        assert (await second.get("/api/auth/me")).status_code == 401

    async with make_client() as fresh:
        await fresh.post("/api/auth/login", json={"email": me["email"], "password": "correct horse battery"})
        assert (await fresh.get("/api/admin/overview")).json()["detail"] == "mfa_required"
        assert (await fresh.post("/api/auth/mfa/setup")).status_code == 409
        # The code used to enable it can't be replayed; the next step's code works.
        assert (await fresh.post("/api/auth/mfa/verify", json={"code": _code(setup["secret"])})).status_code == 400
        assert (await fresh.post("/api/auth/mfa/verify", json={"code": _code(setup["secret"], 1)})).status_code == 200
        assert (await fresh.get("/api/admin/overview")).status_code == 200


async def test_mfa_guesses_are_rate_limited(client):
    me = (await client.get("/api/auth/me")).json()
    await make_admin(client, me["email"])
    limiter.reset()
    codes = [(await client.post("/api/auth/mfa/verify", json={"code": "000000"})).status_code for _ in range(6)]
    assert codes[:5] == [400] * 5 and codes[5] == 429


async def test_mfa_is_admin_only(client):
    assert (await client.post("/api/auth/mfa/setup")).status_code == 404
    assert (await client.get("/api/auth/mfa")).json() == {"required": False, "enabled": False, "verified": False}


async def test_destructive_admin_actions_need_a_recent_code(client, other):
    me = (await client.get("/api/auth/me")).json()
    secret = await make_admin(client, me["email"])
    target = (await other.get("/api/auth/me")).json()
    async with get_sessionmaker()() as db:
        await db.execute(update(UserSession).where(UserSession.user_id == me["user_id"])
                         .values(mfa_at=utcnow() - timedelta(minutes=11)))
        await db.commit()

    assert (await client.get("/api/admin/overview")).status_code == 200
    r = await client.post(f"/api/admin/users/{target['user_id']}/admin")
    assert r.status_code == 403 and r.json()["detail"] == "mfa_reauth_required"
    assert (await client.post("/api/auth/mfa/verify", json={"code": _code(secret, 1)})).status_code == 200
    assert (await client.post(f"/api/admin/users/{target['user_id']}/admin")).status_code == 204

    # Removing admin also removes their authenticator, so a later re-grant starts clean.
    async with get_sessionmaker()() as db:
        await db.execute(update(User).where(User.user_id == target["user_id"]).values(totp_secret=mfa.new_secret()))
        await db.commit()
    assert (await client.delete(f"/api/admin/users/{target['user_id']}/admin")).status_code == 204
    async with get_sessionmaker()() as db:
        assert (await db.get(User, target["user_id"])).totp_secret is None


# ---------- Google sign-in can't be pre-hijacked ----------
@pytest.fixture
def fake_google(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "google_client_id", "test-client")
    monkeypatch.setattr(s, "google_client_secret", secrets.token_hex(8))
    claims: dict = {}

    class Resp:
        def raise_for_status(self):
            pass

        def json(self):
            return {"id_token": "signed.jwt.token"}

    class Http:
        def __init__(self, *a, **kw):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, *a, **kw):
            return Resp()

    class Key:
        key = "k"

    monkeypatch.setattr(auth.httpx, "AsyncClient", Http)
    monkeypatch.setattr(auth._jwks, "get_signing_key_from_jwt", lambda _t: Key())
    monkeypatch.setattr(auth.jwt, "decode", lambda *a, **kw: claims)
    return claims


async def _google_login(c, claims: dict, email: str) -> None:
    state, nonce = secrets.token_urlsafe(16), secrets.token_urlsafe(16)
    claims.clear()
    claims.update(iss="https://accounts.google.com", aud="test-client", sub=f"g-{secrets.token_hex(6)}",
                  email=email, email_verified=True, nonce=nonce, name="Real Owner")
    c.cookies.set("hl_oauth", f"{state}.{nonce}.verifier", path="/api/auth/google")
    r = await c.get("/api/auth/google/callback", params={"code": "abc", "state": state})
    assert r.status_code == 302 and r.headers["location"] == "http://testserver/", r.headers.get("location")


async def test_google_sign_in_evicts_whoever_registered_the_email(fake_google, anon):
    email = f"victim-{secrets.token_hex(4)}@example.com"
    async with make_client() as squatter:
        r = await squatter.post("/api/auth/register", json={"name": "Squatter", "email": email, "password": "attacker-pass-1"})
        assert r.status_code == 201

        await _google_login(anon, fake_google, email)
        me = (await anon.get("/api/auth/me")).json()
        assert me["email"] == email and me["has_password"] is False

        assert (await squatter.get("/api/auth/me")).status_code == 401
        r = await squatter.post("/api/auth/login", json={"email": email, "password": "attacker-pass-1"})
        assert r.status_code == 401


# ---------- Client IP for rate limiting ----------
def _request(xff: str | None, peer: str = "10.0.0.1") -> Request:
    headers = [(b"x-forwarded-for", xff.encode())] if xff is not None else []
    return Request({"type": "http", "headers": headers, "client": (peer, 1234)})


def test_client_ip_ignores_spoofed_forwarded_for(monkeypatch):
    s = get_settings()
    assert client_ip(_request("1.2.3.4")) == "10.0.0.1"  # no trusted proxy configured
    monkeypatch.setattr(s, "trusted_proxy_hops", 1)
    assert client_ip(_request("6.6.6.6, 203.0.113.9")) == "203.0.113.9"
    assert client_ip(_request("203.0.113.9")) == "203.0.113.9"
    assert client_ip(_request(None)) == "10.0.0.1"
    monkeypatch.setattr(s, "trusted_proxy_hops", 2)
    assert client_ip(_request("6.6.6.6, 203.0.113.9, 100.64.0.2")) == "203.0.113.9"


async def test_login_limit_survives_rotating_forwarded_for(monkeypatch, anon):
    monkeypatch.setattr(get_settings(), "trusted_proxy_hops", 1)
    codes = []
    for i in range(21):
        r = await anon.post("/api/auth/login", json={"email": f"u{i}@example.com", "password": "x"},
                            headers={"X-Forwarded-For": f"198.51.100.{i}, 203.0.113.7"})
        codes.append(r.status_code)
    assert codes[:20] == [401] * 20 and codes[20] == 429


# ---------- Razorpay webhook ----------
async def test_webhook_requires_event_id_and_ignores_other_plans_and_stale_events(razorpay, free, anon):  # noqa: F811
    sid = (await free.post("/api/billing/subscribe")).json()["subscription_id"]
    now = int(time.time())
    active = {"id": sid, "status": "active", "plan_id": "plan_test", "current_end": _period_end()}

    r = await _webhook(anon, "subscription.activated", active, event_id="", created_at=now)
    assert r.status_code == 400 and r.json()["detail"] == "missing_event_id"

    other_plan = {**active, "plan_id": "plan_other"}
    assert (await _webhook(anon, "subscription.activated", other_plan, created_at=now)).status_code == 200
    assert (await free.get("/api/billing")).json()["plan"] == "free"

    assert (await _webhook(anon, "subscription.activated", active, created_at=now)).status_code == 200
    assert (await free.get("/api/billing")).json()["plan"] == "pro"
    halted = {**active, "status": "halted"}
    assert (await _webhook(anon, "subscription.halted", halted, created_at=now + 60)).status_code == 200
    # A delayed delivery of an older "active" event must not undo the newer "halted".
    assert (await _webhook(anon, "subscription.charged", active, created_at=now + 30)).status_code == 200
    info = (await free.get("/api/billing")).json()
    assert info["plan"] == "free" and info["subscription"]["status"] == "halted"


# ---------- Export limits ----------
def test_pdf_report_stops_embedding_at_the_size_cap():
    img = png_bytes()
    app = {"application_id": "a1", "company_name": "Acme", "job_role": "SRE", "application_status": "Applied"}
    rnd = {"round_id": "r1", "application_id": "a1", "round_number": 1, "round_name": "Screen"}
    atts = [{"attachment_id": f"x{i}", "round_id": "r1", "file_name": f"shot{i}.png", "file_type": "image/png",
             "size": len(img), "storage_key": f"k{i}"} for i in range(3)]
    pdf = build_pdf({"name": "T"}, [app], [rnd], [], atts, lambda _k: img, single=True, max_embed_bytes=len(img) * 2)
    text = "".join(p.extract_text() for p in PdfReader(io.BytesIO(pdf)).pages)
    assert "shot0.png" in text and "Not included, the report reached its size limit: shot2.png" in text


async def test_one_pdf_export_at_a_time_per_user(client):
    uid = (await client.get("/api/auth/me")).json()["user_id"]
    await make_round(client, (await make_app(client))["application_id"])
    exports_router._pdf_running.add(uid)
    try:
        r = await client.get("/api/export/pdf")
        assert r.status_code == 429 and r.json()["detail"] == "export_in_progress"
    finally:
        exports_router._pdf_running.discard(uid)
    assert (await client.get("/api/export/pdf")).status_code == 200


async def test_signup_helper_still_works():
    async with make_client() as c:
        me = await signup(c, "Plain")
        async with get_sessionmaker()() as db:
            assert (await db.scalar(select(User).where(User.email == me["email"]))).totp_secret is None
