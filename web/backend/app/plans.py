from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Optional

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import get_settings
from .models import Application, Attachment, Subscription, User, utcnow

PlanName = Literal["free", "pro"]
MB = 1024 * 1024


@dataclass(frozen=True)
class Limits:
    max_applications: Optional[int]
    max_file_bytes: int
    storage_bytes: int
    exports: bool
    analytics: bool
    mobile_app: bool


def limits_for(plan: PlanName) -> Limits:
    cap = get_settings().max_upload_bytes
    if plan == "pro":
        return Limits(None, cap, 2048 * MB, True, True, True)
    return Limits(5, min(5 * MB, cap), 50 * MB, False, False, False)


def is_pro(sub: Optional[Subscription], now: datetime) -> bool:
    if sub is None:
        return False
    if sub.comp_reason and (sub.comp_until is None or sub.comp_until > now):
        return True
    # A cancelled subscription keeps Pro until the end of the period it already paid for.
    return sub.paid_until is not None and sub.paid_until > now


async def plan_of(db: AsyncSession, user: User) -> PlanName:
    if user.is_admin:
        return "pro"
    return "pro" if is_pro(await db.get(Subscription, user.user_id), utcnow()) else "free"


async def limits_of(db: AsyncSession, user: User) -> Limits:
    return limits_for(await plan_of(db, user))


def pro_required() -> HTTPException:
    return HTTPException(status_code=402, detail="pro_required")


async def require_feature(db: AsyncSession, user: User, feature: Literal["exports", "analytics", "mobile_app"]) -> None:
    if not getattr(await limits_of(db, user), feature):
        raise pro_required()


async def application_count(db: AsyncSession, user_id: str) -> int:
    return await db.scalar(select(func.count()).select_from(Application).where(Application.user_id == user_id)) or 0


async def storage_used(db: AsyncSession, user_id: str) -> int:
    return await db.scalar(select(func.coalesce(func.sum(Attachment.size), 0)).where(Attachment.user_id == user_id)) or 0
