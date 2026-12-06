import hashlib
import hmac
import json
import secrets
import time

import pytest
from sqlalchemy import select

from app import plans
from app.config import get_settings
from app.db import get_sessionmaker
from app.models import Payment, Subscription, User
from app.routers import billing

from .conftest import make_admin, make_client, signup
from .test_data import make_app, make_round, png_bytes

# Generated per run: these only sign fake Razorpay messages inside the tests.
KEY_SECRET = secrets.token_hex(16)
WEBHOOK_SECRET = secrets.token_hex(16)


@pytest.fixture
def razorpay(monkeypatch):
    """Billing switched on, with Razorpay's API replaced by an in-memory fake."""
    s = get_settings()
    for name, value in (("razorpay_key_id", "rzp_test_key"), ("razorpay_key_secret", KEY_SECRET),
                        ("razorpay_webhook_secret", WEBHOOK_SECRET), ("razorpay_plan_id", "plan_test")):
        monkeypatch.setattr(s, name, value)
    fake = {"calls": [], "subs": {}}

    async def call(method, path, payload=None):
        fake["calls"].append((method, path, payload))
        if method == "POST" and path == "/subscriptions":
            sid = f"sub_{secrets.token_hex(6)}"
            fake["subs"][sid] = {"id": sid, "status": "created", "notes": payload["notes"]}
            return fake["subs"][sid]
        sid = path.split("/")[2]
        if path.endswith("/cancel"):
            fake["subs"][sid]["status"] = "cancelled" if not payload["cancel_at_cycle_end"] else "active"
        return fake["subs"][sid]

    monkeypatch.setattr(billing, "razorpay", call)
    return fake


def _period_end(days: int = 30) -> int:
    return int(time.time()) + days * 86400


async def _webhook(c, event: str, sub: dict, payment: dict | None = None, event_id: str | None = None,
                   secret: str = WEBHOOK_SECRET, created_at: int | None = None):
    payload = {"subscription": {"entity": sub}}
    if payment:
        payload["payment"] = {"entity": payment}
    body = json.dumps({"entity": "event", "event": event, "payload": payload, "created_at": created_at or int(time.time())}).encode()
    sig = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    headers = {"Content-Type": "application/json", "X-Razorpay-Signature": sig}
    if event_id != "":
        headers["X-Razorpay-Event-Id"] = event_id or f"evt_{secrets.token_hex(6)}"
    return await c.post("/api/billing/webhook", content=body, headers=headers)


async def test_free_plan_limits(free):
    info = (await free.get("/api/billing")).json()
    assert info["plan"] == "free" and info["price_inr"] == 99 and info["billing_enabled"] is False
    assert info["limits"]["max_applications"] == 5 and info["limits"]["exports"] is False

    for i in range(5):
        await make_app(free, company_name=f"Company {i}")
    r = await free.post("/api/applications", json={"company_name": "One more", "job_role": "SWE"})
    assert r.status_code == 402 and r.json()["detail"] == "application_limit"
    assert (await free.get("/api/billing")).json()["usage"]["applications"] == 5

    assert (await free.get("/api/export/pdf")).status_code == 402
    assert (await free.get("/api/export/sheet")).json()["detail"] == "pro_required"
    stats = (await free.get("/api/dashboard/stats")).json()
    assert stats["analytics_locked"] is True and stats["status_distribution"] == []
    assert stats["total_applications"] == 5
    assert (await free.get("/api/downloads/android")).json()["detail"] == "app_access_required"


async def test_pro_plan_has_everything(client):
    info = (await client.get("/api/billing")).json()
    assert info["plan"] == "pro" and info["limits"]["max_applications"] is None
    stats = (await client.get("/api/dashboard/stats")).json()
    assert stats["analytics_locked"] is False
    assert (await client.get("/api/downloads/access")).json()["status"] == "approved"


async def test_upload_size_and_storage_limits(free, client, monkeypatch):
    image = png_bytes()
    monkeypatch.setattr(plans, "MB", len(image) // 6)  # Free: per-file cap below one image.
    rnd = await make_round(free, (await make_app(free))["application_id"])
    r = await free.post("/api/attachments", data={"round_id": rnd["round_id"]}, files={"file": ("a.png", image, "image/png")})
    assert r.status_code == 413 and r.json()["detail"] == "plan_file_limit"

    monkeypatch.setattr(plans, "MB", 1)  # Pro: 2048-byte storage quota.
    rnd = await make_round(client, (await make_app(client))["application_id"])
    sizes = 0
    while True:
        r = await client.post("/api/attachments", data={"round_id": rnd["round_id"]}, files={"file": ("a.png", image, "image/png")})
        if r.status_code != 201:
            break
        sizes += r.json()["size"]
    assert r.status_code == 402 and r.json()["detail"] == "storage_limit" and sizes <= 2048


async def test_billing_unavailable_without_keys(free):
    assert (await free.post("/api/billing/subscribe")).json()["detail"] == "billing_unavailable"
    assert (await free.post("/api/billing/webhook", content=b"{}")).status_code == 404


async def test_subscribe_verify_and_cancel(free, razorpay):
    r = await free.post("/api/billing/subscribe")
    assert r.status_code == 200
    checkout = r.json()
    sid = checkout["subscription_id"]
    assert checkout["key_id"] == "rzp_test_key"
    assert razorpay["subs"][sid]["notes"]["user_id"] == (await free.get("/api/auth/me")).json()["user_id"]
    # Abandoned checkouts are re-used, not duplicated.
    assert (await free.post("/api/billing/subscribe")).json()["subscription_id"] == sid

    forged = {"razorpay_payment_id": "pay_1", "razorpay_subscription_id": sid, "razorpay_signature": "0" * 64}
    assert (await free.post("/api/billing/verify", json=forged)).json()["detail"] == "invalid_signature"
    assert (await free.get("/api/billing")).json()["plan"] == "free"

    razorpay["subs"][sid].update(status="active", current_end=_period_end())
    sig = hmac.new(KEY_SECRET.encode(), f"pay_1|{sid}".encode(), hashlib.sha256).hexdigest()
    r = await free.post("/api/billing/verify", json={**forged, "razorpay_signature": sig})
    assert r.status_code == 200 and r.json()["plan"] == "pro" and r.json()["subscription"]["status"] == "active"
    assert (await free.post("/api/billing/subscribe")).json()["detail"] == "already_subscribed"

    r = await free.post("/api/billing/cancel")
    assert r.status_code == 200
    assert r.json()["subscription"]["cancel_at_period_end"] is True and r.json()["plan"] == "pro"
    assert ("POST", f"/subscriptions/{sid}/cancel", {"cancel_at_cycle_end": 1}) in razorpay["calls"]


async def test_verify_rejects_someone_elses_subscription(free, other, razorpay):
    sid = (await free.post("/api/billing/subscribe")).json()["subscription_id"]
    sig = hmac.new(KEY_SECRET.encode(), f"pay_1|{sid}".encode(), hashlib.sha256).hexdigest()
    body = {"razorpay_payment_id": "pay_1", "razorpay_subscription_id": sid, "razorpay_signature": sig}
    assert (await other.post("/api/billing/verify", json=body)).status_code == 404


async def test_webhook_charges_and_halts(free, anon, razorpay):
    sid = (await free.post("/api/billing/subscribe")).json()["subscription_id"]
    sub = {"id": sid, "status": "active", "current_end": _period_end()}
    payment = {"id": "pay_abc", "amount": 9900, "currency": "INR", "status": "captured"}

    assert (await _webhook(anon, "subscription.charged", sub, payment, secret="wrong")).status_code == 400
    assert (await free.get("/api/billing")).json()["plan"] == "free"

    assert (await _webhook(anon, "subscription.charged", sub, payment, event_id="evt_1")).json()["status"] == "ok"
    assert (await _webhook(anon, "subscription.charged", sub, payment, event_id="evt_1")).json()["status"] == "duplicate"
    assert (await free.get("/api/billing")).json()["plan"] == "pro"
    async with get_sessionmaker()() as db:
        assert [p.amount for p in (await db.scalars(select(Payment).where(Payment.razorpay_subscription_id == sid))).all()] == [9900]

    await _webhook(anon, "subscription.halted", {**sub, "status": "halted"})
    info = (await free.get("/api/billing")).json()
    assert info["plan"] == "free" and info["subscription"]["status"] == "halted"


async def test_deleting_account_cancels_subscription(free, razorpay):
    sid = (await free.post("/api/billing/subscribe")).json()["subscription_id"]
    razorpay["subs"][sid]["status"] = "active"
    async with get_sessionmaker()() as db:
        uid = (await free.get("/api/auth/me")).json()["user_id"]
        (await db.get(Subscription, uid)).status = "active"
        await db.commit()
    r = await free.request("DELETE", "/api/auth/me", json={"confirm": "DELETE"})
    assert r.status_code == 204
    assert ("POST", f"/subscriptions/{sid}/cancel", {"cancel_at_cycle_end": 0}) in razorpay["calls"]


async def test_admin_grants_and_revokes_pro(free):
    async with make_client() as admin:
        me = await signup(admin, "Admin")
        await make_admin(admin, me["email"])
        me = (await free.get("/api/auth/me")).json()
        uid = me["user_id"]

        assert (await admin.post(f"/api/admin/users/{uid}/pro", json={"days": 0})).status_code == 422
        assert (await admin.post(f"/api/admin/users/{uid}/pro", json={"days": 30})).status_code == 204
        assert (await free.get("/api/billing")).json()["plan"] == "pro"
        detail = (await admin.get(f"/api/admin/users/{uid}")).json()
        assert detail["plan"] == "pro" and detail["plan_source"] == "admin" and detail["comp_until"]
        pro_ids = [u["user_id"] for u in (await admin.get("/api/admin/users", params={"filter": "pro", "q": me["email"]})).json()["items"]]
        assert uid in pro_ids

        assert (await admin.delete(f"/api/admin/users/{uid}/pro")).status_code == 204
        assert (await free.get("/api/billing")).json()["plan"] == "free"
        free_ids = [u["user_id"] for u in (await admin.get("/api/admin/users", params={"filter": "free", "q": me["email"]})).json()["items"]]
        assert uid in free_ids
        overview = (await admin.get("/api/admin/overview")).json()
        assert overview["pro_users"] >= 1 and "mrr_inr" in overview


async def test_early_supporters_keep_pro():
    async with make_client() as c:
        await signup(c)
        uid = (await c.get("/api/auth/me")).json()["user_id"]
        async with get_sessionmaker()() as db:
            assert await db.get(User, uid) is not None
            db.add(Subscription(user_id=uid, comp_reason="early_supporter"))
            await db.commit()
        info = (await c.get("/api/billing")).json()
        assert info["plan"] == "pro" and info["subscription"]["comp_reason"] == "early_supporter"
        assert (await c.post("/api/billing/subscribe")).status_code in (409, 503)


async def test_webhook_sends_billing_notifications(free, anon, razorpay):
    sid = (await free.post("/api/billing/subscribe")).json()["subscription_id"]
    sub = {"id": sid, "status": "active", "current_end": _period_end(), "plan_id": "plan_test"}
    await _webhook(anon, "subscription.activated", sub)
    await _webhook(anon, "subscription.charged", sub)
    titles = [n["title"] for n in (await free.get("/api/notifications")).json()["items"]]
    assert titles == ["Pro is active"]

    await _webhook(anon, "subscription.pending", {**sub, "status": "pending"})
    items = (await free.get("/api/notifications")).json()["items"]
    assert items[0]["title"] == "Your Pro payment failed" and items[0]["link"] == "/pro"
