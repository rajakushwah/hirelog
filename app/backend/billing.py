"""Razorpay Pro subscriptions (INR 99/month) and billing state for the mobile API."""

import asyncio
import hashlib
import hmac
import json
import logging
from datetime import datetime, timezone
from typing import Any, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from notifications import notify_admins, notify_user
from plans import application_count, is_pro, limits_for, plan_of, pro_price_inr, storage_used
from security import aware, env_str, throttle, utcnow

log = logging.getLogger("hirelog.billing")

RAZORPAY_API = "https://api.razorpay.com/v1"
_LIVE = ("authenticated", "active", "pending")
_subscribe_locks: dict[str, asyncio.Lock] = {}


def _razorpay_cfg() -> dict[str, str]:
    return {
        "key_id": env_str("RAZORPAY_KEY_ID"),
        "key_secret": env_str("RAZORPAY_KEY_SECRET"),
        "webhook_secret": env_str("RAZORPAY_WEBHOOK_SECRET"),
        "plan_id": env_str("RAZORPAY_PLAN_ID"),
    }


def billing_enabled() -> bool:
    cfg = _razorpay_cfg()
    return all(cfg.values())


class VerifyIn(BaseModel):
    razorpay_payment_id: str = Field(..., max_length=64)
    razorpay_subscription_id: str = Field(..., max_length=64)
    razorpay_signature: str = Field(..., max_length=128)


async def razorpay(method: str, path: str, payload: Optional[dict] = None) -> dict[str, Any]:
    cfg = _razorpay_cfg()
    async with httpx.AsyncClient(timeout=15, auth=(cfg["key_id"], cfg["key_secret"])) as client:
        r = await client.request(method, f"{RAZORPAY_API}{path}", json=payload)
    if r.status_code >= 400:
        log.warning("razorpay %s %s failed: %s", method, path, r.status_code)
        raise HTTPException(status_code=502, detail="payment_provider_error")
    return r.json()


def _sign(secret: str, message: bytes) -> str:
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def _ts(value: Any) -> Optional[datetime]:
    return datetime.fromtimestamp(int(value), tz=timezone.utc) if value else None


def apply_razorpay_state(sub: dict, entity: dict[str, Any]) -> None:
    status = str(entity.get("status") or sub.get("status") or "none")[:20]
    sub["status"] = status
    end = _ts(entity.get("current_end"))
    if status == "halted":
        cur_paid = aware(sub.get("paid_until"))
        now = utcnow()
        sub["paid_until"] = min(cur_paid or now, now)
    elif end and status in ("active", "pending", "cancelled", "completed"):
        sub["paid_until"] = end
    if status in ("cancelled", "completed", "expired"):
        sub["cancel_at_period_end"] = True
    sub["updated_at"] = utcnow()


def _require_billing() -> None:
    if not billing_enabled():
        raise HTTPException(status_code=503, detail="billing_unavailable")


def _sub_out(sub: Optional[dict]) -> dict:
    if not sub:
        return {
            "status": "none",
            "paid_until": None,
            "cancel_at_period_end": False,
            "comp_reason": "",
            "comp_until": None,
        }
    return {
        "status": sub.get("status") or "none",
        "paid_until": aware(sub.get("paid_until")),
        "cancel_at_period_end": bool(sub.get("cancel_at_period_end", False)),
        "comp_reason": sub.get("comp_reason") or "",
        "comp_until": aware(sub.get("comp_until")),
    }


async def billing_state(db, user: dict) -> dict:
    plan = await plan_of(db, user)
    sub = await db.subscriptions.find_one({"user_id": user["user_id"]}, {"_id": 0})
    return {
        "plan": plan,
        "price_inr": pro_price_inr(),
        "billing_enabled": billing_enabled(),
        "limits": limits_for(plan).__dict__,
        "free_limits": limits_for("free").__dict__,
        "pro_limits": limits_for("pro").__dict__,
        "usage": {
            "applications": await application_count(db, user["user_id"]),
            "storage_bytes": await storage_used(db, user["user_id"]),
        },
        "subscription": _sub_out(sub),
    }


async def cancel_before_delete(db, user_id: str) -> None:
    sub = await db.subscriptions.find_one({"user_id": user_id}, {"_id": 0})
    if not sub or not sub.get("razorpay_subscription_id") or sub.get("status") not in (*_LIVE, "created"):
        return
    if not billing_enabled():
        log.error("billing.cancel_before_delete user=%s: Razorpay keys missing, cancel %s by hand",
                  user_id, sub["razorpay_subscription_id"])
        return
    await razorpay("POST", f"/subscriptions/{sub['razorpay_subscription_id']}/cancel", {"cancel_at_cycle_end": 0})
    log.info("billing.cancelled_for_deletion user=%s", user_id)


_BILLING_NOTICES = {
    "subscription.activated": ("New Pro subscriber", "Pro is active",
                               "Thanks for subscribing. Every Pro feature is now unlocked."),
    "subscription.pending": ("Pro payment failed", "Your Pro payment failed",
                             "We couldn't charge your payment method. Razorpay will try again; update it to keep Pro."),
    "subscription.halted": ("Pro subscription halted", "Pro is paused",
                            "Payments failed several times, so Pro is paused. Subscribe again to get it back."),
    "subscription.cancelled": ("Pro subscription cancelled", "Pro subscription cancelled",
                               "You keep Pro until the end of the period you've already paid for."),
}


async def _notify_billing(db, event: str, user_id: str) -> None:
    notice = _BILLING_NOTICES.get(event)
    if not notice:
        return
    user = await db.users.find_one({"user_id": user_id}, {"_id": 0})
    if not user:
        return
    admin_title, user_title, user_body = notice
    await notify_admins(db, "payment", admin_title, f"{user['name']} ({user['email']})", f"/admin/users/{user_id}")
    await notify_user(db, user_id, "billing", user_title, user_body, "/pro")


def build_billing_router(db, get_current_user) -> APIRouter:
    router = APIRouter(prefix="/billing", tags=["billing"])

    @router.get("")
    async def get_billing(user: dict = Depends(get_current_user)):
        return await billing_state(db, user)

    @router.post("/subscribe")
    async def subscribe(user: dict = Depends(get_current_user)):
        _require_billing()
        throttle(f"subscribe:{user['user_id']}", 10, 3600)
        async with _subscribe_locks.setdefault(user["user_id"], asyncio.Lock()):
            cfg = _razorpay_cfg()
            sub = await db.subscriptions.find_one({"user_id": user["user_id"]}, {"_id": 0})
            now = utcnow()
            if user.get("is_admin") or (sub and sub.get("comp_reason") and sub.get("comp_until") is None):
                raise HTTPException(status_code=409, detail="already_pro")
            if sub and sub.get("status") in _LIVE and is_pro(sub, now) and not sub.get("cancel_at_period_end"):
                raise HTTPException(status_code=409, detail="already_subscribed")
            if sub and sub.get("razorpay_subscription_id") and sub.get("status") == "created":
                return {"key_id": cfg["key_id"], "subscription_id": sub["razorpay_subscription_id"]}

            entity = await razorpay("POST", "/subscriptions", {
                "plan_id": cfg["plan_id"],
                "total_count": 120,
                "customer_notify": 1,
                "notes": {"user_id": user["user_id"]},
            })
            doc = {
                "user_id": user["user_id"],
                "razorpay_subscription_id": entity["id"],
                "status": str(entity.get("status") or "created")[:20],
                "paid_until": sub.get("paid_until") if sub else None,
                "cancel_at_period_end": False,
                "comp_reason": sub.get("comp_reason", "") if sub else "",
                "comp_until": sub.get("comp_until") if sub else None,
                "last_event_at": sub.get("last_event_at") if sub else None,
                "created_at": sub.get("created_at", now) if sub else now,
                "updated_at": now,
            }
            await db.subscriptions.update_one({"user_id": user["user_id"]}, {"$set": doc}, upsert=True)
            return {"key_id": cfg["key_id"], "subscription_id": entity["id"]}

    @router.post("/verify")
    async def verify(payload: VerifyIn, user: dict = Depends(get_current_user)):
        _require_billing()
        cfg = _razorpay_cfg()
        sub = await db.subscriptions.find_one({"user_id": user["user_id"]}, {"_id": 0})
        if not sub or sub.get("razorpay_subscription_id") != payload.razorpay_subscription_id:
            raise HTTPException(status_code=404, detail="not_found")
        expected = _sign(cfg["key_secret"], f"{payload.razorpay_payment_id}|{payload.razorpay_subscription_id}".encode())
        if not hmac.compare_digest(expected, payload.razorpay_signature):
            raise HTTPException(status_code=400, detail="invalid_signature")
        entity = await razorpay("GET", f"/subscriptions/{sub['razorpay_subscription_id']}")
        apply_razorpay_state(sub, entity)
        await db.subscriptions.update_one({"user_id": user["user_id"]}, {"$set": sub})
        log.info("billing.verified user=%s status=%s", user["user_id"], sub.get("status"))
        return await billing_state(db, user)

    @router.post("/cancel")
    async def cancel(user: dict = Depends(get_current_user)):
        _require_billing()
        sub = await db.subscriptions.find_one({"user_id": user["user_id"]}, {"_id": 0})
        if not sub or not sub.get("razorpay_subscription_id") or sub.get("status") not in _LIVE:
            raise HTTPException(status_code=404, detail="no_active_subscription")
        entity = await razorpay("POST", f"/subscriptions/{sub['razorpay_subscription_id']}/cancel", {"cancel_at_cycle_end": 1})
        apply_razorpay_state(sub, entity)
        sub["cancel_at_period_end"] = True
        await db.subscriptions.update_one({"user_id": user["user_id"]}, {"$set": sub})
        return await billing_state(db, user)

    @router.post("/webhook", include_in_schema=False)
    async def webhook(request: Request):
        if not billing_enabled():
            raise HTTPException(status_code=404, detail="not_found")
        cfg = _razorpay_cfg()
        body = await request.body()
        signature = request.headers.get("x-razorpay-signature", "")
        if not signature or not hmac.compare_digest(_sign(cfg["webhook_secret"], body), signature):
            log.warning("billing.webhook rejected: bad signature")
            raise HTTPException(status_code=400, detail="invalid_signature")
        try:
            event = json.loads(body)
        except ValueError:
            raise HTTPException(status_code=400, detail="invalid_payload")
        name = str(event.get("event", ""))[:60]
        event_id = request.headers.get("x-razorpay-event-id", "")[:64]
        if not event_id:
            raise HTTPException(status_code=400, detail="missing_event_id")
        existing_evt = await db.billing_events.find_one({"event_id": event_id}, {"_id": 0, "event_id": 1})
        if existing_evt:
            return {"status": "duplicate"}
        try:
            await db.billing_events.insert_one({"event_id": event_id, "event": name, "received_at": utcnow()})
        except Exception:
            return {"status": "duplicate"}

        payload = event.get("payload") or {}
        entity = (payload.get("subscription") or {}).get("entity") or {}
        sub = None
        if entity.get("id"):
            sub = await db.subscriptions.find_one({"razorpay_subscription_id": entity["id"]}, {"_id": 0})
        if sub is not None and entity.get("plan_id") and entity["plan_id"] != cfg["plan_id"]:
            log.warning("billing.webhook %s for unexpected plan on user=%s, ignored", name, sub["user_id"])
            sub = None
        if sub is not None and name.startswith("subscription."):
            created = _ts(event.get("created_at"))
            last_evt = aware(sub.get("last_event_at"))
            if created is None or last_evt is None or created >= last_evt:
                apply_razorpay_state(sub, entity)
                if created is not None:
                    sub["last_event_at"] = created
                await db.subscriptions.update_one({"user_id": sub["user_id"]}, {"$set": sub})
                await _notify_billing(db, name, sub["user_id"])
            payment = (payload.get("payment") or {}).get("entity") or {}
            if name == "subscription.charged" and payment.get("id") and payment.get("status") == "captured":
                pid = str(payment["id"])[:64]
                if not await db.payments.find_one({"payment_id": pid}, {"_id": 0, "payment_id": 1}):
                    await db.payments.insert_one({
                        "payment_id": pid,
                        "user_id": sub["user_id"],
                        "razorpay_subscription_id": sub.get("razorpay_subscription_id") or "",
                        "amount": int(payment.get("amount") or 0),
                        "currency": str(payment.get("currency") or "INR")[:3],
                        "created_at": utcnow(),
                    })
            log.info("billing.webhook %s user=%s status=%s", name, sub["user_id"], sub.get("status"))
        return {"status": "ok"}

    return router
