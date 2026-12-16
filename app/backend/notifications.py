"""In-app notifications, interview reminders, feature announcements, and preferences."""

import re
from dataclasses import dataclass
from datetime import date, datetime, time as dt_time, timedelta, timezone
from typing import Callable, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from pymongo import DESCENDING

try:
    from pymongo.errors import DuplicateKeyError
except ImportError:  # pragma: no cover - unit tests without pymongo
    class DuplicateKeyError(Exception):
        pass

from security import aware, new_id, utcnow

RETENTION = timedelta(days=90)
MERGE_WINDOW = timedelta(minutes=5)
PAGE = 30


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
    "reminder": Kind("user", "Interview reminders", "Reminders 24 hours and 1 hour before scheduled interviews."),
    "feature": Kind("user", "New features & updates", "Updates when new HireLog features launch."),
    "access_decision": Kind("user", "Android app access", "Your request for the Android app is approved or declined."),
    "billing": Kind("user", "Your plan", "Changes to your Pro plan and payments."),
}

BUILTIN_FEATURES = [
    {
        "key": "feature:v2_search_calendar",
        "title": "New: Global Search & Interview Calendar",
        "body": "Search across applications, rounds, and questions from Dashboard, or switch Interviews to Month/Week Calendar view.",
        "link": "/search",
    },
    {
        "key": "feature:v2_reminders_pro",
        "title": "New: Interview Reminders & HireLog Pro",
        "body": "Turn on 24h and 1h interview reminders in Profile, export rounds to your calendar, or explore HireLog Pro.",
        "link": "/pro",
    },
]


def kinds_for(user: dict) -> list[str]:
    is_admin = bool(user.get("is_admin"))
    return [k for k, v in KINDS.items() if v.audience == "user" or is_admin]


def admin_verified(user: dict, session: dict) -> bool:
    return bool(user.get("is_admin") and user.get("totp_secret") and session.get("mfa_at"))


def _check_link(link: str) -> str:
    if link and (not link.startswith("/") or link.startswith("//") or link.startswith("/\\")):
        raise ValueError("notification links must be in-app paths")
    return link[:200]


async def _muted(db, kind: str, user_ids: list[str]) -> set[str]:
    if KINDS[kind].locked or not user_ids:
        return set()
    rows = await db.notification_prefs.find(
        {"kind": kind, "in_app": False, "user_id": {"$in": user_ids}},
        {"_id": 0, "user_id": 1},
    ).to_list(length=len(user_ids) + 10)
    return {r["user_id"] for r in rows}


async def _add(
    db,
    user_ids: list[str],
    kind: str,
    title: str,
    body: str,
    link: str,
    *,
    merged_title: Optional[Callable[[int], str]] = None,
    dedupe_key: Optional[str] = None,
) -> None:
    if not user_ids:
        return
    link = _check_link(link)
    now = utcnow()
    muted = await _muted(db, kind, user_ids)
    for uid in user_ids:
        if uid in muted:
            continue
        if merged_title is not None and not dedupe_key:
            recent = await db.notifications.find_one(
                {
                    "user_id": uid,
                    "kind": kind,
                    "read_at": None,
                    "deleted_at": None,
                    "created_at": {"$gt": now - MERGE_WINDOW},
                },
                {"_id": 0},
                sort=[("created_at", DESCENDING)],
            )
            if recent is not None:
                count = int(recent.get("count") or 1) + 1
                await db.notifications.update_one(
                    {"notification_id": recent["notification_id"]},
                    {
                        "$set": {
                            "count": count,
                            "title": merged_title(count)[:120],
                            "body": body[:500],
                            "link": link,
                            "created_at": now,
                        }
                    },
                )
                continue
        doc = {
            "notification_id": new_id("ntf"),
            "user_id": uid,
            "kind": kind,
            "admin_only": KINDS[kind].audience == "admins",
            "title": title[:120],
            "body": body[:500],
            "link": link,
            "count": 1,
            "dedupe_key": dedupe_key,
            "created_at": now,
            "read_at": None,
        }
        if dedupe_key:
            try:
                await db.notifications.update_one(
                    {"user_id": uid, "dedupe_key": dedupe_key},
                    {"$setOnInsert": doc},
                    upsert=True,
                )
            except DuplicateKeyError:
                pass
        else:
            await db.notifications.insert_one(doc)


async def notify_admins(
    db,
    kind: str,
    title: str,
    body: str = "",
    link: str = "",
    *,
    merged_title: Optional[Callable[[int], str]] = None,
) -> None:
    if KINDS[kind].audience != "admins":
        raise ValueError(f"{kind} is not an admin notification")
    admins = await db.users.find(
        {"is_admin": True, "$or": [{"disabled_at": None}, {"disabled_at": {"$exists": False}}]},
        {"_id": 0, "user_id": 1},
    ).to_list(length=500)
    await _add(db, [a["user_id"] for a in admins], kind, title, body, link, merged_title=merged_title)


async def notify_user(
    db,
    user_id: str,
    kind: str,
    title: str,
    body: str = "",
    link: str = "",
    *,
    dedupe_key: Optional[str] = None,
) -> None:
    if KINDS[kind].audience != "user":
        raise ValueError(f"{kind} is not a user notification")
    await _add(db, [user_id], kind, title, body, link, dedupe_key=dedupe_key)


async def drop_admin_notifications(db, user_id: str) -> None:
    await db.notifications.delete_many({"user_id": user_id, "admin_only": True})


async def prune_old_notifications(db) -> int:
    res = await db.notifications.delete_many({"created_at": {"$lt": utcnow() - RETENTION}})
    return int(res.deleted_count)


def _parse_time_str(raw: str) -> Optional[dt_time]:
    t = (raw or "").strip().upper()
    m = re.match(r"^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$", t)
    if not m:
        return None
    h, mi, ap = int(m.group(1)), int(m.group(2) or 0), m.group(3)
    if ap == "PM" and h < 12:
        h += 12
    if ap == "AM" and h == 12:
        h = 0
    if 0 <= h < 24 and 0 <= mi < 60:
        return dt_time(hour=h, minute=mi)
    return None


def _round_start_utc(rnd: dict, tz_offset_min: Optional[int]) -> Optional[datetime]:
    ds = (rnd.get("interview_date") or "").strip()[:10]
    if not ds:
        return None
    try:
        d = date.fromisoformat(ds)
    except ValueError:
        return None
    t = _parse_time_str(rnd.get("interview_time") or "") or dt_time(hour=9, minute=0)
    local_dt = datetime.combine(d, t)
    if tz_offset_min is not None:
        # JS Date.getTimezoneOffset() returns (UTC - local) in minutes.
        return (local_dt + timedelta(minutes=tz_offset_min)).replace(tzinfo=timezone.utc)
    return local_dt.replace(tzinfo=timezone.utc)


async def sync_user_notifications(db, user: dict, tz_offset_min: Optional[int] = None) -> None:
    """Create deduplicated interview reminders (24h & 1h) and new feature notifications."""
    uid = user["user_id"]
    now = utcnow()

    # 1. Built-in and admin-published feature updates
    for feat in BUILTIN_FEATURES:
        await notify_user(db, uid, "feature", feat["title"], feat["body"], feat["link"], dedupe_key=feat["key"])
    announcements = await db.announcements.find({}, {"_id": 0}).sort("created_at", DESCENDING).limit(20).to_list(length=20)
    for ann in announcements:
        await notify_user(
            db,
            uid,
            "feature",
            ann.get("title", "New feature"),
            ann.get("body", ""),
            ann.get("link") or "",
            dedupe_key=f"ann:{ann['announcement_id']}",
        )

    # 2. Interview reminders (24h and 1h before scheduled/rescheduled rounds)
    rounds = await db.interview_rounds.find(
        {"user_id": uid, "interview_status": {"$in": ["Scheduled", "Rescheduled"]}},
        {"_id": 0},
    ).to_list(length=200)
    for r in rounds:
        start = _round_start_utc(r, tz_offset_min)
        if start is None:
            continue
        until_s = (start - now).total_seconds()
        date_str = r.get("interview_date") or ""
        time_str = r.get("interview_time") or ""
        when = f"{date_str}{f' at {time_str}' if time_str else ''}"
        company = r.get("company_name") or "Interview"
        rlabel = f"R{r.get('round_number', 1)} · {r.get('round_name', '')}".strip(" ·")
        link = f"/round/{r['round_id']}"
        if 0 < until_s <= 3600:
            await notify_user(
                db,
                uid,
                "reminder",
                f"{company} interview in 1 hour",
                f"{rlabel} ({when})",
                link,
                dedupe_key=f"reminder:1h:{r['round_id']}:{date_str}:{time_str}",
            )
        elif 6 * 3600 < until_s <= 24 * 3600:
            await notify_user(
                db,
                uid,
                "reminder",
                f"{company} interview tomorrow",
                f"{rlabel} ({when})",
                link,
                dedupe_key=f"reminder:24h:{r['round_id']}:{date_str}:{time_str}",
            )


class PrefIn(BaseModel):
    kind: str = Field(max_length=30)
    in_app: bool


class PrefsIn(BaseModel):
    prefs: list[PrefIn] = Field(max_length=len(KINDS))


def _serialize_notification(doc: dict) -> dict:
    return {
        "notification_id": doc["notification_id"],
        "kind": doc["kind"],
        "title": doc["title"],
        "body": doc.get("body") or "",
        "link": doc.get("link") or "",
        "count": int(doc.get("count") or 1),
        "created_at": aware(doc["created_at"]),
        "read_at": aware(doc.get("read_at")),
    }


async def _prefs_list(db, user: dict) -> list[dict]:
    rows = await db.notification_prefs.find({"user_id": user["user_id"]}, {"_id": 0}).to_list(length=50)
    saved = {r["kind"]: bool(r.get("in_app", True)) for r in rows}
    out = []
    for kind in kinds_for(user):
        k = KINDS[kind]
        out.append({
            "kind": kind,
            "label": k.label,
            "description": k.description,
            "in_app": True if k.locked else saved.get(kind, True),
            "locked": k.locked,
        })
    return out


def build_notifications_router(db, get_current_session_user) -> APIRouter:
    router = APIRouter(prefix="/notifications", tags=["notifications"])

    def _visible_query(user: dict, session: dict) -> dict:
        q: dict = {"user_id": user["user_id"], "deleted_at": None}
        if not admin_verified(user, session):
            q["admin_only"] = {"$ne": True}
        return q

    @router.get("")
    async def list_notifications(
        before: Optional[datetime] = Query(None),
        tz_offset_min: Optional[int] = Query(None, ge=-840, le=840),
        ctx: tuple[dict, dict] = Depends(get_current_session_user),
    ):
        user, session = ctx
        await sync_user_notifications(db, user, tz_offset_min)
        q = _visible_query(user, session)
        if before is not None:
            q["created_at"] = {"$lt": aware(before)}
        rows = await db.notifications.find(q, {"_id": 0}).sort(
            [("created_at", DESCENDING), ("notification_id", DESCENDING)]
        ).limit(PAGE + 1).to_list(length=PAGE + 1)
        return {
            "items": [_serialize_notification(r) for r in rows[:PAGE]],
            "has_more": len(rows) > PAGE,
        }

    @router.get("/unread-count")
    async def unread_count(
        tz_offset_min: Optional[int] = Query(None, ge=-840, le=840),
        ctx: tuple[dict, dict] = Depends(get_current_session_user),
    ):
        user, session = ctx
        await sync_user_notifications(db, user, tz_offset_min)
        q = {**_visible_query(user, session), "read_at": None}
        n = await db.notifications.count_documents(q)
        return {"count": int(n)}

    @router.post("/read-all", status_code=204)
    async def read_all(ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, session = ctx
        q = {**_visible_query(user, session), "read_at": None}
        await db.notifications.update_many(q, {"$set": {"read_at": utcnow()}})
        return Response(status_code=204)

    @router.post("/{notification_id}/read", status_code=204)
    async def read_one(notification_id: str, ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, session = ctx
        q = {**_visible_query(user, session), "notification_id": notification_id}
        row = await db.notifications.find_one(q, {"_id": 0})
        if row is None:
            raise HTTPException(status_code=404, detail="not_found")
        if row.get("read_at") is None:
            await db.notifications.update_one({"notification_id": notification_id}, {"$set": {"read_at": utcnow()}})
        return Response(status_code=204)

    @router.delete("/{notification_id}", status_code=204)
    async def delete_one(notification_id: str, ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, session = ctx
        q = {**_visible_query(user, session), "notification_id": notification_id}
        row = await db.notifications.find_one(q, {"_id": 0})
        if row is None:
            raise HTTPException(status_code=404, detail="not_found")
        if row.get("dedupe_key"):
            await db.notifications.update_one(
                {"notification_id": notification_id},
                {"$set": {"deleted_at": utcnow(), "read_at": row.get("read_at") or utcnow()}},
            )
        else:
            await db.notifications.delete_one({"notification_id": notification_id})
        return Response(status_code=204)

    @router.get("/prefs")
    async def get_prefs(ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, _ = ctx
        return await _prefs_list(db, user)

    @router.put("/prefs")
    async def put_prefs(body: PrefsIn, ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, _ = ctx
        allowed = set(kinds_for(user))
        for p in body.prefs:
            if p.kind not in allowed:
                raise HTTPException(status_code=422, detail="unknown_kind")
            if KINDS[p.kind].locked:
                continue
            await db.notification_prefs.update_one(
                {"user_id": user["user_id"], "kind": p.kind},
                {"$set": {"user_id": user["user_id"], "kind": p.kind, "in_app": bool(p.in_app)}},
                upsert=True,
            )
        return await _prefs_list(db, user)

    return router
