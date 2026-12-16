from datetime import timedelta

import pytest
from sqlalchemy import select

from app.db import get_sessionmaker
from app.models import Notification, User, utcnow
from app.notifications import notify_admins, prune

from .conftest import make_admin, make_client, signup


@pytest.fixture
async def admin():
    async with make_client() as c:
        me = await signup(c, "Admin")
        await make_admin(c, me["email"])
        c.me = me
        yield c


@pytest.fixture
async def member():
    async with make_client() as c:
        c.me = await signup(c, "Member")
        yield c


async def _items(c, **params) -> list[dict]:
    r = await c.get("/api/notifications", params=params)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def _find(c, needle: str) -> list[dict]:
    return [n for n in await _items(c) if needle in n["body"] or needle in n["title"]]


async def test_signup_notifies_admins(admin):
    before = (await admin.get("/api/notifications/unread-count")).json()["count"]
    async with make_client() as c:
        newbie = await signup(c, "Newbie")
    hits = await _find(admin, newbie["email"])
    assert len(hits) == 1
    assert hits[0]["kind"] == "signup" and hits[0]["link"] == f"/admin/users/{newbie['user_id']}"
    assert (await admin.get("/api/notifications/unread-count")).json()["count"] == before + 1


async def test_regular_users_never_see_admin_notifications(admin, member):
    async with make_client() as c:
        newbie = await signup(c)
    assert await _find(member, newbie["email"]) == []
    assert (await member.get("/api/notifications/unread-count")).json()["count"] == 0


async def test_admin_notifications_need_two_step_sign_in(admin):
    async with make_client() as c:
        newbie = await signup(c)
    async with make_client() as unverified:
        r = await unverified.post("/api/auth/login", json={"email": admin.me["email"], "password": admin.me["password"]})
        assert r.status_code == 200
        assert await _find(unverified, newbie["email"]) == []
        ntf = (await _find(admin, newbie["email"]))[0]
        assert (await unverified.post(f"/api/notifications/{ntf['notification_id']}/read")).status_code == 404


async def test_cannot_read_someone_elses_notification(admin, member):
    async with make_client() as c:
        newbie = await signup(c)
    ntf = (await _find(admin, newbie["email"]))[0]
    assert (await member.post(f"/api/notifications/{ntf['notification_id']}/read")).status_code == 404
    assert (await _find(admin, newbie["email"]))[0]["read_at"] is None


async def test_access_request_and_decision(admin, member):
    await member.post("/api/downloads/access", json={"note": "Pixel 8"})
    hits = [n for n in await _items(admin) if n["kind"] == "access_request" and member.me["email"] in n["body"]]
    assert hits and hits[0]["link"] == "/admin/app-access"

    assert (await admin.post(f"/api/admin/app-access/{member.me['user_id']}/approve")).status_code == 204
    mine = await _items(member)
    assert mine[0]["kind"] == "access_decision" and mine[0]["title"] == "Android app access approved"
    assert mine[0]["link"] == "/get-app"

    assert (await admin.post(f"/api/admin/app-access/{member.me['user_id']}/reject")).status_code == 204
    assert (await _items(member))[0]["title"] == "Android app access removed"


async def test_contact_message_notifies_admins(admin, anon):
    r = await anon.post("/api/contact", json={"name": "Visitor", "email": "visitor@example.com", "topic": "Support",
                                              "message": "Hello there, I need some help with my account."})
    assert r.status_code == 202
    hits = [n for n in await _items(admin) if n["kind"] == "contact"]
    assert hits and "visitor@example.com" in hits[0]["body"] and hits[0]["link"] == "/admin/messages"


async def test_similar_events_are_merged(admin):
    async with get_sessionmaker()() as db:
        for i in range(3):
            await notify_admins(db, "apk_download", "Android app downloaded", f"user{i}", f"/admin/users/u{i}",
                                merged_title=lambda n: f"{n} Android app downloads")
        await db.commit()
    hits = [n for n in await _items(admin) if n["kind"] == "apk_download"]
    assert hits[0]["count"] >= 3 and hits[0]["title"].endswith("Android app downloads")
    assert hits[0]["body"] == "user2" and hits[0]["link"] == "/admin/users/u2"


async def test_read_one_and_read_all(admin):
    for _ in range(2):
        async with make_client() as c:
            await signup(c)
    items = await _items(admin)
    assert (await admin.post(f"/api/notifications/{items[0]['notification_id']}/read")).status_code == 204
    assert (await _items(admin))[0]["read_at"] is not None
    assert (await admin.post("/api/notifications/read-all")).status_code == 204
    assert (await admin.get("/api/notifications/unread-count")).json()["count"] == 0


async def test_paging(member):
    async with get_sessionmaker()() as db:
        now = utcnow()
        for i in range(31):
            db.add(Notification(user_id=member.me["user_id"], kind="billing", title=f"n{i}", created_at=now - timedelta(seconds=i)))
        await db.commit()
    r = (await member.get("/api/notifications")).json()
    assert len(r["items"]) == 30 and r["has_more"] is True
    older = await _items(member, before=r["items"][-1]["created_at"])
    assert older and all(o["created_at"] < r["items"][-1]["created_at"] for o in older)
    naive_before = r["items"][-1]["created_at"].replace("Z", "").split("+")[0]
    older_naive = await _items(member, before=naive_before)
    assert [o["notification_id"] for o in older_naive] == [o["notification_id"] for o in older]


async def test_preferences(admin, member):
    kinds = {p["kind"]: p for p in (await member.get("/api/notifications/prefs")).json()}
    assert set(kinds) == {"access_decision", "billing"}
    r = await member.put("/api/notifications/prefs", json={"prefs": [{"kind": "signup", "in_app": False}]})
    assert r.status_code == 422

    prefs = {p["kind"]: p for p in (await admin.get("/api/notifications/prefs")).json()}
    assert prefs["security"]["locked"] is True and prefs["signup"]["in_app"] is True
    r = await admin.put("/api/notifications/prefs", json={"prefs": [{"kind": "signup", "in_app": False},
                                                                     {"kind": "security", "in_app": False}]})
    prefs = {p["kind"]: p for p in r.json()}
    assert prefs["signup"]["in_app"] is False and prefs["security"]["in_app"] is True

    async with make_client() as c:
        newbie = await signup(c)
    assert await _find(admin, newbie["email"]) == []


async def test_security_events_and_revoked_admin_loses_admin_notifications(admin, member):
    assert (await admin.post(f"/api/admin/users/{member.me['user_id']}/admin")).status_code == 204
    hits = [n for n in await _items(admin) if n["kind"] == "security" and member.me["email"] in n["body"]]
    assert hits and hits[0]["title"] == "Admin access granted"

    assert (await admin.delete(f"/api/admin/users/{member.me['user_id']}/admin")).status_code == 204
    async with get_sessionmaker()() as db:
        left = await db.scalar(select(Notification).where(Notification.user_id == member.me["user_id"],
                                                          Notification.admin_only.is_(True)))
    assert left is None


async def test_grant_pro_notifies_user(admin, member):
    assert (await admin.post(f"/api/admin/users/{member.me['user_id']}/pro", json={"days": 30})).status_code == 204
    mine = await _items(member)
    assert mine[0]["kind"] == "billing" and "30 days" in mine[0]["body"] and mine[0]["link"] == "/pro"


async def test_links_must_stay_in_app():
    async with get_sessionmaker()() as db:
        for bad in ("https://evil.example", "//evil.example", "/\\evil.example"):
            with pytest.raises(ValueError):
                await notify_admins(db, "signup", "x", "y", bad)
        await db.rollback()


async def test_old_notifications_are_pruned(member):
    async with get_sessionmaker()() as db:
        uid = (await db.scalar(select(User).where(User.email == member.me["email"]))).user_id
        db.add(Notification(user_id=uid, kind="billing", title="old", created_at=utcnow() - timedelta(days=91)))
        db.add(Notification(user_id=uid, kind="billing", title="new"))
        await db.commit()
        await prune(db)
    titles = [n["title"] for n in await _items(member)]
    assert "new" in titles and "old" not in titles
