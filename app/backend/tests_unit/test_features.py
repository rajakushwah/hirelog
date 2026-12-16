"""In-process API verification for HireLog mobile backend features:
Search, Notifications & Reminders & Feature Announcements, Free/Pro (INR 99/mo) Plans & Razorpay Billing,
and Admin Portal Analytics + TOTP 2FA.
"""

import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import time
import types
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "hirelog_unit_test")


# ---------- Lightweight in-memory MongoDB engine (for environments without mongod/motor) ----------
def _match_condition(val, cond) -> bool:
    if isinstance(cond, dict):
        for op, target in cond.items():
            if op == "$regex":
                flags = re.IGNORECASE if "i" in (cond.get("$options") or "") else 0
                if not isinstance(val, str) or not re.search(target, val, flags):
                    return False
            elif op == "$options":
                continue
            elif op == "$in":
                if val not in target:
                    return False
            elif op == "$ne":
                if val == target:
                    return False
            elif op == "$gt":
                if val is None or val <= target:
                    return False
            elif op == "$gte":
                if val is None or val < target:
                    return False
            elif op == "$lt":
                if val is None or val >= target:
                    return False
            elif op == "$lte":
                if val is None or val > target:
                    return False
            elif op == "$exists":
                exists = val is not None
                if bool(target) != exists:
                    return False
            elif op == "$type":
                if target == "string" and not isinstance(val, str):
                    return False
        return True
    return val == cond


def _matches(doc: dict, query: dict) -> bool:
    for k, v in query.items():
        if k == "$or":
            if not any(_matches(doc, sub) for sub in v):
                return False
        elif k == "$and":
            if not all(_matches(doc, sub) for sub in v):
                return False
        else:
            if not _match_condition(doc.get(k), v):
                return False
    return True


def _apply_projection(doc: dict, proj: dict | None) -> dict:
    out = deepcopy(doc)
    if not proj:
        return out
    if proj.get("_id") == 0:
        out.pop("_id", None)
    inc = [k for k, v in proj.items() if k != "_id" and v == 1]
    if inc:
        keep = set(inc)
        if proj.get("_id") != 0 and "_id" in out:
            keep.add("_id")
        out = {k: v for k, v in out.items() if k in keep}
    return out


class FakeCursor:
    def __init__(self, docs: list[dict], proj: dict | None):
        self._docs = [_apply_projection(d, proj) for d in docs]

    def sort(self, key_or_list, direction=1):
        specs = [(key_or_list, direction)] if isinstance(key_or_list, str) else list(key_or_list)
        for field, d in reversed(specs):
            self._docs.sort(
                key=lambda x: (x.get(field) is None, str(x.get(field) or "") if not isinstance(x.get(field), (int, float, datetime)) else x.get(field)),
                reverse=(d == -1),
            )
        return self

    def skip(self, n: int):
        self._docs = self._docs[n:]
        return self

    def limit(self, n: int):
        self._docs = self._docs[:n]
        return self

    async def to_list(self, length: int = 1000) -> list[dict]:
        return deepcopy(self._docs[:length])


class _Res:
    def __init__(self, matched: int = 0, deleted: int = 0):
        self.matched_count = matched
        self.deleted_count = deleted


class FakeCollection:
    def __init__(self):
        self.rows: list[dict] = []

    async def create_indexes(self, _models):
        return None

    async def drop_index(self, _name):
        return None

    async def insert_one(self, doc: dict):
        d = deepcopy(doc)
        d.setdefault("_id", secrets.token_hex(8))
        self.rows.append(d)
        return _Res(matched=1)

    async def find_one(self, query: dict, proj: dict | None = None, sort=None):
        matches = [d for d in self.rows if _matches(d, query)]
        if sort:
            matches = FakeCursor(matches, None).sort(sort)._docs
        if not matches:
            return None
        return _apply_projection(matches[0], proj)

    def find(self, query: dict, proj: dict | None = None) -> FakeCursor:
        return FakeCursor([d for d in self.rows if _matches(d, query)], proj)

    async def count_documents(self, query: dict) -> int:
        return sum(1 for d in self.rows if _matches(d, query))

    async def update_one(self, query: dict, update: dict, upsert: bool = False):
        for d in self.rows:
            if _matches(d, query):
                for k, v in (update.get("$set") or {}).items():
                    d[k] = deepcopy(v)
                for k in (update.get("$unset") or {}):
                    d.pop(k, None)
                return _Res(matched=1)
        if upsert:
            new_doc = {k: deepcopy(v) for k, v in query.items() if not k.startswith("$") and not isinstance(v, dict)}
            new_doc.update(deepcopy(update.get("$setOnInsert") or {}))
            new_doc.update(deepcopy(update.get("$set") or {}))
            new_doc.setdefault("_id", secrets.token_hex(8))
            self.rows.append(new_doc)
            return _Res(matched=1)
        return _Res(matched=0)

    async def update_many(self, query: dict, update: dict):
        n = 0
        for d in self.rows:
            if _matches(d, query):
                for k, v in (update.get("$set") or {}).items():
                    d[k] = deepcopy(v)
                n += 1
        return _Res(matched=n)

    async def delete_one(self, query: dict):
        for i, d in enumerate(self.rows):
            if _matches(d, query):
                self.rows.pop(i)
                return _Res(deleted=1)
        return _Res(deleted=0)

    async def delete_many(self, query: dict):
        before = len(self.rows)
        self.rows = [d for d in self.rows if not _matches(d, query)]
        return _Res(deleted=before - len(self.rows))


class FakeDB:
    def __init__(self):
        self._cols: dict[str, FakeCollection] = {}

    def __getattr__(self, name: str) -> FakeCollection:
        return self[name]

    def __getitem__(self, name: str) -> FakeCollection:
        if name not in self._cols:
            self._cols[name] = FakeCollection()
        return self._cols[name]


def _install_motor_stubs_if_needed():
    if "motor.motor_asyncio" not in sys.modules:
        try:
            import motor.motor_asyncio  # noqa: F401
        except ImportError:
            motor_mod = types.ModuleType("motor")
            motor_async = types.ModuleType("motor.motor_asyncio")

            class _StubClient:
                def __init__(self, *_a, **_kw):
                    self._dbs = {}

                def __getitem__(self, name):
                    return self._dbs.setdefault(name, FakeDB())

                def close(self):
                    return None

            motor_async.AsyncIOMotorClient = _StubClient
            motor_mod.motor_asyncio = motor_async
            sys.modules["motor"] = motor_mod
            sys.modules["motor.motor_asyncio"] = motor_async

    if "pymongo" not in sys.modules:
        try:
            import pymongo  # noqa: F401
        except ImportError:
            pm = types.ModuleType("pymongo")
            pm.ASCENDING = 1
            pm.DESCENDING = -1

            class _Idx:
                def __init__(self, keys, name="", **_kw):
                    self.document = {"keys": keys, "name": name}

            pm.IndexModel = _Idx
            sys.modules["pymongo"] = pm

    if "requests" not in sys.modules:
        try:
            import requests  # noqa: F401
        except ImportError:
            req = types.ModuleType("requests")
            sys.modules["requests"] = req


_install_motor_stubs_if_needed()

import server  # noqa: E402
import billing  # noqa: E402
import mfa  # noqa: E402
import plans  # noqa: E402
from security import limiter  # noqa: E402

PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4"
    "0000000049454e44ae426082"
)


@pytest.fixture
def fake_db():
    assert isinstance(server.db, FakeDB)
    server.db._cols.clear()
    limiter.reset()
    server._upload_hits.clear()
    yield server.db
    server.db._cols.clear()
    limiter.reset()
    server._upload_hits.clear()


async def _seed_user(db: FakeDB, *, email="user@example.com", name="User One", is_admin=False, pro=False) -> tuple[str, dict]:
    uid = f"usr_{secrets.token_hex(6)}"
    tok = secrets.token_urlsafe(24)
    now = datetime.now(timezone.utc)
    await db.users.insert_one({
        "user_id": uid,
        "email": email,
        "name": name,
        "created_at": now,
        "last_login_at": now,
        "last_active_at": now,
        "is_admin": is_admin,
    })
    await db.user_sessions.insert_one({
        "token_hash": server.hash_token(tok),
        "user_id": uid,
        "created_at": now,
        "last_seen_at": now,
        "expires_at": now + timedelta(days=7),
    })
    if pro:
        await db.subscriptions.insert_one({"user_id": uid, "comp_reason": "test", "comp_until": None, "status": "none", "cancel_at_period_end": False})
    return uid, {"Authorization": f"Bearer {tok}"}


def _client():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://testserver")


@pytest.mark.anyio
async def test_free_vs_pro_limits_and_billing(fake_db, monkeypatch):
    uid, h = await _seed_user(fake_db, email="free@example.com", name="Free User")

    async with _client() as c:
        b = (await c.get("/api/billing", headers=h)).json()
        assert b["plan"] == "free" and b["price_inr"] == 99
        assert b["limits"]["max_applications"] == 5
        assert b["limits"]["max_file_bytes"] == 5 * 1024 * 1024
        assert b["limits"]["storage_bytes"] == 50 * 1024 * 1024
        assert b["limits"]["exports"] is False
        assert b["limits"]["analytics"] is False
        assert b["limits"]["mobile_app"] is False

        # 5 applications allowed, 6th blocked with 402 application_limit
        app_ids = []
        for i in range(5):
            r = await c.post("/api/applications", headers=h, json={"company_name": f"Co{i}", "job_role": "SWE"})
            assert r.status_code == 200
            app_ids.append(r.json()["application_id"])

        r6 = await c.post("/api/applications", headers=h, json={"company_name": "Co6", "job_role": "SWE"})
        assert r6.status_code == 402 and r6.json()["detail"] == "application_limit"

        # Dashboard analytics locked on Free
        dash = (await c.get("/api/dashboard/stats", headers=h)).json()
        assert dash["analytics_locked"] is True
        assert dash["status_distribution"] == []
        assert dash["applications_by_month"] == []
        assert dash["rounds_by_company"] == []
        assert dash["total_applications"] == 5

        # Exports blocked on Free
        assert (await c.get("/api/export/sheet", headers=h)).status_code == 402
        assert (await c.get("/api/export/pdf", headers=h)).json()["detail"] == "pro_required"

        # Free upload cap (plan_file_limit & storage_limit)
        rnd = (await c.post("/api/rounds", headers=h, json={"application_id": app_ids[0], "round_name": "R1"})).json()
        monkeypatch.setattr(plans, "MB", len(PNG) // 6)
        up = await c.post("/api/attachments/upload", headers=h, data={"round_id": rnd["round_id"]}, files={"file": ("a.png", PNG, "image/png")})
        assert up.status_code == 413 and up.json()["detail"] == "plan_file_limit"

        # Razorpay subscribe, verify & webhook
        monkeypatch.setenv("HIRELOG_RAZORPAY_KEY_ID", "rzp_test")
        monkeypatch.setenv("HIRELOG_RAZORPAY_KEY_SECRET", "sec_test")
        monkeypatch.setenv("HIRELOG_RAZORPAY_WEBHOOK_SECRET", "wh_test")
        monkeypatch.setenv("HIRELOG_RAZORPAY_PLAN_ID", "plan_99")

        sub_store = {}

        async def fake_rzp(method, path, payload=None):
            if method == "POST" and path == "/subscriptions":
                sub_store["sub_123"] = {"id": "sub_123", "status": "created", "plan_id": "plan_99"}
                return sub_store["sub_123"]
            if method == "GET":
                sub_store["sub_123"]["status"] = "active"
                sub_store["sub_123"]["current_end"] = int(time.time()) + 30 * 86400
                return sub_store["sub_123"]
            if path.endswith("/cancel"):
                sub_store["sub_123"]["status"] = "active"
                return sub_store["sub_123"]
            return {}

        monkeypatch.setattr(billing, "razorpay", fake_rzp)

        ck = (await c.post("/api/billing/subscribe", headers=h)).json()
        assert ck["subscription_id"] == "sub_123"

        bad_sig = await c.post("/api/billing/verify", headers=h, json={
            "razorpay_payment_id": "pay_1", "razorpay_subscription_id": "sub_123", "razorpay_signature": "bad",
        })
        assert bad_sig.status_code == 400 and bad_sig.json()["detail"] == "invalid_signature"

        good_sig = hmac.new(b"sec_test", b"pay_1|sub_123", hashlib.sha256).hexdigest()
        verified = await c.post("/api/billing/verify", headers=h, json={
            "razorpay_payment_id": "pay_1", "razorpay_subscription_id": "sub_123", "razorpay_signature": good_sig,
        })
        assert verified.status_code == 200
        assert verified.json()["plan"] == "pro"
        assert verified.json()["limits"]["exports"] is True
        assert verified.json()["limits"]["analytics"] is True
        assert verified.json()["limits"]["max_applications"] is None

        # Pro unlocks 6th application, dashboard charts, and exports!
        assert (await c.post("/api/applications", headers=h, json={"company_name": "Co6", "job_role": "SWE"})).status_code == 200
        dash_pro = (await c.get("/api/dashboard/stats", headers=h)).json()
        assert dash_pro["analytics_locked"] is False
        assert len(dash_pro["status_distribution"]) >= 1
        assert (await c.get("/api/export/sheet", headers=h)).status_code == 200

        # Webhook records payment & notifies user + admins
        wh_body = json.dumps({
            "entity": "event",
            "event": "subscription.charged",
            "created_at": int(time.time()),
            "payload": {
                "subscription": {"entity": {"id": "sub_123", "status": "active", "plan_id": "plan_99", "current_end": int(time.time()) + 30 * 86400}},
                "payment": {"entity": {"id": "pay_live_1", "status": "captured", "amount": 9900, "currency": "INR"}},
            },
        }).encode()
        wh_sig = hmac.new(b"wh_test", wh_body, hashlib.sha256).hexdigest()
        wr = await c.post("/api/billing/webhook", content=wh_body, headers={"X-Razorpay-Signature": wh_sig, "X-Razorpay-Event-Id": "evt_1"})
        assert wr.status_code == 200 and wr.json()["status"] == "ok"
        assert await fake_db.payments.count_documents({"payment_id": "pay_live_1"}) == 1

        # Cancel keeps Pro until paid_until
        can = (await c.post("/api/billing/cancel", headers=h)).json()
        assert can["plan"] == "pro" and can["subscription"]["cancel_at_period_end"] is True


@pytest.mark.anyio
async def test_search_and_calendar_ics(fake_db):
    _, h = await _seed_user(fake_db, email="search@example.com", name="Searcher", pro=True)
    async with _client() as c:
        a = (await c.post("/api/applications", headers=h, json={
            "company_name": "Stripe", "job_role": "Backend Engineer", "job_location": "Bengaluru", "recruiter_name": "Ananya",
        })).json()
        tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()
        rnd = (await c.post("/api/rounds", headers=h, json={
            "application_id": a["application_id"], "round_name": "Architecture Deep Dive",
            "interviewer_name": "Vikram", "interview_date": tomorrow, "interview_time": "10:30 AM", "interview_status": "Rescheduled",
        })).json()
        q = (await c.post("/api/questions", headers=h, json={
            "round_id": rnd["round_id"], "question": "Design idempotent payments", "answer": "Use idempotency keys",
            "difficulty": "Hard", "category": "System Design", "notes": "Redis TTL 24h", "tags": ["payments", "distributed"],
        })).json()

        # Search by location/recruiter
        assert len((await c.get("/api/applications?q=Bengaluru", headers=h)).json()) == 1
        assert len((await c.get("/api/applications?q=Ananya", headers=h)).json()) == 1
        # Rounds search by interviewer & upcoming includes Rescheduled
        assert len((await c.get("/api/rounds?q=Vikram", headers=h)).json()) == 1
        assert len((await c.get("/api/rounds?upcoming=true", headers=h)).json()) == 1
        # Questions search by notes + difficulty filter + single GET
        assert len((await c.get("/api/questions?q=TTL&difficulty=Hard", headers=h)).json()) == 1
        assert len((await c.get("/api/questions?difficulty=Easy", headers=h)).json()) == 0
        assert (await c.get(f"/api/questions/{q['question_id']}", headers=h)).json()["question"] == "Design idempotent payments"
        # Calendar ICS
        ics = await c.get(f"/api/rounds/{rnd['round_id']}/calendar.ics", headers=h)
        assert ics.status_code == 200 and "BEGIN:VCALENDAR" in ics.text and "TRIGGER:-PT1H" in ics.text


@pytest.mark.anyio
async def test_notifications_reminders_features_and_admin_portal(fake_db):
    _, user_h = await _seed_user(fake_db, email="member@example.com", name="Member", pro=False)
    admin_uid, admin_h = await _seed_user(fake_db, email="admin@example.com", name="Admin", is_admin=True)

    async with _client() as c:
        # 1. Create an upcoming round 30 mins from now to trigger 1h reminder notification
        now = datetime.now(timezone.utc)
        soon = now + timedelta(minutes=30)
        app_doc = (await c.post("/api/applications", headers=user_h, json={"company_name": "Razorpay", "job_role": "SDE"})).json()
        await c.post("/api/rounds", headers=user_h, json={
            "application_id": app_doc["application_id"],
            "round_name": "System Round",
            "interview_date": soon.date().isoformat(),
            "interview_time": soon.strftime("%H:%M"),
            "interview_status": "Scheduled",
        })

        # Unread count & list include builtin feature updates + 1h interview reminder
        cnt = (await c.get("/api/notifications/unread-count?tz_offset_min=0", headers=user_h)).json()["count"]
        assert cnt >= 3
        items = (await c.get("/api/notifications?tz_offset_min=0", headers=user_h)).json()["items"]
        kinds = {i["kind"] for i in items}
        assert {"feature", "reminder"} <= kinds

        # Preferences toggle & mark read
        prefs = (await c.put("/api/notifications/prefs", headers=user_h, json={"prefs": [{"kind": "feature", "in_app": False}]})).json()
        assert any(p["kind"] == "feature" and p["in_app"] is False for p in prefs)
        await c.post("/api/notifications/read-all", headers=user_h)
        assert (await c.get("/api/notifications/unread-count?tz_offset_min=0", headers=user_h)).json()["count"] == 0

        # 2. Non-admin gets 404 on admin routes
        assert (await c.get("/api/admin/overview", headers=user_h)).status_code == 404
        assert (await c.post("/api/auth/mfa/setup", headers=user_h)).status_code == 404

        # 3. Admin without MFA gets 403 mfa_setup_required
        r_mfa = await c.get("/api/admin/overview", headers=admin_h)
        assert r_mfa.status_code == 403 and r_mfa.json()["detail"] == "mfa_setup_required"

        # Setup + enable MFA
        setup = (await c.post("/api/auth/mfa/setup", headers=admin_h)).json()
        assert setup["secret"] and setup["uri"].startswith("otpauth://totp/")
        code = mfa._code(setup["secret"], mfa.current_step())
        en = await c.post("/api/auth/mfa/enable", headers=admin_h, json={"code": code})
        assert en.status_code == 200 and en.json()["enabled"] is True and en.json()["verified"] is True

        # Replay of the same step is rejected
        assert (await c.post("/api/auth/mfa/verify", headers=admin_h, json={"code": code})).status_code == 400

        # 4. Admin overview analytics
        ov = (await c.get("/api/admin/overview?days=30", headers=admin_h)).json()
        assert ov["users_total"] == 2
        assert ov["admins"] == 1
        assert ov["applications"] == 1
        assert ov["rounds"] == 1
        assert ov["pro_users"] == 1
        assert len(ov["series"]) == 30

        # Admin users & grant Pro
        users_page = (await c.get("/api/admin/users?filter=free", headers=admin_h)).json()
        assert users_page["total"] == 1
        member_id = users_page["items"][0]["user_id"]
        assert (await c.post(f"/api/admin/users/{member_id}/pro", headers=admin_h, json={"days": 30})).status_code == 204
        detail = (await c.get(f"/api/admin/users/{member_id}", headers=admin_h)).json()
        assert detail["plan"] == "pro" and detail["plan_source"] == "admin"

        # Recent MFA check for grant_admin
        await fake_db.user_sessions.update_many(
            {"user_id": admin_uid},
            {"$set": {"mfa_at": datetime.now(timezone.utc) - timedelta(minutes=15)}},
        )
        reauth = await c.post(f"/api/admin/users/{member_id}/admin", headers=admin_h)
        assert reauth.status_code == 403 and reauth.json()["detail"] == "mfa_reauth_required"

        # Audit log recorded actions
        audit = (await c.get("/api/admin/audit", headers=admin_h)).json()
        assert any(e["action"] == "grant_pro" for e in audit)

        # Broadcast feature announcement (user had feature muted, another active user gets it)
        _, user2_h = await _seed_user(fake_db, email="member2@example.com", name="Member 2")
        ann = await c.post("/api/admin/announcements", headers=admin_h, json={
            "title": "Admin Analytics Live", "body": "Check it out", "link": "/pro",
        })
        assert ann.status_code == 201
        u2_items = (await c.get("/api/notifications?tz_offset_min=0", headers=user2_h)).json()["items"]
        assert any(i["title"] == "Admin Analytics Live" for i in u2_items)
        u1_items = (await c.get("/api/notifications?tz_offset_min=0", headers=user_h)).json()["items"]
        assert not any(i["title"] == "Admin Analytics Live" for i in u1_items)


@pytest.mark.anyio
async def test_storage_limit_sort_access_contact_and_user_lifecycle(fake_db, monkeypatch):
    u1_id, u1_h = await _seed_user(fake_db, email="alpha@example.com", name="Alpha")
    u2_id, u2_h = await _seed_user(fake_db, email="beta@example.com", name="Beta")
    admin_uid, admin_h = await _seed_user(fake_db, email="root@example.com", name="Root", is_admin=True)

    async with _client() as c:
        # 1. Storage limit (Free storage_bytes exceeded while single file fits max_file_bytes)
        app1 = (await c.post("/api/applications", headers=u1_h, json={"company_name": "Zeta", "job_role": "SWE", "applied_date": "2026-01-01"})).json()
        app2 = (await c.post("/api/applications", headers=u1_h, json={"company_name": "Acme", "job_role": "SWE", "applied_date": "2026-02-01"})).json()
        rnd = (await c.post("/api/rounds", headers=u1_h, json={"application_id": app1["application_id"], "round_name": "Screen"})).json()

        from plans import Limits
        tiny_limits = Limits(max_applications=5, max_file_bytes=200, storage_bytes=len(PNG) + 10, exports=False, analytics=False, mobile_app=False)

        async def mock_limits(_db, _user):
            return tiny_limits

        monkeypatch.setattr(server, "limits_of", mock_limits)
        monkeypatch.setattr(server, "put_object", lambda path, data, ct: {"path": path, "size": len(data)})
        up1 = await c.post("/api/attachments/upload", headers=u1_h, data={"round_id": rnd["round_id"]}, files={"file": ("p1.png", PNG, "image/png")})
        assert up1.status_code == 200
        up2 = await c.post("/api/attachments/upload", headers=u1_h, data={"round_id": rnd["round_id"]}, files={"file": ("p2.png", PNG, "image/png")})
        assert up2.status_code == 402 and up2.json()["detail"] == "storage_limit"

        # 2. Application sort & pagination
        sorted_apps = (await c.get("/api/applications?sort=applied_asc&limit=1&offset=0", headers=u1_h)).json()
        assert len(sorted_apps) == 1 and sorted_apps[0]["company_name"] == "Zeta"
        all_desc = (await c.get("/api/applications?sort=applied_desc", headers=u1_h)).json()
        assert [a["company_name"] for a in all_desc] == ["Acme", "Zeta"]

        # 3. Enable admin MFA & grant admin access + app-access approval flow
        setup = (await c.post("/api/auth/mfa/setup", headers=admin_h)).json()
        code = mfa._code(setup["secret"], mfa.current_step())
        assert (await c.post("/api/auth/mfa/enable", headers=admin_h, json={"code": code})).status_code == 200

        acc0 = (await c.get("/api/downloads/access", headers=u1_h)).json()
        assert acc0["status"] == "none"
        acc1 = (await c.post("/api/downloads/access", headers=u1_h, json={"note": "Need beta APK"})).json()
        assert acc1["status"] == "pending"

        pending = (await c.get("/api/admin/app-access?filter=pending", headers=admin_h)).json()
        assert len(pending) == 1 and pending[0]["user_id"] == u1_id
        assert (await c.post(f"/api/admin/app-access/{u1_id}/approve", headers=admin_h)).status_code == 204
        assert (await c.get("/api/downloads/access", headers=u1_h)).json()["status"] == "approved"

        # 4. Contact form + Admin messages
        assert (await c.post("/api/contact", json={
            "name": "Beta User", "email": "beta@example.com", "topic": "Billing", "message": "How do refunds work?",
        })).status_code == 202
        msgs = (await c.get("/api/admin/messages?filter=unread", headers=admin_h)).json()
        assert len(msgs) == 1 and msgs[0]["email"] == "beta@example.com"
        mid = msgs[0]["message_id"]
        assert (await c.post(f"/api/admin/messages/{mid}/read", headers=admin_h, json={"read": True})).status_code == 204
        assert len((await c.get("/api/admin/messages?filter=unread", headers=admin_h)).json()) == 0
        assert (await c.delete(f"/api/admin/messages/{mid}", headers=admin_h)).status_code == 204

        # 5. Admin disable / enable / signout / delete_user + User logout-all & self-delete
        assert (await c.post(f"/api/admin/users/{u2_id}/disable", headers=admin_h)).status_code == 204
        assert (await c.get("/api/auth/me", headers=u2_h)).status_code == 401
        assert (await c.post(f"/api/admin/users/{u2_id}/enable", headers=admin_h)).status_code == 204

        # Self logout-all revokes u1 session
        assert (await c.post("/api/auth/logout-all", headers=u1_h)).status_code == 200
        assert (await c.get("/api/auth/me", headers=u1_h)).status_code == 401

        # Fresh session for u2 deletes self after invalid confirmation check
        tok2 = secrets.token_urlsafe(16)
        now = datetime.now(timezone.utc)
        await fake_db.user_sessions.insert_one({
            "token_hash": server.hash_token(tok2), "user_id": u2_id,
            "created_at": now, "last_seen_at": now, "expires_at": now + timedelta(days=7),
        })
        u2_h2 = {"Authorization": f"Bearer {tok2}"}
        bad_del = await c.request("DELETE", "/api/auth/me", headers=u2_h2, json={"confirm": "NOPE"})
        assert bad_del.status_code == 422
        assert (await c.request("DELETE", "/api/auth/me", headers=u2_h2, json={"confirm": "DELETE"})).status_code == 204
        assert await fake_db.users.find_one({"user_id": u2_id}) is None

        # Admin delete u1 (mfa_at is recent from enable step)
        bad_adm_del = await c.request("DELETE", f"/api/admin/users/{u1_id}", headers=admin_h, json={"confirm_email": "wrong@example.com"})
        assert bad_adm_del.status_code == 422
        assert (await c.request("DELETE", f"/api/admin/users/{u1_id}", headers=admin_h, json={"confirm_email": "alpha@example.com"})).status_code == 204
        assert await fake_db.users.find_one({"user_id": u1_id}) is None


@pytest.mark.anyio
async def test_billing_edge_cases(fake_db, monkeypatch):
    _, h = await _seed_user(fake_db, email="bill@example.com", name="Bill")
    async with _client() as c:
        # Unconfigured Razorpay returns 503
        monkeypatch.delenv("HIRELOG_RAZORPAY_KEY_ID", raising=False)
        monkeypatch.delenv("HIRELOG_RAZORPAY_KEY_SECRET", raising=False)
        monkeypatch.delenv("HIRELOG_RAZORPAY_PLAN_ID", raising=False)
        monkeypatch.delenv("HIRELOG_RAZORPAY_WEBHOOK_SECRET", raising=False)
        assert (await c.post("/api/billing/subscribe", headers=h)).status_code == 503
        assert (await c.post("/api/billing/webhook", content=b"{}", headers={"X-Razorpay-Signature": "deadbeef"})).status_code == 404

        monkeypatch.setenv("HIRELOG_RAZORPAY_KEY_ID", "rzp_test")
        monkeypatch.setenv("HIRELOG_RAZORPAY_KEY_SECRET", "sec_test")
        monkeypatch.setenv("HIRELOG_RAZORPAY_PLAN_ID", "plan_99")
        monkeypatch.setenv("HIRELOG_RAZORPAY_WEBHOOK_SECRET", "wh_sec")
        bad_wh = await c.post("/api/billing/webhook", content=b"{}", headers={"X-Razorpay-Signature": "deadbeef"})
        assert bad_wh.status_code == 400 and bad_wh.json()["detail"] == "invalid_signature"
