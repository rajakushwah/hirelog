"""In-app notifications. Call notify_admins / notify_user inside the request's transaction, before its commit,
so a notification exists exactly when the event it describes was saved."""

import asyncio
import logging
from dataclasses import dataclass
from datetime import timedelta
from typing import Callable, Literal, Optional

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import Notification, NotificationPref, User, UserSession, utcnow

log = logging.getLogger("hirelog.notifications")

RETENTION = timedelta(days=90)
MERGE_WINDOW = timedelta(minutes=5)


@dataclass(frozen=True)
class Kind:
    audience: Literal["admins", "user"]
    label: str
    description: str
    locked: bool = False


KINDS: dict[str, Kind] = {
    "signup": Kind("admins", "New sign-ups", "Someone creates an account."),
    "access_request": Kind("admins", "Android app requests", "Someone asks for access to the Android app."),
    "apk_download": Kind("admins", "Android app downloads", "Someone downloads the Android app."),
    "contact": Kind("admins", "Contact messages", "Someone sends a message from the contact form."),
    "payment": Kind("admins", "Subscriptions", "Someone subscribes to Pro, a payment fails, or a subscription is cancelled."),
    "security": Kind("admins", "Security alerts", "Admin access or two-step sign-in changes.", locked=True),
    "access_decision": Kind("user", "Android app access", "Your request for the Android app is approved or declined."),
    "billing": Kind("user", "Your plan", "Changes to your Pro plan and payments."),
}


def kinds_for(user: User) -> list[str]:
    return [k for k, v in KINDS.items() if v.audience == "user" or user.is_admin]


def admin_verified(sess: UserSession) -> bool:
    u = sess.user
    return u.is_admin and u.mfa_enabled and sess.mfa_at is not None


def _check_link(link: str) -> str:
    # In-app paths only, so a notification can never send someone to another site.
    if link and (not link.startswith("/") or link.startswith("//") or link.startswith("/\\")):
        raise ValueError("notification links must be in-app paths")
    return link[:200]


async def _muted(db: AsyncSession, kind: str, user_ids: list[str]) -> set[str]:
    if KINDS[kind].locked or not user_ids:
        return set()
    rows = await db.scalars(select(NotificationPref.user_id).where(
        NotificationPref.kind == kind, NotificationPref.in_app.is_(False), NotificationPref.user_id.in_(user_ids)))
    return set(rows)


async def _add(db: AsyncSession, user_ids: list[str], kind: str, title: str, body: str, link: str,
               merged_title: Optional[Callable[[int], str]]) -> None:
    link = _check_link(link)
    now = utcnow()
    muted = await _muted(db, kind, user_ids)
    for uid in user_ids:
        if uid in muted:
            continue
        if merged_title is not None:
            recent = await db.scalar(
                select(Notification)
                .where(Notification.user_id == uid, Notification.kind == kind, Notification.read_at.is_(None),
                       Notification.created_at > now - MERGE_WINDOW)
                .order_by(Notification.created_at.desc())
                .limit(1)
            )
            if recent is not None:
                recent.count += 1
                recent.title = merged_title(recent.count)[:120]
                recent.body = body[:500]
                recent.link = link
                recent.created_at = now
                continue
        db.add(Notification(user_id=uid, kind=kind, admin_only=KINDS[kind].audience == "admins",
                            title=title[:120], body=body[:500], link=link, created_at=now))


async def notify_admins(db: AsyncSession, kind: str, title: str, body: str = "", link: str = "", *,
                        merged_title: Optional[Callable[[int], str]] = None) -> None:
    if KINDS[kind].audience != "admins":
        raise ValueError(f"{kind} is not an admin notification")
    admins = list(await db.scalars(select(User.user_id).where(User.is_admin.is_(True), User.disabled_at.is_(None))))
    await _add(db, admins, kind, title, body, link, merged_title)


async def notify_user(db: AsyncSession, user_id: str, kind: str, title: str, body: str = "", link: str = "") -> None:
    if KINDS[kind].audience != "user":
        raise ValueError(f"{kind} is not a user notification")
    await _add(db, [user_id], kind, title, body, link, None)


async def drop_admin_notifications(db: AsyncSession, user_id: str) -> None:
    """When someone stops being an admin, the admin notifications they received go too."""
    await db.execute(delete(Notification).where(Notification.user_id == user_id, Notification.admin_only.is_(True)))


async def prune(db: AsyncSession) -> int:
    res = await db.execute(delete(Notification).where(Notification.created_at < utcnow() - RETENTION))
    await db.commit()
    return res.rowcount or 0


async def prune_loop() -> None:
    from .db import get_sessionmaker

    await asyncio.sleep(60)
    while True:
        try:
            async with get_sessionmaker()() as db:
                n = await prune(db)
            if n:
                log.info("notifications.pruned %d", n)
        except Exception:
            log.exception("notification clean-up failed; will retry tomorrow")
        await asyncio.sleep(24 * 3600)
