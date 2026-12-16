from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select, update

from ..deps import DB, CurrentSession
from ..models import Notification, NotificationPref, UserSession, utcnow
from ..notifications import KINDS, admin_verified, kinds_for

router = APIRouter(prefix="/notifications", tags=["notifications"])

PAGE = 30


class NotificationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    notification_id: str
    kind: str
    title: str
    body: str
    link: str
    count: int
    created_at: datetime
    read_at: Optional[datetime]


class NotificationPage(BaseModel):
    items: list[NotificationOut]
    has_more: bool


class UnreadOut(BaseModel):
    count: int


class PrefOut(BaseModel):
    kind: str
    label: str
    description: str
    in_app: bool
    locked: bool


class PrefIn(BaseModel):
    kind: str = Field(max_length=30)
    in_app: bool


class PrefsIn(BaseModel):
    prefs: list[PrefIn] = Field(max_length=len(KINDS))


def _visible(sess: UserSession):
    where = [Notification.user_id == sess.user_id]
    if not admin_verified(sess):
        where.append(Notification.admin_only.is_(False))
    return where


@router.get("", response_model=NotificationPage)
async def list_notifications(sess: CurrentSession, db: DB, before: Optional[datetime] = Query(None)) -> NotificationPage:
    stmt = select(Notification).where(*_visible(sess))
    if before is not None:
        if before.tzinfo is None:
            before = before.replace(tzinfo=timezone.utc)
        stmt = stmt.where(Notification.created_at < before)
    rows = list(await db.scalars(stmt.order_by(Notification.created_at.desc(), Notification.notification_id.desc()).limit(PAGE + 1)))
    return NotificationPage(items=rows[:PAGE], has_more=len(rows) > PAGE)


@router.get("/unread-count", response_model=UnreadOut)
async def unread_count(sess: CurrentSession, db: DB) -> UnreadOut:
    n = await db.scalar(select(func.count()).select_from(Notification).where(*_visible(sess), Notification.read_at.is_(None)))
    return UnreadOut(count=n or 0)


@router.post("/read-all", status_code=204)
async def read_all(sess: CurrentSession, db: DB) -> Response:
    await db.execute(update(Notification).where(*_visible(sess), Notification.read_at.is_(None)).values(read_at=utcnow()))
    await db.commit()
    return Response(status_code=204)


@router.post("/{notification_id}/read", status_code=204)
async def read_one(notification_id: str, sess: CurrentSession, db: DB) -> Response:
    row = await db.scalar(select(Notification).where(*_visible(sess), Notification.notification_id == notification_id))
    if row is None:
        raise HTTPException(status_code=404, detail="not_found")
    if row.read_at is None:
        row.read_at = utcnow()
        await db.commit()
    return Response(status_code=204)


async def _prefs(db, sess: UserSession) -> list[PrefOut]:
    saved = {p.kind: p.in_app for p in await db.scalars(select(NotificationPref).where(NotificationPref.user_id == sess.user_id))}
    out = []
    for kind in kinds_for(sess.user):
        k = KINDS[kind]
        out.append(PrefOut(kind=kind, label=k.label, description=k.description,
                           in_app=True if k.locked else saved.get(kind, True), locked=k.locked))
    return out


@router.get("/prefs", response_model=list[PrefOut])
async def get_prefs(sess: CurrentSession, db: DB) -> list[PrefOut]:
    return await _prefs(db, sess)


@router.put("/prefs", response_model=list[PrefOut])
async def put_prefs(body: PrefsIn, sess: CurrentSession, db: DB) -> list[PrefOut]:
    allowed = set(kinds_for(sess.user))
    for p in body.prefs:
        if p.kind not in allowed:
            raise HTTPException(status_code=422, detail="unknown_kind")
        if KINDS[p.kind].locked:
            continue
        await db.merge(NotificationPref(user_id=sess.user_id, kind=p.kind, in_app=p.in_app))
    await db.commit()
    return await _prefs(db, sess)
