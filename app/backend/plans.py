"""Free and Pro plan limits, identical to the web app."""

from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Optional

from fastapi import HTTPException

from security import aware, env_int, utcnow

PlanName = Literal["free", "pro"]
MB = 1024 * 1024


def pro_price_inr() -> int:
    return env_int("PRO_PRICE_INR", 99)


def max_upload_bytes() -> int:
    return env_int("MAX_UPLOAD_MB", 25) * MB


@dataclass(frozen=True)
class Limits:
    max_applications: Optional[int]
    max_file_bytes: int
    storage_bytes: int
    exports: bool
    analytics: bool
    mobile_app: bool


def limits_for(plan: PlanName) -> Limits:
    cap = max_upload_bytes()
    if plan == "pro":
        return Limits(None, cap, 2048 * MB, True, True, True)
    return Limits(5, min(5 * MB, cap), 50 * MB, False, False, False)


def is_pro(sub: Optional[dict], now: Optional[datetime] = None) -> bool:
    if not sub:
        return False
    now = now or utcnow()
    comp_reason = sub.get("comp_reason") or ""
    comp_until = aware(sub.get("comp_until"))
    if comp_reason and (comp_until is None or comp_until > now):
        return True
    paid_until = aware(sub.get("paid_until"))
    return paid_until is not None and paid_until > now


async def plan_of(db, user: dict) -> PlanName:
    if user.get("is_admin"):
        return "pro"
    sub = await db.subscriptions.find_one({"user_id": user["user_id"]}, {"_id": 0})
    return "pro" if is_pro(sub, utcnow()) else "free"


async def limits_of(db, user: dict) -> Limits:
    return limits_for(await plan_of(db, user))


def pro_required() -> HTTPException:
    return HTTPException(status_code=402, detail="pro_required")


async def require_feature(db, user: dict, feature: Literal["exports", "analytics", "mobile_app"]) -> None:
    if not getattr(await limits_of(db, user), feature):
        raise pro_required()


async def application_count(db, user_id: str) -> int:
    return int(await db.applications.count_documents({"user_id": user_id}))


async def storage_used(db, user_id: str) -> int:
    cursor = db.attachments.find({"user_id": user_id}, {"_id": 0, "size": 1})
    docs = await cursor.to_list(length=20000)
    return sum(int(d.get("size") or 0) for d in docs)
