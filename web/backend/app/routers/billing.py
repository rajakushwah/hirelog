import asyncio
import hashlib
import hmac
import json
import logging
from datetime import datetime, timezone
from typing import Any, Optional

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from ..config import get_settings
from ..deps import DB, CurrentUser
from ..models import BillingEvent, Payment, Subscription, User, utcnow
from ..notifications import notify_admins, notify_user
from ..plans import application_count, is_pro, limits_for, plan_of, storage_used
from ..schemas import In
from ..security import limiter

log = logging.getLogger("hirelog.billing")
router = APIRouter(prefix="/billing", tags=["billing"])

RAZORPAY_API = "https://api.razorpay.com/v1"
# Statuses where Razorpay may still charge the customer, so a second subscription must not be created.
_LIVE = ("authenticated", "active", "pending")
# One /subscribe at a time per user, so a double click can't open two Razorpay subscriptions.
_subscribe_locks: dict[str, asyncio.Lock] = {}


class LimitsOut(BaseModel):
    max_applications: Optional[int]
    max_file_bytes: int
    storage_bytes: int
    exports: bool
    analytics: bool
    mobile_app: bool


class UsageOut(BaseModel):
    applications: int
    storage_bytes: int


class SubscriptionOut(BaseModel):
    status: str = "none"
    paid_until: Optional[datetime] = None
    cancel_at_period_end: bool = False
    comp_reason: str = ""
    comp_until: Optional[datetime] = None


class BillingOut(BaseModel):
    plan: str
    price_inr: int
    billing_enabled: bool
    limits: LimitsOut
    free_limits: LimitsOut
    pro_limits: LimitsOut
    usage: UsageOut
    subscription: SubscriptionOut


class CheckoutOut(BaseModel):
    key_id: str
    subscription_id: str


class VerifyIn(In):
    razorpay_payment_id: str = Field(..., max_length=64)
    razorpay_subscription_id: str = Field(..., max_length=64)
    razorpay_signature: str = Field(..., max_length=128)


async def razorpay(method: str, path: str, payload: Optional[dict] = None) -> dict[str, Any]:
    s = get_settings()
    async with httpx.AsyncClient(timeout=15, auth=(s.razorpay_key_id, s.razorpay_key_secret)) as client:
        r = await client.request(method, f"{RAZORPAY_API}{path}", json=payload)
    if r.status_code >= 400:
        log.warning("razorpay %s %s failed: %s", method, path, r.status_code)
        raise HTTPException(status_code=502, detail="payment_provider_error")
    return r.json()


def _sign(secret: str, message: bytes) -> str:
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def _ts(value: Any) -> Optional[datetime]:
    return datetime.fromtimestamp(int(value), tz=timezone.utc) if value else None


def apply_razorpay_state(sub: Subscription, entity: dict[str, Any]) -> None:
    """Copy a Razorpay subscription entity onto our row. Only ever called with data from Razorpay itself."""
    status = str(entity.get("status") or sub.status)[:20]
    sub.status = status
    end = _ts(entity.get("current_end"))
    if status == "halted":
        sub.paid_until = min(sub.paid_until or utcnow(), utcnow())
    elif end and status in ("active", "pending", "cancelled", "completed"):
        sub.paid_until = end
    if status in ("cancelled", "completed", "expired"):
        sub.cancel_at_period_end = True
    sub.updated_at = utcnow()


def _require_billing() -> None:
    if not get_settings().billing_enabled:
        raise HTTPException(status_code=503, detail="billing_unavailable")


async def billing_state(db, user) -> BillingOut:
    s = get_settings()
    plan = await plan_of(db, user)
    sub = await db.get(Subscription, user.user_id)
    return BillingOut(
        plan=plan,
        price_inr=s.pro_price_inr,
        billing_enabled=s.billing_enabled,
        limits=LimitsOut(**limits_for(plan).__dict__),
        free_limits=LimitsOut(**limits_for("free").__dict__),
        pro_limits=LimitsOut(**limits_for("pro").__dict__),
        usage=UsageOut(applications=await application_count(db, user.user_id), storage_bytes=await storage_used(db, user.user_id)),
        subscription=SubscriptionOut.model_validate(sub, from_attributes=True) if sub else SubscriptionOut(),
    )


async def cancel_before_delete(db, user_id: str) -> None:
    """Stop future charges before an account is deleted. Raises (and so blocks the deletion) if Razorpay can't be reached."""
    sub = await db.get(Subscription, user_id)
    if sub is None or not sub.razorpay_subscription_id or sub.status not in (*_LIVE, "created"):
        return
    if not get_settings().billing_enabled:
        log.error("billing.cancel_before_delete user=%s: Razorpay keys missing, cancel %s by hand",
                  user_id, sub.razorpay_subscription_id)
        return
    await razorpay("POST", f"/subscriptions/{sub.razorpay_subscription_id}/cancel", {"cancel_at_cycle_end": 0})
    log.info("billing.cancelled_for_deletion user=%s", user_id)


@router.get("", response_model=BillingOut)
async def get_billing(user: CurrentUser, db: DB) -> BillingOut:
    return await billing_state(db, user)


@router.post("/subscribe", response_model=CheckoutOut)
async def subscribe(user: CurrentUser, db: DB) -> CheckoutOut:
    _require_billing()
    if not limiter.allow(f"subscribe:{user.user_id}", 10, 3600):
        raise HTTPException(status_code=429, detail="too_many_requests")
    async with _subscribe_locks.setdefault(user.user_id, asyncio.Lock()):
        return await _subscribe(user, db)


async def _subscribe(user, db) -> CheckoutOut:
    s = get_settings()
    sub = await db.get(Subscription, user.user_id)
    now = utcnow()
    if user.is_admin or (sub and sub.comp_reason and sub.comp_until is None):
        raise HTTPException(status_code=409, detail="already_pro")
    if sub and sub.status in _LIVE and is_pro(sub, now) and not sub.cancel_at_period_end:
        raise HTTPException(status_code=409, detail="already_subscribed")
    if sub and sub.razorpay_subscription_id and sub.status == "created":
        # Re-open the checkout the user abandoned instead of piling up unpaid subscriptions.
        return CheckoutOut(key_id=s.razorpay_key_id, subscription_id=sub.razorpay_subscription_id)

    entity = await razorpay("POST", "/subscriptions", {
        "plan_id": s.razorpay_plan_id,
        "total_count": 120,
        "customer_notify": 1,
        "notes": {"user_id": user.user_id},
    })
    if sub is None:
        sub = Subscription(user_id=user.user_id)
        db.add(sub)
    sub.razorpay_subscription_id = entity["id"]
    sub.status = str(entity.get("status") or "created")[:20]
    sub.cancel_at_period_end = False
    await db.commit()
    return CheckoutOut(key_id=s.razorpay_key_id, subscription_id=entity["id"])


@router.post("/verify", response_model=BillingOut)
async def verify(payload: VerifyIn, user: CurrentUser, db: DB) -> BillingOut:
    """Checkout success callback. The signature proves Razorpay issued it; the state is then fetched from Razorpay."""
    _require_billing()
    sub = await db.get(Subscription, user.user_id)
    if sub is None or sub.razorpay_subscription_id != payload.razorpay_subscription_id:
        raise HTTPException(status_code=404, detail="not_found")
    expected = _sign(get_settings().razorpay_key_secret,
                     f"{payload.razorpay_payment_id}|{payload.razorpay_subscription_id}".encode())
    if not hmac.compare_digest(expected, payload.razorpay_signature):
        raise HTTPException(status_code=400, detail="invalid_signature")
    apply_razorpay_state(sub, await razorpay("GET", f"/subscriptions/{sub.razorpay_subscription_id}"))
    await db.commit()
    log.info("billing.verified user=%s status=%s", user.user_id, sub.status)
    return await billing_state(db, user)


@router.post("/cancel", response_model=BillingOut)
async def cancel(user: CurrentUser, db: DB) -> BillingOut:
    _require_billing()
    sub = await db.get(Subscription, user.user_id)
    if sub is None or not sub.razorpay_subscription_id or sub.status not in _LIVE:
        raise HTTPException(status_code=404, detail="no_active_subscription")
    entity = await razorpay("POST", f"/subscriptions/{sub.razorpay_subscription_id}/cancel", {"cancel_at_cycle_end": 1})
    apply_razorpay_state(sub, entity)
    sub.cancel_at_period_end = True
    await db.commit()
    return await billing_state(db, user)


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


async def _notify_billing(db, event: str, sub: Subscription) -> None:
    notice = _BILLING_NOTICES.get(event)
    user = await db.get(User, sub.user_id) if notice else None
    if notice is None or user is None:
        return
    admin_title, user_title, user_body = notice
    await notify_admins(db, "payment", admin_title, f"{user.name} ({user.email})", f"/admin/users/{user.user_id}")
    await notify_user(db, user.user_id, "billing", user_title, user_body, "/pro")


@router.post("/webhook", include_in_schema=False)
async def webhook(request: Request, db: DB) -> dict:
    s = get_settings()
    if not s.billing_enabled:
        raise HTTPException(status_code=404, detail="not_found")
    body = await request.body()
    signature = request.headers.get("x-razorpay-signature", "")
    if not signature or not hmac.compare_digest(_sign(s.razorpay_webhook_secret, body), signature):
        log.warning("billing.webhook rejected: bad signature")
        raise HTTPException(status_code=400, detail="invalid_signature")
    try:
        event = json.loads(body)
    except ValueError:
        raise HTTPException(status_code=400, detail="invalid_payload")
    name = str(event.get("event", ""))[:60]
    # Razorpay sends an id with every delivery; without one a captured request could be replayed.
    event_id = request.headers.get("x-razorpay-event-id", "")[:64]
    if not event_id:
        raise HTTPException(status_code=400, detail="missing_event_id")
    db.add(BillingEvent(event_id=event_id, event=name))
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        return {"status": "duplicate"}

    payload = event.get("payload") or {}
    entity = (payload.get("subscription") or {}).get("entity") or {}
    sub = None
    if entity.get("id"):
        sub = await db.scalar(select(Subscription).where(Subscription.razorpay_subscription_id == entity["id"]))
    if sub is not None and entity.get("plan_id") and entity["plan_id"] != s.razorpay_plan_id:
        log.warning("billing.webhook %s for unexpected plan on user=%s, ignored", name, sub.user_id)
        sub = None
    if sub is not None and name.startswith("subscription."):
        created = _ts(event.get("created_at"))
        # Deliveries can arrive out of order; never let an older event overwrite a newer state.
        if created is None or sub.last_event_at is None or created >= sub.last_event_at:
            apply_razorpay_state(sub, entity)
            if created is not None:
                sub.last_event_at = created
            await _notify_billing(db, name, sub)
        payment = (payload.get("payment") or {}).get("entity") or {}
        if name == "subscription.charged" and payment.get("id") and payment.get("status") == "captured":
            if await db.get(Payment, payment["id"]) is None:
                db.add(Payment(
                    payment_id=str(payment["id"])[:64],
                    user_id=sub.user_id,
                    razorpay_subscription_id=sub.razorpay_subscription_id or "",
                    amount=int(payment.get("amount") or 0),
                    currency=str(payment.get("currency") or "INR")[:3],
                ))
        log.info("billing.webhook %s user=%s status=%s", name, sub.user_id, sub.status)
    await db.commit()
    return {"status": "ok"}
