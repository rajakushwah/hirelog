import asyncio
import hashlib
import io
import logging
import os
import re
import secrets
import time
import uuid
import zipfile
from collections import deque
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List, Literal, Optional
from urllib.parse import quote

import certifi
import httpx
import requests
from fastapi import APIRouter, Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel, Field
from pymongo import ASCENDING, DESCENDING, IndexModel
from starlette.middleware.cors import CORSMiddleware

from admin import build_admin_routers
from billing import build_billing_router, cancel_before_delete
from notifications import build_notifications_router, notify_admins, prune_old_notifications
from plans import application_count, limits_of, max_upload_bytes, storage_used
from security import aware, new_id, regex_query, throttle, utcnow

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

mongo_url = os.environ["MONGO_URL"]
_mongo_kwargs: dict = {
    "serverSelectionTimeoutMS": 10000,
    "connectTimeoutMS": 10000,
    "socketTimeoutMS": 20000,
    "maxIdleTimeMS": 45000,
    "heartbeatFrequencyMS": 10000,
    "retryWrites": True,
    "retryReads": True,
}
if mongo_url.startswith("mongodb+srv://") or "tls=true" in mongo_url.lower() or "ssl=true" in mongo_url.lower():
    _mongo_kwargs["tlsCAFile"] = certifi.where()
client = AsyncIOMotorClient(mongo_url, **_mongo_kwargs)
db = client[os.environ["DB_NAME"]]

# ---------- Object Storage ----------
STORAGE_BASE = (os.environ.get("INTEGRATION_PROXY_URL") or "").strip() or "https://integrations.emergentagent.com"
STORAGE_URL = STORAGE_BASE.rstrip("/") + "/objstore/api/v1/storage"
EMERGENT_KEY = os.environ.get("EMERGENT_LLM_KEY")
APP_NAME = "interview-tracker"
_storage_key: Optional[str] = None


def init_storage() -> Optional[str]:
    global _storage_key
    if _storage_key:
        return _storage_key
    if not EMERGENT_KEY:
        return None
    try:
        resp = requests.post(f"{STORAGE_URL}/init", json={"emergent_key": EMERGENT_KEY}, timeout=30)
        resp.raise_for_status()
        _storage_key = resp.json()["storage_key"]
        return _storage_key
    except Exception as exc:
        logging.getLogger(__name__).error("init_storage failed: %s", exc)
        return None


def put_object(path: str, data: bytes, content_type: str) -> dict:
    key = init_storage()
    if not key:
        raise HTTPException(status_code=500, detail="storage_not_initialized")
    resp = requests.put(
        f"{STORAGE_URL}/objects/{path}",
        headers={"X-Storage-Key": key, "Content-Type": content_type},
        data=data,
        timeout=120,
    )
    if resp.status_code == 503:
        # stale key, reset and retry once
        global _storage_key
        _storage_key = None
        key = init_storage()
        resp = requests.put(
            f"{STORAGE_URL}/objects/{path}",
            headers={"X-Storage-Key": key, "Content-Type": content_type},
            data=data,
            timeout=120,
        )
    resp.raise_for_status()
    return resp.json()


def get_object(path: str) -> tuple[bytes, str]:
    key = init_storage()
    if not key:
        raise HTTPException(status_code=500, detail="storage_not_initialized")
    resp = requests.get(f"{STORAGE_URL}/objects/{path}", headers={"X-Storage-Key": key}, timeout=60)
    resp.raise_for_status()
    return resp.content, resp.headers.get("Content-Type", "application/octet-stream")


# ---------- Indexes ----------
INDEXES: dict[str, list[IndexModel]] = {
    "users": [
        IndexModel([("email", ASCENDING)], name="email_unique", unique=True),
        IndexModel([("user_id", ASCENDING)], name="user_id_unique", unique=True),
    ],
    "user_sessions": [
        # Sessions are looked up by a SHA-256 of the token; raw tokens from before that change are migrated on use.
        IndexModel([("token_hash", ASCENDING)], name="token_hash_unique", unique=True,
                   partialFilterExpression={"token_hash": {"$type": "string"}}),
        IndexModel([("session_token", ASCENDING)], name="session_token_legacy", unique=True,
                   partialFilterExpression={"session_token": {"$type": "string"}}),
        IndexModel([("user_id", ASCENDING)], name="user_id_idx"),
        IndexModel([("expires_at", ASCENDING)], name="expires_at_ttl", expireAfterSeconds=0),
    ],
    "applications": [
        IndexModel([("application_id", ASCENDING)], name="application_id_unique", unique=True),
        IndexModel([("user_id", ASCENDING), ("applied_date", DESCENDING)], name="user_applied"),
    ],
    "interview_rounds": [
        IndexModel([("round_id", ASCENDING)], name="round_id_unique", unique=True),
        IndexModel([("application_id", ASCENDING), ("round_number", ASCENDING)], name="app_round"),
        IndexModel([("user_id", ASCENDING), ("interview_date", ASCENDING)], name="user_date"),
    ],
    "interview_questions": [
        IndexModel([("question_id", ASCENDING)], name="question_id_unique", unique=True),
        IndexModel([("user_id", ASCENDING), ("round_id", ASCENDING)], name="user_round"),
        IndexModel([("user_id", ASCENDING), ("category", ASCENDING)], name="user_category"),
    ],
    "attachments": [
        IndexModel([("attachment_id", ASCENDING)], name="attachment_id_unique", unique=True),
        IndexModel([("user_id", ASCENDING), ("round_id", ASCENDING)], name="user_round_att"),
    ],
    "user_activity_days": [
        IndexModel([("user_id", ASCENDING), ("day", ASCENDING)], name="user_day_unique", unique=True),
        IndexModel([("day", ASCENDING)], name="day_idx"),
    ],
    "subscriptions": [
        IndexModel([("user_id", ASCENDING)], name="sub_user_unique", unique=True),
        IndexModel([("razorpay_subscription_id", ASCENDING)], name="sub_rzp_unique", unique=True,
                   partialFilterExpression={"razorpay_subscription_id": {"$type": "string"}}),
    ],
    "payments": [
        IndexModel([("payment_id", ASCENDING)], name="payment_id_unique", unique=True),
        IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="payment_user_created"),
    ],
    "billing_events": [
        IndexModel([("event_id", ASCENDING)], name="billing_event_id_unique", unique=True),
    ],
    "notifications": [
        IndexModel([("notification_id", ASCENDING)], name="notification_id_unique", unique=True),
        IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="notif_user_created"),
        IndexModel(
            [("user_id", ASCENDING), ("dedupe_key", ASCENDING)],
            name="notif_user_dedupe_unique",
            unique=True,
            partialFilterExpression={"dedupe_key": {"$type": "string"}},
        ),
    ],
    "notification_prefs": [
        IndexModel([("user_id", ASCENDING), ("kind", ASCENDING)], name="notif_pref_unique", unique=True),
    ],
    "admin_audit_log": [
        IndexModel([("entry_id", ASCENDING)], name="audit_entry_id_unique", unique=True),
        IndexModel([("created_at", DESCENDING)], name="audit_created"),
    ],
    "app_access": [
        IndexModel([("user_id", ASCENDING)], name="app_access_user_unique", unique=True),
        IndexModel([("status", ASCENDING), ("requested_at", DESCENDING)], name="app_access_status"),
    ],
    "download_events": [
        IndexModel([("event_id", ASCENDING)], name="dl_event_id_unique", unique=True),
        IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="dl_user_created"),
    ],
    "contact_messages": [
        IndexModel([("message_id", ASCENDING)], name="contact_msg_id_unique", unique=True),
        IndexModel([("created_at", DESCENDING)], name="contact_created"),
    ],
    "announcements": [
        IndexModel([("announcement_id", ASCENDING)], name="announcement_id_unique", unique=True),
        IndexModel([("created_at", DESCENDING)], name="announcement_created"),
    ],
}


async def _prune_loop() -> None:
    await asyncio.sleep(60)
    while True:
        try:
            n = await prune_old_notifications(db)
            if n:
                logging.getLogger(__name__).info("notifications.pruned %d", n)
        except Exception:
            logging.getLogger(__name__).exception("notification clean-up failed")
        await asyncio.sleep(24 * 3600)


async def ensure_indexes() -> None:
    # The old index was unique on session_token for every row, which breaks once migrated rows drop that field.
    with suppress(Exception):
        await db.user_sessions.drop_index("session_token_unique")
    with suppress(Exception):
        await db.notifications.drop_index("notif_user_dedupe")
    # Remove any historical duplicate deduplicated notifications before enforcing unique index.
    with suppress(Exception):
        seen: set[tuple[str, str]] = set()
        dup_ids: list[str] = []
        rows = await db.notifications.find(
            {"dedupe_key": {"$type": "string"}},
            {"_id": 0, "notification_id": 1, "user_id": 1, "dedupe_key": 1, "created_at": 1},
        ).sort([("created_at", ASCENDING), ("notification_id", ASCENDING)]).to_list(length=10000)
        for row in rows:
            key = (row.get("user_id", ""), row.get("dedupe_key", ""))
            if key in seen:
                dup_ids.append(row["notification_id"])
            else:
                seen.add(key)
        if dup_ids:
            await db.notifications.delete_many({"notification_id": {"$in": dup_ids}})
    for collection, models in INDEXES.items():
        for model in models:
            try:
                await db[collection].create_indexes([model])
            except Exception as exc:
                logging.getLogger(__name__).error("ensure_indexes(%s.%s): %s", collection, model.document["name"], exc)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    index_task = asyncio.create_task(ensure_indexes())
    prune_task = asyncio.create_task(_prune_loop())
    try:
        await run_in_threadpool(init_storage)
    except Exception as exc:
        logging.getLogger(__name__).error("storage init on startup: %s", exc)
    yield
    prune_task.cancel()
    index_task.cancel()
    for t in (prune_task, index_task):
        with suppress(asyncio.CancelledError):
            await t
    client.close()


app = FastAPI(lifespan=lifespan)


@app.get("/health", include_in_schema=False)
@app.head("/health", include_in_schema=False)
async def health():
    return {"status": "ok"}


api_router = APIRouter(prefix="/api")


# ---------- Models ----------
def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class SessionRequest(BaseModel):
    session_id: str


class DeleteAccountIn(BaseModel):
    confirm: Literal["DELETE"]


class AccessRequestIn(BaseModel):
    note: str = Field("", max_length=500)


class ContactIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    email: str = Field(..., min_length=3, max_length=320)
    topic: str = Field("General", max_length=40)
    message: str = Field(..., min_length=10, max_length=5000)


class User(BaseModel):
    user_id: str
    name: str
    email: str
    profile_image: Optional[str] = None
    created_at: datetime
    is_admin: bool = False
    mfa_enabled: bool = False


class ApplicationIn(BaseModel):
    company_name: str
    company_website: Optional[str] = ""
    job_role: str
    job_description: Optional[str] = ""
    job_location: Optional[str] = ""
    job_type: Optional[str] = "Full-time"
    employment_type: Optional[str] = ""
    applied_date: Optional[str] = None  # ISO date string
    job_source: Optional[str] = "Other"
    recruiter_name: Optional[str] = ""
    recruiter_email: Optional[str] = ""
    recruiter_phone: Optional[str] = ""
    expected_ctc: Optional[str] = ""
    offered_ctc: Optional[str] = ""
    notice_period: Optional[str] = ""
    application_status: str = "Applied"


class RoundIn(BaseModel):
    application_id: str
    round_number: int = 1
    round_name: str
    interview_type: str = "Technical"
    interview_types: List[str] = []
    interview_date: Optional[str] = None
    interview_time: Optional[str] = ""
    duration: Optional[str] = ""
    interviewer_name: Optional[str] = ""
    interviewer_designation: Optional[str] = ""
    interviewer_email: Optional[str] = ""
    interview_platform: Optional[str] = "Google Meet"
    meeting_link: Optional[str] = ""
    interview_status: str = "Scheduled"
    interview_result: str = "Pending"
    feedback: Optional[str] = ""
    difficulty: Optional[str] = "Medium"
    notes: Optional[str] = ""


class QuestionIn(BaseModel):
    round_id: Optional[str] = None
    application_id: Optional[str] = None
    question: str
    answer: Optional[str] = ""
    category: str = "Other"
    difficulty: str = "Medium"
    tags: Optional[List[str]] = []
    notes: Optional[str] = ""


# ---------- Auth ----------
_TOUCH_EVERY = timedelta(minutes=5)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _sanitize_user(user: dict) -> dict:
    hidden = {"_id", "totp_secret", "totp_pending_secret", "totp_last_step", "password_hash"}
    out = {k: v for k, v in user.items() if k not in hidden}
    out["is_admin"] = bool(user.get("is_admin", False))
    out["mfa_enabled"] = bool(user.get("totp_secret"))
    return out


async def record_activity(user: dict, now: Optional[datetime] = None) -> None:
    now = now or utcnow()
    today = now.date().isoformat()
    last = aware(user.get("last_active_at"))
    if last is None or last.date().isoformat() != today:
        with suppress(Exception):
            await db.user_activity_days.update_one(
                {"user_id": user["user_id"], "day": today},
                {"$setOnInsert": {"user_id": user["user_id"], "day": today}},
                upsert=True,
            )
    await db.users.update_one({"user_id": user["user_id"]}, {"$set": {"last_active_at": now}})


async def find_session(token: Optional[str]) -> dict:
    """Valid session for a bearer token, or 401. Only token hashes are stored; older raw tokens are upgraded here."""
    if not token or len(token) > 200:
        raise HTTPException(status_code=401, detail="missing_token")
    h = hash_token(token)
    session = await db.user_sessions.find_one({"token_hash": h})
    if session is None:
        session = await db.user_sessions.find_one({"session_token": token})
        if session is not None:
            with suppress(Exception):
                await db.user_sessions.update_one({"_id": session["_id"]}, {"$set": {"token_hash": h}, "$unset": {"session_token": ""}})
    if not session:
        raise HTTPException(status_code=401, detail="invalid_token")
    exp = aware(session.get("expires_at"))
    if exp and exp < utcnow():
        raise HTTPException(status_code=401, detail="expired_token")
    return session


def bearer_token(authorization: Optional[str]) -> Optional[str]:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    return None


async def get_current_session_user(authorization: Optional[str] = Header(None)) -> tuple[dict, dict]:
    session = await find_session(bearer_token(authorization))
    user = await db.users.find_one({"user_id": session["user_id"]}, {"_id": 0})
    if not user:
        raise HTTPException(status_code=401, detail="user_not_found")
    if user.get("disabled_at"):
        raise HTTPException(status_code=403, detail="account_disabled")
    now = utcnow()
    last_seen = aware(session.get("last_seen_at") or session.get("created_at"))
    if last_seen is None or now - last_seen > _TOUCH_EVERY:
        sess_q = {"_id": session["_id"]} if "_id" in session else {"token_hash": session.get("token_hash")}
        with suppress(Exception):
            await db.user_sessions.update_one(sess_q, {"$set": {"last_seen_at": now}})
            await record_activity(user, now)
    return user, session


async def get_current_user(ctx: tuple[dict, dict] = Depends(get_current_session_user)) -> dict:
    return ctx[0]


@api_router.post("/auth/session")
async def auth_session(payload: SessionRequest):
    session_id = payload.session_id
    async with httpx.AsyncClient(timeout=30) as http:
        resp = await http.get(
            "https://demobackend.emergentagent.com/auth/v1/env/oauth/session-data",
            headers={"X-Session-ID": session_id},
        )
    if resp.status_code != 200:
        raise HTTPException(status_code=401, detail="invalid_session")
    data = resp.json()
    email = data.get("email")
    name = data.get("name") or email
    picture = data.get("picture")
    if not email or not data.get("session_token"):
        raise HTTPException(status_code=401, detail="bad_session_data")
    # Our own token, not the one the auth provider returned, so a token issued for another app is never a session here.
    session_token = secrets.token_urlsafe(32)
    now = utcnow()

    existing = await db.users.find_one({"email": email}, {"_id": 0})
    if existing:
        if existing.get("disabled_at"):
            raise HTTPException(status_code=403, detail="account_disabled")
        user_id = existing["user_id"]
        await db.users.update_one(
            {"user_id": user_id},
            {"$set": {"name": name, "profile_image": picture, "last_login_at": now}},
        )
        user = {**existing, "name": name, "profile_image": picture, "last_login_at": now}
    else:
        user_id = new_id("usr")
        user = {
            "user_id": user_id,
            "name": name,
            "email": email,
            "profile_image": picture,
            "created_at": now,
            "last_login_at": now,
            "last_active_at": now,
            "is_admin": False,
        }
        await db.users.insert_one({**user})
        user.pop("_id", None)
        await notify_admins(db, "signup", "New sign-up with Google", f"{name} ({email})", f"/admin/users/{user_id}")

    await record_activity(user, now)
    await db.user_sessions.insert_one(
        {
            "token_hash": hash_token(session_token),
            "user_id": user_id,
            "created_at": now,
            "last_seen_at": now,
            "expires_at": now + timedelta(days=7),
        }
    )
    return {"session_token": session_token, "user": _sanitize_user(user)}


@api_router.get("/auth/me")
async def auth_me(user: dict = Depends(get_current_user)):
    return _sanitize_user(user)


@api_router.post("/auth/logout")
async def auth_logout(authorization: Optional[str] = Header(None)):
    token = bearer_token(authorization)
    if token:
        await db.user_sessions.delete_one({"token_hash": hash_token(token)})
        await db.user_sessions.delete_one({"session_token": token})
    return {"ok": True}


@api_router.post("/auth/logout-all")
async def auth_logout_all(user: dict = Depends(get_current_user)):
    await db.user_sessions.delete_many({"user_id": user["user_id"]})
    return {"ok": True}


@api_router.delete("/auth/me", status_code=204)
async def delete_me(payload: DeleteAccountIn, user: dict = Depends(get_current_user)):
    uid = user["user_id"]
    await cancel_before_delete(db, uid)
    for col in (
        db.applications,
        db.interview_rounds,
        db.interview_questions,
        db.attachments,
        db.user_sessions,
        db.user_activity_days,
        db.notifications,
        db.notification_prefs,
        db.subscriptions,
        db.app_access,
        db.users,
    ):
        await col.delete_many({"user_id": uid})
    return Response(status_code=204)


# ---------- Applications ----------
@api_router.post("/applications")
async def create_application(payload: ApplicationIn, user: dict = Depends(get_current_user)):
    cap = (await limits_of(db, user)).max_applications
    if cap is not None and await application_count(db, user["user_id"]) >= cap:
        raise HTTPException(status_code=402, detail="application_limit")
    doc = payload.dict()
    doc["application_id"] = new_id("app")
    doc["user_id"] = user["user_id"]
    doc["created_at"] = utcnow()
    doc["updated_at"] = utcnow()
    if not doc.get("applied_date"):
        doc["applied_date"] = utcnow().date().isoformat()
    if doc.get("application_status") in ("Offer Received", "Offer Accepted"):
        doc["offer_date"] = utcnow().date().isoformat()
    await db.applications.insert_one({**doc})
    doc.pop("_id", None)
    return doc


@api_router.get("/applications")
async def list_applications(
    user: dict = Depends(get_current_user),
    status: Optional[str] = None,
    q: Optional[str] = None,
    sort: Literal["applied_desc", "applied_asc", "updated_desc"] = "applied_desc",
    limit: int = Query(500, ge=1, le=1000),
    offset: int = Query(0, ge=0),
):
    query: dict = {"user_id": user["user_id"]}
    if status and status != "All":
        query["application_status"] = status
    if q and q.strip():
        rq = regex_query(q)
        query["$or"] = [
            {"company_name": rq},
            {"job_role": rq},
            {"job_location": rq},
            {"recruiter_name": rq},
        ]
    sort_spec = {
        "applied_desc": [("applied_date", DESCENDING), ("created_at", DESCENDING)],
        "applied_asc": [("applied_date", ASCENDING), ("created_at", ASCENDING)],
        "updated_desc": [("updated_at", DESCENDING)],
    }[sort]
    cursor = db.applications.find(query, {"_id": 0}).sort(sort_spec).skip(offset).limit(limit)
    return await cursor.to_list(length=limit)


@api_router.get("/applications/{application_id}")
async def get_application(application_id: str, user: dict = Depends(get_current_user)):
    doc = await db.applications.find_one(
        {"application_id": application_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    if not doc:
        raise HTTPException(status_code=404, detail="not_found")
    return doc


@api_router.put("/applications/{application_id}")
async def update_application(application_id: str, payload: ApplicationIn, user: dict = Depends(get_current_user)):
    update = payload.dict()
    update["updated_at"] = utcnow()
    if payload.application_status in ("Offer Received", "Offer Accepted"):
        prev = await db.applications.find_one(
            {"application_id": application_id, "user_id": user["user_id"]}, {"_id": 0, "offer_date": 1}
        )
        if prev is not None and not prev.get("offer_date"):
            update["offer_date"] = utcnow().date().isoformat()
    result = await db.applications.update_one(
        {"application_id": application_id, "user_id": user["user_id"]}, {"$set": update}
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="not_found")
    await db.interview_rounds.update_many(
        {"application_id": application_id, "user_id": user["user_id"]},
        {"$set": {"company_name": payload.company_name, "job_role": payload.job_role}},
    )
    doc = await db.applications.find_one(
        {"application_id": application_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    return doc


@api_router.delete("/applications/{application_id}")
async def delete_application(application_id: str, user: dict = Depends(get_current_user)):
    result = await db.applications.delete_one(
        {"application_id": application_id, "user_id": user["user_id"]}
    )
    # Cascade
    await db.interview_rounds.delete_many(
        {"application_id": application_id, "user_id": user["user_id"]}
    )
    await db.interview_questions.delete_many(
        {"application_id": application_id, "user_id": user["user_id"]}
    )
    await db.attachments.delete_many(
        {"application_id": application_id, "user_id": user["user_id"]}
    )
    return {"deleted": result.deleted_count}


# ---------- Interview Rounds ----------
def normalize_round(doc: dict) -> dict:
    """Keep interview_types (multi) and interview_type (display string) in sync."""
    types = [t for t in (doc.get("interview_types") or []) if t]
    if not types and doc.get("interview_type"):
        types = [t.strip() for t in doc["interview_type"].split("+") if t.strip()]
    doc["interview_types"] = types
    doc["interview_type"] = " + ".join(types) if types else "Other"
    return doc


@api_router.post("/rounds")
async def create_round(payload: RoundIn, user: dict = Depends(get_current_user)):
    app_doc = await db.applications.find_one(
        {"application_id": payload.application_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    if not app_doc:
        raise HTTPException(status_code=404, detail="application_not_found")
    doc = normalize_round(payload.dict())
    doc["round_id"] = new_id("rnd")
    doc["user_id"] = user["user_id"]
    doc["company_name"] = app_doc["company_name"]
    doc["job_role"] = app_doc.get("job_role") or ""
    doc["created_at"] = utcnow()
    await db.interview_rounds.insert_one({**doc})
    doc.pop("_id", None)
    return doc


@api_router.get("/rounds")
async def list_rounds(
    user: dict = Depends(get_current_user),
    application_id: Optional[str] = None,
    status: Optional[str] = None,
    upcoming: Optional[bool] = None,
    today: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = Query(1000, ge=1, le=2000),
):
    query: dict = {"user_id": user["user_id"]}
    if application_id:
        query["application_id"] = application_id
    if upcoming:
        today_str = (today or utcnow().date().isoformat())[:10]
        query["interview_status"] = {"$in": ["Scheduled", "Rescheduled"]}
        query["interview_date"] = {"$gte": today_str}
    elif status and status != "All":
        query["interview_status"] = status
    if date_from or date_to:
        date_filter = query.get("interview_date") if isinstance(query.get("interview_date"), dict) else {}
        if date_from:
            date_filter["$gte"] = date_from[:10]
        if date_to:
            date_filter["$lte"] = date_to[:10]
        query["interview_date"] = date_filter
    if q and q.strip():
        rq = regex_query(q)
        query["$or"] = [
            {"round_name": rq},
            {"interviewer_name": rq},
            {"company_name": rq},
            {"job_role": rq},
        ]
    sort_spec = [("round_number", ASCENDING), ("created_at", ASCENDING)] if application_id else [("interview_date", ASCENDING), ("interview_time", ASCENDING)]
    cursor = db.interview_rounds.find(query, {"_id": 0}).sort(sort_spec).limit(limit)
    return await cursor.to_list(length=limit)


@api_router.get("/rounds/{round_id}")
async def get_round(round_id: str, user: dict = Depends(get_current_user)):
    doc = await db.interview_rounds.find_one(
        {"round_id": round_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    if not doc:
        raise HTTPException(status_code=404, detail="not_found")
    return doc


def _ics_escape(s: str) -> str:
    s = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", s or "")
    return s.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\r\n", "\\n").replace("\n", "\\n")


def _parse_ics_time(t: str) -> Optional[tuple[int, int]]:
    t = (t or "").strip().upper()
    m = re.match(r"^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$", t)
    if not m:
        return None
    h, mi, ap = int(m.group(1)), int(m.group(2) or 0), m.group(3)
    if ap == "PM" and h < 12:
        h += 12
    if ap == "AM" and h == 12:
        h = 0
    return (h, mi) if 0 <= h < 24 and 0 <= mi < 60 else None


def _parse_ics_minutes(d: str) -> int:
    d = (d or "").lower()
    hours = re.search(r"(\d+(?:\.\d+)?)\s*h", d)
    mins = re.search(r"(\d+)\s*m", d)
    total = (float(hours.group(1)) * 60 if hours else 0) + (int(mins.group(1)) if mins else 0)
    if not total and d.strip().isdigit():
        total = int(d.strip())
    return int(total) if 0 < total <= 24 * 60 else 60


@api_router.get("/rounds/{round_id}/calendar.ics", include_in_schema=False)
async def round_ics(
    round_id: str,
    token: Optional[str] = None,
    authorization: Optional[str] = Header(None),
):
    session = await find_session(bearer_token(authorization) or token)
    rnd = await db.interview_rounds.find_one({"round_id": round_id, "user_id": session["user_id"]}, {"_id": 0})
    if not rnd:
        raise HTTPException(status_code=404, detail="not_found")
    ds = (rnd.get("interview_date") or "").strip()[:10]
    if not ds:
        return Response(status_code=409, content="Interview date is not set")
    try:
        from datetime import date as _date
        d = _date.fromisoformat(ds)
    except ValueError:
        return Response(status_code=409, content="Invalid interview date")
    hm = _parse_ics_time(rnd.get("interview_time") or "")
    if hm:
        start = datetime.combine(d, datetime.min.time()).replace(hour=hm[0], minute=hm[1])
        end = start + timedelta(minutes=_parse_ics_minutes(rnd.get("duration") or ""))
        when = f"DTSTART:{start:%Y%m%dT%H%M%S}\r\nDTEND:{end:%Y%m%dT%H%M%S}"
    else:
        nxt = d + timedelta(days=1)
        when = f"DTSTART;VALUE=DATE:{d:%Y%m%d}\r\nDTEND;VALUE=DATE:{nxt:%Y%m%d}"
    desc = "\n".join(x for x in [
        f"{rnd.get('company_name', '')} - {rnd.get('job_role', '')}".strip(" -"),
        f"Type: {rnd.get('interview_type', '')}",
        f"Platform: {rnd.get('interview_platform')}" if rnd.get("interview_platform") else "",
        f"Interviewer: {rnd.get('interviewer_name')}" if rnd.get("interviewer_name") else "",
        f"Link: {rnd.get('meeting_link')}" if rnd.get("meeting_link") else "",
    ] if x)
    summary_text = f"{rnd.get('company_name', '')}: R{rnd.get('round_number', 1)} {rnd.get('round_name', '')}"
    lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//HireLog//HireLog Mobile//EN", "CALSCALE:GREGORIAN",
        "BEGIN:VEVENT",
        f"UID:{rnd['round_id']}@hirelog.local",
        f"DTSTAMP:{utcnow():%Y%m%dT%H%M%SZ}",
        when,
        f"SUMMARY:{_ics_escape(summary_text)}",
        f"DESCRIPTION:{_ics_escape(desc)}",
        *([f"URL:{_ics_escape(rnd['meeting_link'])}"] if rnd.get("meeting_link") else []),
        "BEGIN:VALARM", "TRIGGER:-PT1H", "ACTION:DISPLAY", "DESCRIPTION:Interview in 1 hour", "END:VALARM",
        "BEGIN:VALARM", "TRIGGER:-P1D", "ACTION:DISPLAY", "DESCRIPTION:Interview tomorrow", "END:VALARM",
        "END:VEVENT", "END:VCALENDAR",
    ]
    return Response(
        content="\r\n".join(lines) + "\r\n",
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="interview_{rnd["round_id"]}.ics"', "Cache-Control": "no-store"},
    )


@api_router.put("/rounds/{round_id}")
async def update_round(round_id: str, payload: RoundIn, user: dict = Depends(get_current_user)):
    update = normalize_round(payload.dict())
    update["updated_at"] = utcnow()
    app_doc = await db.applications.find_one(
        {"application_id": payload.application_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    if not app_doc:
        raise HTTPException(status_code=404, detail="application_not_found")
    update["company_name"] = app_doc["company_name"]
    update["job_role"] = app_doc.get("job_role") or ""
    result = await db.interview_rounds.update_one(
        {"round_id": round_id, "user_id": user["user_id"]}, {"$set": update}
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="not_found")
    doc = await db.interview_rounds.find_one(
        {"round_id": round_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    return doc


@api_router.delete("/rounds/{round_id}")
async def delete_round(round_id: str, user: dict = Depends(get_current_user)):
    result = await db.interview_rounds.delete_one(
        {"round_id": round_id, "user_id": user["user_id"]}
    )
    await db.interview_questions.delete_many(
        {"round_id": round_id, "user_id": user["user_id"]}
    )
    await db.attachments.delete_many(
        {"round_id": round_id, "user_id": user["user_id"]}
    )
    return {"deleted": result.deleted_count}


# ---------- Questions ----------
@api_router.post("/questions")
async def create_question(payload: QuestionIn, user: dict = Depends(get_current_user)):
    doc = payload.dict()
    doc["question_id"] = new_id("qst")
    doc["user_id"] = user["user_id"]
    doc["created_at"] = utcnow()
    # If round provided and no application, derive it
    if doc.get("round_id") and not doc.get("application_id"):
        rnd = await db.interview_rounds.find_one({"round_id": doc["round_id"], "user_id": user["user_id"]}, {"_id": 0})
        if rnd:
            doc["application_id"] = rnd.get("application_id")
    await db.interview_questions.insert_one({**doc})
    doc.pop("_id", None)
    return doc


@api_router.get("/questions")
async def list_questions(
    user: dict = Depends(get_current_user),
    round_id: Optional[str] = None,
    application_id: Optional[str] = None,
    category: Optional[str] = None,
    difficulty: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = Query(1000, ge=1, le=2000),
    offset: int = Query(0, ge=0),
):
    query: dict = {"user_id": user["user_id"]}
    if round_id:
        query["round_id"] = round_id
    if application_id:
        query["application_id"] = application_id
    if category and category != "All":
        query["category"] = category
    if difficulty and difficulty != "All":
        query["difficulty"] = difficulty
    if q and q.strip():
        rq = regex_query(q)
        query["$or"] = [
            {"question": rq},
            {"answer": rq},
            {"notes": rq},
        ]
    cursor = db.interview_questions.find(query, {"_id": 0}).sort("created_at", -1).skip(offset).limit(limit)
    return await cursor.to_list(length=limit)


@api_router.get("/questions/{question_id}")
async def get_question(question_id: str, user: dict = Depends(get_current_user)):
    doc = await db.interview_questions.find_one(
        {"question_id": question_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    if not doc:
        raise HTTPException(status_code=404, detail="not_found")
    return doc


@api_router.put("/questions/{question_id}")
async def update_question(question_id: str, payload: QuestionIn, user: dict = Depends(get_current_user)):
    update = payload.dict()
    result = await db.interview_questions.update_one(
        {"question_id": question_id, "user_id": user["user_id"]}, {"$set": update}
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="not_found")
    doc = await db.interview_questions.find_one(
        {"question_id": question_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    return doc


@api_router.delete("/questions/{question_id}")
async def delete_question(question_id: str, user: dict = Depends(get_current_user)):
    result = await db.interview_questions.delete_one(
        {"question_id": question_id, "user_id": user["user_id"]}
    )
    return {"deleted": result.deleted_count}


# ---------- Attachments ----------
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
_OFFICE = {
    "docx": ("word/", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "xlsx": ("xl/", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    "pptx": ("ppt/", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
}
_TEXT = {"txt": "text/plain", "md": "text/markdown", "csv": "text/csv"}
# Types a browser may render in place; anything else is always sent as a download.
_INLINE = {"image/jpeg", "image/png", "image/gif", "image/webp", "video/mp4", "video/quicktime", "video/webm", "application/pdf"}
_UNSAFE_NAME = re.compile(r"[^A-Za-z0-9 ._()\-]+")


def detect_type(data: bytes, filename: str) -> Optional[tuple[str, str]]:
    """(mime, ext) from the file's content. The uploader's Content-Type and extension are never trusted."""
    h = data[:32]
    if h.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", "jpg"
    if h.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", "png"
    if h[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif", "gif"
    if h[:4] == b"RIFF" and h[8:12] == b"WEBP":
        return "image/webp", "webp"
    if h[4:8] == b"ftyp":
        brand = h[8:12]
        if brand in (b"heic", b"heix", b"mif1", b"msf1", b"heim", b"heis"):
            return "image/heic", "heic"
        return ("video/quicktime", "mov") if brand == b"qt  " else ("video/mp4", "mp4")
    if h.startswith(b"\x1a\x45\xdf\xa3"):
        return "video/webm", "webm"
    if h.startswith(b"%PDF-"):
        return "application/pdf", "pdf"
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if h.startswith(b"PK\x03\x04") and ext in _OFFICE:
        prefix, mime = _OFFICE[ext]
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                names = z.namelist()
                if len(names) > 5000 or "[Content_Types].xml" not in names or not any(n.startswith(prefix) for n in names):
                    return None
        except zipfile.BadZipFile:
            return None
        return mime, ext
    if ext in _TEXT:
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            return None
        return _TEXT[ext], ext
    return None


def safe_filename(name: str, ext: str) -> str:
    name = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    stem = name.rsplit(".", 1)[0] if "." in name else name
    stem = _UNSAFE_NAME.sub("_", stem).strip(" ._-")[:120] or "file"
    return f"{stem}.{ext}"


_upload_hits: dict[str, deque] = {}


def upload_allowed(user_id: str, limit: int = 60, window_s: float = 300) -> bool:
    now = time.monotonic()
    q = _upload_hits.setdefault(user_id, deque())
    while q and now - q[0] > window_s:
        q.popleft()
    if len(q) >= limit:
        return False
    q.append(now)
    return True


async def read_capped(file: UploadFile, cap: int) -> bytes:
    buf = bytearray()
    while chunk := await file.read(1024 * 1024):
        buf += chunk
        if len(buf) > cap:
            raise HTTPException(status_code=413, detail="file_too_large")
    return bytes(buf)


@api_router.post("/attachments/upload")
async def upload_attachment(
    file: UploadFile = File(...),
    round_id: str = Form(...),
    user: dict = Depends(get_current_user),
):
    rnd = await db.interview_rounds.find_one(
        {"round_id": round_id, "user_id": user["user_id"]}, {"_id": 0}
    )
    if not rnd:
        raise HTTPException(status_code=404, detail="round_not_found")
    if not upload_allowed(user["user_id"]):
        raise HTTPException(status_code=429, detail="too_many_requests")

    data = await read_capped(file, max_upload_bytes())
    if not data:
        raise HTTPException(status_code=422, detail="empty_file")
    limits = await limits_of(db, user)
    if len(data) > limits.max_file_bytes:
        raise HTTPException(status_code=413, detail="plan_file_limit")
    if await storage_used(db, user["user_id"]) + len(data) > limits.storage_bytes:
        raise HTTPException(status_code=402, detail="storage_limit")
    detected = detect_type(data, file.filename or "")
    if detected is None:
        raise HTTPException(status_code=415, detail="unsupported_file_type")
    content_type, ext = detected
    att_id = new_id("att")
    # Built only from server-generated ids and the detected extension, never from the uploaded file name.
    storage_path = f"{APP_NAME}/uploads/{user['user_id']}/{att_id}.{ext}"

    try:
        result = await run_in_threadpool(put_object, storage_path, data, content_type)
    except Exception:
        logging.getLogger(__name__).exception("upload failed")
        raise HTTPException(status_code=500, detail="upload_failed")

    doc = {
        "attachment_id": att_id,
        "user_id": user["user_id"],
        "application_id": rnd["application_id"],
        "round_id": round_id,
        "file_name": safe_filename(file.filename or "", ext),
        "file_type": content_type,
        "storage_path": result["path"],
        "size": result.get("size", len(data)),
        "uploaded_at": utcnow(),
    }
    await db.attachments.insert_one({**doc})
    doc.pop("_id", None)
    return doc


@api_router.get("/attachments")
async def list_attachments(round_id: str, user: dict = Depends(get_current_user)):
    cursor = db.attachments.find(
        {"user_id": user["user_id"], "round_id": round_id}, {"_id": 0}
    ).sort("uploaded_at", -1)
    return await cursor.to_list(length=200)


@api_router.get("/attachments/{attachment_id}/file")
async def download_attachment(
    attachment_id: str,
    token: Optional[str] = None,
    authorization: Optional[str] = Header(None),
):
    # Token via query is still accepted because the published app uses it for <img> tags and downloads.
    session = await find_session(bearer_token(authorization) or token)
    doc = await db.attachments.find_one(
        {"attachment_id": attachment_id, "user_id": session["user_id"]}, {"_id": 0}
    )
    if not doc:
        raise HTTPException(status_code=404, detail="not_found")
    content, _ = await run_in_threadpool(get_object, doc["storage_path"])
    # The stored type came from the uploader on older files, so only known media types render in place.
    stored = str(doc.get("file_type") or "").split(";")[0].strip().lower()
    inline = stored in _INLINE
    stored_name = doc.get("file_name") or ""
    ext = re.sub(r"[^A-Za-z0-9]", "", stored_name.rsplit(".", 1)[-1] if "." in stored_name else "")[:10] or "bin"
    name = safe_filename(stored_name, ext)
    headers = {
        "Content-Disposition": f"{'inline' if inline else 'attachment'}; filename*=UTF-8''{quote(name)}",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
    }
    if stored != "application/pdf":
        headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox"
    return Response(content=content, media_type=stored if inline else "application/octet-stream", headers=headers)


@api_router.delete("/attachments/{attachment_id}")
async def delete_attachment(attachment_id: str, user: dict = Depends(get_current_user)):
    result = await db.attachments.delete_one(
        {"attachment_id": attachment_id, "user_id": user["user_id"]}
    )
    return {"deleted": result.deleted_count}


# ---------- Dashboard ----------
@api_router.get("/dashboard/stats")
async def dashboard_stats(user: dict = Depends(get_current_user), today: Optional[str] = None):
    uid = user["user_id"]
    apps = await db.applications.find({"user_id": uid}, {"_id": 0}).to_list(length=2000)
    rounds = await db.interview_rounds.find({"user_id": uid}, {"_id": 0}).to_list(length=5000)
    total_questions = int(await db.interview_questions.count_documents({"user_id": uid}))

    status_counts: dict[str, int] = {}
    for a in apps:
        s = a.get("application_status", "Applied")
        status_counts[s] = status_counts.get(s, 0) + 1

    today_iso = (today or utcnow().date().isoformat())[:10]
    scheduled = [r for r in rounds if r.get("interview_status") in ("Scheduled", "Rescheduled")]
    completed = [r for r in rounds if r.get("interview_status") == "Completed"]
    upcoming = sorted(
        [r for r in scheduled if (r.get("interview_date") or "") >= today_iso],
        key=lambda r: (r.get("interview_date") or "", r.get("interview_time") or ""),
    )

    # Applications by month (last 6 months)
    by_month: dict[str, int] = {}
    for a in apps:
        d = a.get("applied_date") or ""
        if len(d) >= 7:
            key = d[:7]
            by_month[key] = by_month.get(key, 0) + 1
    monthly = [{"month": k, "count": v} for k, v in sorted(by_month.items())][-6:]

    # Rounds by company (top 6)
    by_company: dict[str, int] = {}
    for r in rounds:
        c = r.get("company_name", "Unknown")
        by_company[c] = by_company.get(c, 0) + 1
    rounds_by_company = sorted(
        [{"company": k, "count": v} for k, v in by_company.items()],
        key=lambda x: x["count"],
        reverse=True,
    )[:6]

    offers = status_counts.get("Offer Received", 0) + status_counts.get("Offer Accepted", 0)
    rejections = status_counts.get("Rejected", 0)
    in_progress = sum(
        status_counts.get(s, 0)
        for s in ("Applied", "Recruiter Screening", "Interview Scheduled", "Interview In Progress", "On Hold", "Interested")
    )

    locked = not (await limits_of(db, user)).analytics

    return {
        "total_companies": len({a.get("company_name", "").strip().lower() for a in apps if a.get("company_name")}),
        "total_applications": len(apps),
        "total_interviews_scheduled": len(scheduled),
        "interviews_completed": len(completed),
        "interviews_upcoming": len(upcoming),
        "offers": offers,
        "rejections": rejections,
        "in_progress": in_progress,
        "total_questions": total_questions,
        "status_distribution": [] if locked else [
            {"status": k, "count": v} for k, v in sorted(status_counts.items(), key=lambda x: -x[1])
        ],
        "applications_by_month": [] if locked else monthly,
        "rounds_by_company": [] if locked else rounds_by_company,
        "upcoming_rounds": upcoming[:5],
        "analytics_locked": locked,
    }


# ---------- App Access & Contact ----------
@api_router.get("/downloads/access")
async def get_download_access(user: dict = Depends(get_current_user)):
    row = await db.app_access.find_one({"user_id": user["user_id"]}, {"_id": 0})
    if (await limits_of(db, user)).mobile_app:
        status_val = "approved"
    else:
        status_val = row.get("status", "none") if row else "none"
    return {
        "status": status_val,
        "note": row.get("note", "") if row else "",
        "requested_at": aware(row.get("requested_at")) if row else None,
        "decided_at": aware(row.get("decided_at")) if row else None,
    }


@api_router.post("/downloads/access")
async def request_download_access(payload: AccessRequestIn, user: dict = Depends(get_current_user)):
    throttle(f"app-access:{user['user_id']}", 5, 3600)
    cur = await get_download_access(user)
    if cur["status"] in ("approved", "pending"):
        return cur
    now = utcnow()
    await db.app_access.update_one(
        {"user_id": user["user_id"]},
        {
            "$set": {
                "user_id": user["user_id"],
                "status": "pending",
                "note": payload.note.strip(),
                "requested_at": now,
                "decided_at": None,
                "decided_by": "",
            }
        },
        upsert=True,
    )
    await notify_admins(
        db,
        "access_request",
        "Android app access requested",
        f"{user['name']} ({user['email']})",
        "/admin/app-access",
        merged_title=lambda n: f"{n} Android app access requests",
    )
    return await get_download_access(user)


@api_router.post("/contact", status_code=202)
async def submit_contact(payload: ContactIn, request: Request):
    ip = request.client.host if request.client else "unknown"
    throttle(f"contact:{ip}", 5, 3600)
    throttle(f"contact:{payload.email.lower()}", 3, 3600)
    await db.contact_messages.insert_one({
        "message_id": new_id("msg"),
        "name": payload.name.strip(),
        "email": payload.email.strip().lower(),
        "topic": payload.topic,
        "message": payload.message.strip(),
        "created_at": utcnow(),
        "read_at": None,
    })
    await notify_admins(
        db,
        "contact",
        f"New message: {payload.topic}",
        f"From {payload.name.strip()} ({payload.email.strip().lower()})",
        "/admin/messages",
        merged_title=lambda n: f"{n} new contact messages",
    )
    return Response(status_code=202)


_mfa_router, _admin_router = build_admin_routers(db, get_current_session_user)
api_router.include_router(build_notifications_router(db, get_current_session_user))
api_router.include_router(build_billing_router(db, get_current_user))
api_router.include_router(_mfa_router)
api_router.include_router(_admin_router)

app.include_router(api_router)

from exports import build_exports_router  # noqa: E402

app.include_router(build_exports_router(db, get_object, find_session))

app.add_middleware(
    CORSMiddleware,
    # Auth is a bearer header, never a cookie, so cross-origin requests don't need credentials.
    allow_credentials=False,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

logging.basicConfig(
    level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)

