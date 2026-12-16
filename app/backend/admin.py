"""Admin 2FA (TOTP) and Admin Portal API for the mobile backend."""

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from pymongo import ASCENDING, DESCENDING

import mfa
from billing import cancel_before_delete
from notifications import drop_admin_notifications, notify_admins, notify_user
from plans import is_pro, pro_price_inr
from security import aware, new_id, regex_query, throttle, utcnow

log = logging.getLogger("hirelog.admin")

MFA_RECENT = timedelta(minutes=10)
OFFER_STATUSES = ("Offer Received", "Offer Accepted")
_SECURITY_ACTIONS = {"grant_admin": "Admin access granted", "revoke_admin": "Admin access removed"}


class CodeIn(BaseModel):
    code: str = Field(..., min_length=6, max_length=12)


class DeleteUserIn(BaseModel):
    confirm_email: str


class ReadIn(BaseModel):
    read: bool = True


class GrantProIn(BaseModel):
    days: Optional[int] = Field(None, ge=1, le=3650)


class AnnouncementIn(BaseModel):
    title: str = Field(..., min_length=2, max_length=120)
    body: str = Field("", max_length=500)
    link: str = Field("", max_length=200)


def _mfa_state(user: dict, session: dict) -> dict:
    return {
        "required": bool(user.get("is_admin")),
        "enabled": bool(user.get("totp_secret")),
        "verified": session.get("mfa_at") is not None,
    }


def _day_str(val) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime):
        return aware(val).date().isoformat()
    if isinstance(val, date):
        return val.isoformat()
    s = str(val).strip()
    return s[:10] if len(s) >= 10 else None


def _plan_tuple(user: dict, sub: Optional[dict], now: datetime) -> tuple[str, str]:
    if user.get("is_admin"):
        return "pro", "staff"
    if is_pro(sub, now):
        return "pro", (sub.get("comp_reason") or "paid") if sub else "paid"
    return "free", ""


def build_admin_routers(db, get_current_session_user) -> tuple[APIRouter, APIRouter]:
    mfa_router = APIRouter(prefix="/auth/mfa", tags=["auth"])
    admin_router = APIRouter(prefix="/admin", tags=["admin"])

    async def get_current_admin(ctx: tuple[dict, dict] = Depends(get_current_session_user)) -> tuple[dict, dict]:
        user, session = ctx
        if not user.get("is_admin"):
            raise HTTPException(status_code=404, detail="not_found")
        if not user.get("totp_secret"):
            raise HTTPException(status_code=403, detail="mfa_setup_required")
        if session.get("mfa_at") is None:
            raise HTTPException(status_code=403, detail="mfa_required")
        return user, session

    async def get_recent_admin(ctx: tuple[dict, dict] = Depends(get_current_admin)) -> tuple[dict, dict]:
        user, session = ctx
        mfa_at = aware(session.get("mfa_at"))
        if mfa_at is None or utcnow() - mfa_at > MFA_RECENT:
            raise HTTPException(status_code=403, detail="mfa_reauth_required")
        return user, session

    async def _audit(admin_user: dict, action: str, target: Optional[dict] = None, detail: str = "") -> None:
        await db.admin_audit_log.insert_one({
            "entry_id": new_id("aud"),
            "admin_id": admin_user["user_id"],
            "admin_email": admin_user["email"],
            "action": action,
            "target_user_id": target["user_id"] if target else None,
            "target_email": target["email"] if target else "",
            "detail": detail[:500],
            "created_at": utcnow(),
        })
        if action in _SECURITY_ACTIONS and target is not None:
            await notify_admins(
                db,
                "security",
                _SECURITY_ACTIONS[action],
                f"{target['email']}, by {admin_user['email']}",
                "/admin/audit",
            )

    async def _target(admin_user: dict, user_id: str, *, allow_self: bool = False) -> dict:
        target = await db.users.find_one({"user_id": user_id}, {"_id": 0})
        if not target:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        if not allow_self and target["user_id"] == admin_user["user_id"]:
            raise HTTPException(status.HTTP_409_CONFLICT, "cannot_target_self")
        return target

    # ---------- MFA ----------
    @mfa_router.get("")
    async def mfa_state(ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, session = ctx
        return _mfa_state(user, session)

    @mfa_router.post("/setup")
    async def mfa_setup(ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, _ = ctx
        if not user.get("is_admin"):
            raise HTTPException(status_code=404, detail="not_found")
        if user.get("totp_secret"):
            raise HTTPException(status_code=409, detail="mfa_already_enabled")
        secret = mfa.new_secret()
        await db.users.update_one({"user_id": user["user_id"]}, {"$set": {"totp_pending_secret": secret}})
        uri = mfa.provisioning_uri(secret, user["email"])
        qr, matrix = mfa.qr_payload(uri)
        return {"secret": secret, "uri": uri, "qr": qr, "matrix": matrix}

    @mfa_router.post("/enable")
    async def mfa_enable(body: CodeIn, ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, session = ctx
        if not user.get("is_admin"):
            raise HTTPException(status_code=404, detail="not_found")
        throttle(f"mfa:{user['user_id']}", 5, 300)
        if user.get("totp_secret"):
            raise HTTPException(status_code=409, detail="mfa_already_enabled")
        pending = user.get("totp_pending_secret")
        if not pending:
            raise HTTPException(status_code=409, detail="mfa_setup_first")
        step = mfa.verify(pending, body.code, 0)
        if step is None:
            raise HTTPException(status_code=400, detail="invalid_code")

        now = utcnow()
        await db.users.update_one(
            {"user_id": user["user_id"]},
            {"$set": {"totp_secret": pending, "totp_last_step": step}, "$unset": {"totp_pending_secret": ""}},
        )
        sess_query = {"_id": session["_id"]} if "_id" in session else {"token_hash": session.get("token_hash")}
        await db.user_sessions.update_one(sess_query, {"$set": {"mfa_at": now}})
        # End any other sessions for this admin
        await db.user_sessions.delete_many({"user_id": user["user_id"], "token_hash": {"$ne": session.get("token_hash")}})
        await _audit(user, "enable_mfa", user)
        await notify_admins(db, "security", "Two-step sign-in turned on", user["email"], "/admin/audit")
        updated_user = {**user, "totp_secret": pending}
        updated_sess = {**session, "mfa_at": now}
        return _mfa_state(updated_user, updated_sess)

    @mfa_router.post("/verify")
    async def mfa_verify(body: CodeIn, ctx: tuple[dict, dict] = Depends(get_current_session_user)):
        user, session = ctx
        secret = user.get("totp_secret")
        if not secret:
            raise HTTPException(status_code=409, detail="mfa_not_enabled")
        throttle(f"mfa:{user['user_id']}", 5, 300)
        step = mfa.verify(secret, body.code, int(user.get("totp_last_step") or 0))
        if step is None:
            raise HTTPException(status_code=400, detail="invalid_code")
        now = utcnow()
        await db.users.update_one({"user_id": user["user_id"]}, {"$set": {"totp_last_step": step}})
        sess_query = {"_id": session["_id"]} if "_id" in session else {"token_hash": session.get("token_hash")}
        await db.user_sessions.update_one(sess_query, {"$set": {"mfa_at": now}})
        return _mfa_state(user, {**session, "mfa_at": now})

    # ---------- Admin Analytics ----------
    @admin_router.get("/overview")
    async def overview(days: int = Query(30, ge=7, le=365), ctx: tuple[dict, dict] = Depends(get_current_admin)):
        now = utcnow()
        today = now.date()
        first_day = today - timedelta(days=days - 1)
        start = datetime.combine(first_day, datetime.min.time(), tzinfo=timezone.utc)

        users = await db.users.find({}, {"_id": 0}).to_list(length=20000)
        apps = await db.applications.find({}, {"_id": 0, "application_status": 1, "created_at": 1}).to_list(length=50000)
        rounds = await db.interview_rounds.find({}, {"_id": 0, "interview_result": 1, "created_at": 1}).to_list(length=100000)
        questions = await db.interview_questions.find({}, {"_id": 0, "created_at": 1}).to_list(length=100000)
        atts = await db.attachments.find({}, {"_id": 0, "size": 1, "uploaded_at": 1}).to_list(length=100000)
        downloads = await db.download_events.find({}, {"_id": 0, "user_id": 1, "created_at": 1}).to_list(length=50000)
        subs = await db.subscriptions.find({}, {"_id": 0}).to_list(length=20000)
        payments = await db.payments.find({"currency": "INR"}, {"_id": 0, "amount": 1, "created_at": 1}).to_list(length=50000)
        activity_rows = await db.user_activity_days.find(
            {"day": {"$gte": (today - timedelta(days=max(days - 1, 29))).isoformat()}},
            {"_id": 0, "user_id": 1, "day": 1},
        ).to_list(length=200000)

        def bucket_days(items: list[dict], field: str) -> dict[str, int]:
            out: dict[str, int] = {}
            for item in items:
                dt = aware(item.get(field))
                if dt and dt >= start:
                    d = dt.date().isoformat()
                    out[d] = out.get(d, 0) + 1
            return out

        signups = bucket_days(users, "created_at")
        app_days = bucket_days(apps, "created_at")
        round_days = bucket_days(rounds, "created_at")
        q_days = bucket_days(questions, "created_at")
        att_days = bucket_days(atts, "uploaded_at")
        dl_days = bucket_days(downloads, "created_at")

        active_by_day: dict[str, int] = {}
        dau_users, wau_users, mau_users = set(), set(), set()
        today_iso = today.isoformat()
        w_iso = (today - timedelta(days=6)).isoformat()
        m_iso = (today - timedelta(days=29)).isoformat()
        first_iso = first_day.isoformat()
        for row in activity_rows:
            d = str(row.get("day") or "")[:10]
            uid = row.get("user_id")
            if not d or not uid:
                continue
            if d >= first_iso:
                active_by_day[d] = active_by_day.get(d, 0) + 1
            if d >= today_iso:
                dau_users.add(uid)
            if d >= w_iso:
                wau_users.add(uid)
            if d >= m_iso:
                mau_users.add(uid)

        series = []
        for i in range(days):
            d_str = (first_day + timedelta(days=i)).isoformat()
            series.append({
                "date": d_str,
                "signups": signups.get(d_str, 0),
                "active": active_by_day.get(d_str, 0),
                "applications": app_days.get(d_str, 0),
                "rounds": round_days.get(d_str, 0),
                "questions": q_days.get(d_str, 0),
                "attachments": att_days.get(d_str, 0),
                "downloads": dl_days.get(d_str, 0),
            })

        status_counts: dict[str, int] = {}
        for a in apps:
            lbl = a.get("application_status") or "Unknown"
            status_counts[lbl] = status_counts.get(lbl, 0) + 1
        status_dist = [{"label": k, "count": v} for k, v in sorted(status_counts.items(), key=lambda x: -x[1])]

        res_counts: dict[str, int] = {}
        for r in rounds:
            lbl = r.get("interview_result") or "Unknown"
            res_counts[lbl] = res_counts.get(lbl, 0) + 1
        result_dist = [{"label": k, "count": v} for k, v in sorted(res_counts.items(), key=lambda x: -x[1])]

        sub_by_uid = {s["user_id"]: s for s in subs}
        pro_users = sum(1 for u in users if u.get("is_admin") or is_pro(sub_by_uid.get(u["user_id"]), now))
        paying_subs = [
            s for s in subs
            if s.get("razorpay_subscription_id") and (aware(s.get("paid_until")) or datetime.min.replace(tzinfo=timezone.utc)) > now
        ]
        renewing = sum(1 for s in paying_subs if not s.get("cancel_at_period_end"))
        rev_total = sum(int(p.get("amount") or 0) for p in payments) / 100
        rev_window = sum(int(p.get("amount") or 0) for p in payments if (aware(p.get("created_at")) or now) >= start) / 100

        return {
            "days": days,
            "users_total": len(users),
            "users_new": sum(signups.values()),
            "admins": sum(1 for u in users if u.get("is_admin")),
            "disabled": sum(1 for u in users if u.get("disabled_at")),
            "dau": len(dau_users),
            "wau": len(wau_users),
            "mau": len(mau_users),
            "applications": len(apps),
            "rounds": len(rounds),
            "questions": len(questions),
            "attachments": len(atts),
            "storage_bytes": sum(int(a.get("size") or 0) for a in atts),
            "offers": sum(c["count"] for c in status_dist if c["label"] in OFFER_STATUSES),
            "rejections": sum(c["count"] for c in status_dist if c["label"] == "Rejected"),
            "status_distribution": status_dist,
            "interview_results": result_dist,
            "downloads_total": len(downloads),
            "downloads_window": sum(dl_days.values()),
            "downloaders": len({d.get("user_id") for d in downloads if d.get("user_id")}),
            "pending_access": int(await db.app_access.count_documents({"status": "pending"})),
            "unread_messages": int(await db.contact_messages.count_documents({"read_at": None})),
            "pro_users": pro_users,
            "paying_users": len(paying_subs),
            "mrr_inr": renewing * pro_price_inr(),
            "revenue_window_inr": rev_window,
            "revenue_total_inr": rev_total,
            "series": series,
        }

    @admin_router.get("/badges")
    async def badges(ctx: tuple[dict, dict] = Depends(get_current_admin)):
        return {
            "unread_messages": int(await db.contact_messages.count_documents({"read_at": None})),
            "pending_access": int(await db.app_access.count_documents({"status": "pending"})),
        }

    async def _build_user_rows(users: list[dict]) -> list[dict]:
        uids = [u["user_id"] for u in users]
        if not uids:
            return []
        apps = await db.applications.find({"user_id": {"$in": uids}}, {"_id": 0, "user_id": 1, "application_status": 1}).to_list(length=50000)
        rounds = await db.interview_rounds.find({"user_id": {"$in": uids}}, {"_id": 0, "user_id": 1}).to_list(length=100000)
        qs = await db.interview_questions.find({"user_id": {"$in": uids}}, {"_id": 0, "user_id": 1}).to_list(length=100000)
        atts = await db.attachments.find({"user_id": {"$in": uids}}, {"_id": 0, "user_id": 1, "size": 1}).to_list(length=100000)
        dls = await db.download_events.find({"user_id": {"$in": uids}}, {"_id": 0, "user_id": 1, "created_at": 1}).to_list(length=50000)
        subs = await db.subscriptions.find({"user_id": {"$in": uids}}, {"_id": 0}).to_list(length=len(uids) + 10)

        app_c: dict[str, int] = {}
        for a in apps:
            app_c[a["user_id"]] = app_c.get(a["user_id"], 0) + 1
        rnd_c: dict[str, int] = {}
        for r in rounds:
            rnd_c[r["user_id"]] = rnd_c.get(r["user_id"], 0) + 1
        q_c: dict[str, int] = {}
        for q in qs:
            q_c[q["user_id"]] = q_c.get(q["user_id"], 0) + 1
        att_c: dict[str, int] = {}
        att_b: dict[str, int] = {}
        for at in atts:
            uid = at["user_id"]
            att_c[uid] = att_c.get(uid, 0) + 1
            att_b[uid] = att_b.get(uid, 0) + int(at.get("size") or 0)
        dl_c: dict[str, int] = {}
        dl_last: dict[str, datetime] = {}
        for d in dls:
            uid = d["user_id"]
            dl_c[uid] = dl_c.get(uid, 0) + 1
            dt = aware(d.get("created_at"))
            if dt and (uid not in dl_last or dt > dl_last[uid]):
                dl_last[uid] = dt
        sub_map = {s["user_id"]: s for s in subs}
        now = utcnow()
        out = []
        for u in users:
            uid = u["user_id"]
            plan, source = _plan_tuple(u, sub_map.get(uid), now)
            out.append({
                "user_id": uid,
                "name": u.get("name") or "",
                "email": u.get("email") or "",
                "created_at": aware(u.get("created_at")),
                "last_login_at": aware(u.get("last_login_at")),
                "last_active_at": aware(u.get("last_active_at")),
                "is_admin": bool(u.get("is_admin")),
                "disabled_at": aware(u.get("disabled_at")),
                "has_password": bool(u.get("password_hash")),
                "google_linked": True,
                "mfa_enabled": bool(u.get("totp_secret")),
                "applications": app_c.get(uid, 0),
                "rounds": rnd_c.get(uid, 0),
                "questions": q_c.get(uid, 0),
                "attachments": att_c.get(uid, 0),
                "storage_bytes": att_b.get(uid, 0),
                "apk_downloads": dl_c.get(uid, 0),
                "last_download_at": dl_last.get(uid),
                "plan": plan,
                "plan_source": source,
            })
        return out

    @admin_router.get("/users")
    async def list_users(
        q: str = Query("", max_length=200),
        filter: Literal["all", "active", "inactive", "disabled", "admins", "downloaded", "pro", "free"] = "all",
        sort: Literal["created_desc", "created_asc", "active_desc", "download_desc", "name"] = "created_desc",
        limit: int = Query(50, ge=1, le=200),
        offset: int = Query(0, ge=0),
        ctx: tuple[dict, dict] = Depends(get_current_admin),
    ):
        query: dict = {}
        if q.strip():
            rq = regex_query(q)
            query["$or"] = [{"email": rq}, {"name": rq}]
        users = await db.users.find(query, {"_id": 0}).to_list(length=20000)
        rows = await _build_user_rows(users)
        month_ago = utcnow() - timedelta(days=30)

        def matches(r: dict) -> bool:
            if filter == "active":
                return r["last_active_at"] is not None and r["last_active_at"] >= month_ago
            if filter == "inactive":
                return r["last_active_at"] is None or r["last_active_at"] < month_ago
            if filter == "disabled":
                return r["disabled_at"] is not None
            if filter == "admins":
                return r["is_admin"]
            if filter == "downloaded":
                return r["apk_downloads"] > 0
            if filter == "pro":
                return r["plan"] == "pro"
            if filter == "free":
                return r["plan"] == "free"
            return True

        filtered = [r for r in rows if matches(r)]
        epoch = datetime.min.replace(tzinfo=timezone.utc)
        if sort == "created_asc":
            filtered.sort(key=lambda r: r["created_at"] or epoch)
        elif sort == "active_desc":
            filtered.sort(key=lambda r: (r["last_active_at"] or epoch, r["created_at"] or epoch), reverse=True)
        elif sort == "download_desc":
            filtered.sort(key=lambda r: (r["last_download_at"] or epoch, r["created_at"] or epoch), reverse=True)
        elif sort == "name":
            filtered.sort(key=lambda r: (r["name"].lower(), r["email"].lower()))
        else:
            filtered.sort(key=lambda r: r["created_at"] or epoch, reverse=True)

        return {"items": filtered[offset:offset + limit], "total": len(filtered)}

    @admin_router.get("/users/{user_id}")
    async def user_detail(user_id: str, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        user = await db.users.find_one({"user_id": user_id}, {"_id": 0})
        if not user:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        base = (await _build_user_rows([user]))[0]
        now = utcnow()
        sub = await db.subscriptions.find_one({"user_id": user_id}, {"_id": 0})
        access = await db.app_access.find_one({"user_id": user_id}, {"_id": 0})
        offers = await db.applications.count_documents({"user_id": user_id, "application_status": {"$in": list(OFFER_STATUSES)}})
        sessions = await db.user_sessions.count_documents({"user_id": user_id, "expires_at": {"$gt": now}})
        active_days = await db.user_activity_days.count_documents({
            "user_id": user_id,
            "day": {"$gte": (now.date() - timedelta(days=29)).isoformat()},
        })
        payments = await db.payments.find({"user_id": user_id, "currency": "INR"}, {"_id": 0, "amount": 1}).to_list(length=1000)
        return {
            **base,
            "offers": int(offers),
            "active_sessions": int(sessions),
            "active_days_30": int(active_days),
            "app_access": "approved" if user.get("is_admin") else (access.get("status") if access else "none"),
            "subscription_status": sub.get("status", "none") if sub else "none",
            "paid_until": aware(sub.get("paid_until")) if sub else None,
            "cancel_at_period_end": bool(sub.get("cancel_at_period_end", False)) if sub else False,
            "comp_until": aware(sub.get("comp_until")) if sub else None,
            "payments_inr": sum(int(p.get("amount") or 0) for p in payments) / 100,
        }

    @admin_router.post("/users/{user_id}/pro", status_code=204)
    async def grant_pro(user_id: str, body: GrantProIn, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        user = await _target(admin_user, user_id)
        now = utcnow()
        comp_until = now + timedelta(days=body.days) if body.days else None
        await db.subscriptions.update_one(
            {"user_id": user_id},
            {
                "$set": {"user_id": user_id, "comp_reason": "admin", "comp_until": comp_until, "updated_at": now},
                "$setOnInsert": {"status": "none", "cancel_at_period_end": False, "created_at": now},
            },
            upsert=True,
        )
        await _audit(admin_user, "grant_pro", user, f"{body.days} days" if body.days else "no end date")
        await notify_user(
            db,
            user_id,
            "billing",
            "You've been given Pro",
            f"Pro is free for you for {body.days} days." if body.days else "Pro is free for you, with no end date.",
            "/pro",
        )
        return Response(status_code=204)

    @admin_router.delete("/users/{user_id}/pro", status_code=204)
    async def revoke_pro(user_id: str, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        user = await _target(admin_user, user_id)
        sub = await db.subscriptions.find_one({"user_id": user_id}, {"_id": 0})
        if sub and sub.get("comp_reason"):
            await _audit(admin_user, "revoke_pro", user, sub["comp_reason"])
            await db.subscriptions.update_one(
                {"user_id": user_id},
                {"$set": {"comp_reason": "", "comp_until": None, "updated_at": utcnow()}},
            )
        return Response(status_code=204)

    @admin_router.post("/users/{user_id}/disable", status_code=204)
    async def disable_user(user_id: str, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        user = await _target(admin_user, user_id)
        if user.get("is_admin"):
            raise HTTPException(status.HTTP_409_CONFLICT, "remove_admin_first")
        if not user.get("disabled_at"):
            await db.users.update_one({"user_id": user_id}, {"$set": {"disabled_at": utcnow()}})
            await db.user_sessions.delete_many({"user_id": user_id})
            await _audit(admin_user, "disable_user", user)
        return Response(status_code=204)

    @admin_router.post("/users/{user_id}/enable", status_code=204)
    async def enable_user(user_id: str, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        user = await _target(admin_user, user_id)
        if user.get("disabled_at"):
            await db.users.update_one({"user_id": user_id}, {"$set": {"disabled_at": None}})
            await _audit(admin_user, "enable_user", user)
        return Response(status_code=204)

    @admin_router.post("/users/{user_id}/signout", status_code=204)
    async def sign_out_user(user_id: str, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        user = await _target(admin_user, user_id)
        res = await db.user_sessions.delete_many({"user_id": user_id})
        await _audit(admin_user, "sign_out_user", user, f"{res.deleted_count} sessions")
        return Response(status_code=204)

    @admin_router.post("/users/{user_id}/admin", status_code=204)
    async def grant_admin(user_id: str, ctx: tuple[dict, dict] = Depends(get_recent_admin)):
        admin_user, _ = ctx
        user = await _target(admin_user, user_id)
        if user.get("disabled_at"):
            raise HTTPException(status.HTTP_409_CONFLICT, "user_disabled")
        if not user.get("is_admin"):
            await db.users.update_one({"user_id": user_id}, {"$set": {"is_admin": True}})
            await _audit(admin_user, "grant_admin", user)
        return Response(status_code=204)

    @admin_router.delete("/users/{user_id}/admin", status_code=204)
    async def revoke_admin(user_id: str, ctx: tuple[dict, dict] = Depends(get_recent_admin)):
        admin_user, _ = ctx
        user = await _target(admin_user, user_id)
        if user.get("is_admin"):
            await db.users.update_one(
                {"user_id": user_id},
                {"$set": {"is_admin": False, "totp_secret": None, "totp_pending_secret": None}},
            )
            await drop_admin_notifications(db, user_id)
            await _audit(admin_user, "revoke_admin", user)
        return Response(status_code=204)

    @admin_router.delete("/users/{user_id}", status_code=204)
    async def delete_user(user_id: str, body: DeleteUserIn, ctx: tuple[dict, dict] = Depends(get_recent_admin)):
        admin_user, _ = ctx
        user = await _target(admin_user, user_id)
        if user.get("is_admin"):
            raise HTTPException(status.HTTP_409_CONFLICT, "remove_admin_first")
        if body.confirm_email.strip().lower() != user["email"].lower():
            raise HTTPException(422, "confirmation_mismatch")
        await cancel_before_delete(db, user_id)
        await _audit(admin_user, "delete_user", user)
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
            await col.delete_many({"user_id": user_id})
        return Response(status_code=204)

    # ---------- Contact messages ----------
    @admin_router.get("/messages")
    async def list_messages(
        filter: Literal["all", "unread"] = "all",
        limit: int = Query(100, ge=1, le=500),
        ctx: tuple[dict, dict] = Depends(get_current_admin),
    ):
        q = {"read_at": None} if filter == "unread" else {}
        rows = await db.contact_messages.find(q, {"_id": 0}).sort("created_at", DESCENDING).limit(limit).to_list(length=limit)
        for r in rows:
            r["created_at"] = aware(r.get("created_at"))
            r["read_at"] = aware(r.get("read_at"))
        return rows

    @admin_router.post("/messages/{message_id}/read", status_code=204)
    async def mark_message(message_id: str, body: ReadIn, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        msg = await db.contact_messages.find_one({"message_id": message_id}, {"_id": 0})
        if not msg:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        val = (msg.get("read_at") or utcnow()) if body.read else None
        await db.contact_messages.update_one({"message_id": message_id}, {"$set": {"read_at": val}})
        return Response(status_code=204)

    @admin_router.delete("/messages/{message_id}", status_code=204)
    async def delete_message(message_id: str, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        msg = await db.contact_messages.find_one({"message_id": message_id}, {"_id": 0})
        if not msg:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        await db.contact_messages.delete_one({"message_id": message_id})
        await _audit(admin_user, "delete_message", detail=f"{msg.get('topic')} from {msg.get('email')}")
        return Response(status_code=204)

    # ---------- Audit ----------
    @admin_router.get("/audit")
    async def audit_log(limit: int = Query(100, ge=1, le=500), ctx: tuple[dict, dict] = Depends(get_current_admin)):
        rows = await db.admin_audit_log.find({}, {"_id": 0}).sort("created_at", DESCENDING).limit(limit).to_list(length=limit)
        for r in rows:
            r["created_at"] = aware(r.get("created_at"))
        return rows

    # ---------- App access approvals ----------
    @admin_router.get("/app-access")
    async def list_app_access(
        filter: Literal["pending", "approved", "rejected", "all"] = "pending",
        ctx: tuple[dict, dict] = Depends(get_current_admin),
    ):
        q = {} if filter == "all" else {"status": filter}
        sort_dir = ASCENDING if filter == "pending" else DESCENDING
        rows = await db.app_access.find(q, {"_id": 0}).sort("requested_at", sort_dir).limit(500).to_list(length=500)
        uids = [r["user_id"] for r in rows]
        users = await db.users.find({"user_id": {"$in": uids}}, {"_id": 0, "user_id": 1, "name": 1, "email": 1}).to_list(length=500)
        umap = {u["user_id"]: u for u in users}
        out = []
        for r in rows:
            u = umap.get(r["user_id"], {})
            out.append({
                "user_id": r["user_id"],
                "name": u.get("name") or "",
                "email": u.get("email") or "",
                "status": r.get("status") or "pending",
                "note": r.get("note") or "",
                "requested_at": aware(r.get("requested_at")),
                "decided_at": aware(r.get("decided_at")),
                "decided_by": r.get("decided_by") or "",
            })
        return out

    async def _decide(admin_user: dict, user_id: str, decision: str) -> None:
        user = await _target(admin_user, user_id, allow_self=True)
        row = await db.app_access.find_one({"user_id": user_id}, {"_id": 0})
        previous = row.get("status") if row else "none"
        now = utcnow()
        await db.app_access.update_one(
            {"user_id": user_id},
            {
                "$set": {"user_id": user_id, "status": decision, "decided_at": now, "decided_by": admin_user["email"]},
                "$setOnInsert": {"note": "", "requested_at": None},
            },
            upsert=True,
        )
        action = "approve_app_access" if decision == "approved" else ("revoke_app_access" if previous == "approved" else "reject_app_access")
        await _audit(admin_user, action, user)
        if decision == "approved":
            await notify_user(db, user_id, "access_decision", "Android app access approved",
                              "You can now download the HireLog Android app.", "/(tabs)/profile")
        elif previous == "approved":
            await notify_user(db, user_id, "access_decision", "Android app access removed",
                              "You no longer have access to the HireLog Android app.", "/(tabs)/profile")
        else:
            await notify_user(db, user_id, "access_decision", "Android app request declined",
                              "Your request for the Android app wasn't approved this time.", "/(tabs)/profile")

    @admin_router.post("/app-access/{user_id}/approve", status_code=204)
    async def approve_app_access(user_id: str, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        await _decide(admin_user, user_id, "approved")
        return Response(status_code=204)

    @admin_router.post("/app-access/{user_id}/reject", status_code=204)
    async def reject_app_access(user_id: str, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        await _decide(admin_user, user_id, "rejected")
        return Response(status_code=204)

    # ---------- Feature Announcements ----------
    @admin_router.post("/announcements", status_code=201)
    async def publish_announcement(body: AnnouncementIn, ctx: tuple[dict, dict] = Depends(get_current_admin)):
        admin_user, _ = ctx
        if body.link and (not body.link.startswith("/") or body.link.startswith("//") or body.link.startswith("/\\")):
            raise HTTPException(status_code=422, detail="invalid_link")
        doc = {
            "announcement_id": new_id("ann"),
            "title": body.title.strip(),
            "body": body.body.strip(),
            "link": body.link.strip(),
            "created_by": admin_user["email"],
            "created_at": utcnow(),
        }
        await db.announcements.insert_one({**doc})
        doc.pop("_id", None)
        users = await db.users.find(
            {"$or": [{"disabled_at": None}, {"disabled_at": {"$exists": False}}]},
            {"_id": 0, "user_id": 1},
        ).to_list(length=20000)
        for u in users:
            await notify_user(
                db,
                u["user_id"],
                "feature",
                doc["title"],
                doc["body"],
                doc["link"],
                dedupe_key=f"ann:{doc['announcement_id']}",
            )
        await _audit(admin_user, "publish_announcement", detail=doc["title"])
        return doc

    return mfa_router, admin_router
