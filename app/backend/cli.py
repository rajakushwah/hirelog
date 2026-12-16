"""Server-side admin management CLI for the mobile MongoDB backend.

Run from app/backend:
    python -m cli make-admin you@example.com
    python -m cli remove-admin someone@example.com
    python -m cli list-admins
    python -m cli reset-mfa admin@example.com
    python -m cli grant-pro someone@example.com --days 30
"""

import argparse
import asyncio
import os
import sys
from datetime import timedelta
from pathlib import Path

import certifi
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient

from notifications import drop_admin_notifications, notify_admins, notify_user
from security import new_id, utcnow

load_dotenv(Path(__file__).parent / ".env")


async def _run(args) -> int:
    mongo_url = os.environ["MONGO_URL"]
    mongo_kwargs: dict = {
        "serverSelectionTimeoutMS": 10000,
        "connectTimeoutMS": 10000,
        "socketTimeoutMS": 20000,
        "retryWrites": True,
        "retryReads": True,
    }
    if mongo_url.startswith("mongodb+srv://") or "tls=true" in mongo_url.lower() or "ssl=true" in mongo_url.lower():
        mongo_kwargs["tlsCAFile"] = certifi.where()
    client = AsyncIOMotorClient(mongo_url, **mongo_kwargs)
    db = client[os.environ["DB_NAME"]]
    try:
        if args.cmd == "list-admins":
            admins = await db.users.find({"is_admin": True}, {"_id": 0, "email": 1, "name": 1}).sort("email", 1).to_list(500)
            print("\n".join(f"{u['email']}  ({u.get('name', '')})" for u in admins) or "No admins yet.")
            return 0

        email = args.email.strip().lower()
        user = await db.users.find_one({"email": email}, {"_id": 0})
        if not user:
            print(f"No account with email {email!r}. Sign in on the mobile app first.", file=sys.stderr)
            return 1

        if args.cmd in ("make-admin", "remove-admin"):
            val = args.cmd == "make-admin"
            if val and user.get("disabled_at"):
                print("That account is disabled. Enable it first.", file=sys.stderr)
                return 1
            await db.users.update_one({"user_id": user["user_id"]}, {"$set": {"is_admin": val}})
            if not val:
                await db.users.update_one(
                    {"user_id": user["user_id"]},
                    {"$set": {"totp_secret": None, "totp_pending_secret": None}},
                )
                await drop_admin_notifications(db, user["user_id"])
            await db.admin_audit_log.insert_one({
                "entry_id": new_id("aud"),
                "admin_id": None,
                "admin_email": "server-cli",
                "action": "grant_admin" if val else "revoke_admin",
                "target_user_id": user["user_id"],
                "target_email": user["email"],
                "detail": "via command line",
                "created_at": utcnow(),
            })
            await notify_admins(
                db,
                "security",
                "Admin access granted" if val else "Admin access removed",
                f"{user['email']}, from the server command line",
                "/admin/audit",
            )
            print(f"{user['email']} is {'now an admin' if val else 'no longer an admin'}.")
            return 0

        if args.cmd == "reset-mfa":
            await db.users.update_one(
                {"user_id": user["user_id"]},
                {"$set": {"totp_secret": None, "totp_pending_secret": None, "totp_last_step": 0}},
            )
            await db.user_sessions.delete_many({"user_id": user["user_id"]})
            await db.admin_audit_log.insert_one({
                "entry_id": new_id("aud"),
                "admin_id": None,
                "admin_email": "server-cli",
                "action": "reset_mfa",
                "target_user_id": user["user_id"],
                "target_email": user["email"],
                "detail": "via command line",
                "created_at": utcnow(),
            })
            await notify_admins(
                db,
                "security",
                "Two-step sign-in reset",
                f"{user['email']}, from the server command line",
                "/admin/audit",
            )
            print(f"Two-step sign-in reset for {user['email']}.")
            return 0

        if args.cmd == "grant-pro":
            now = utcnow()
            until = now + timedelta(days=args.days) if args.days else None
            await db.subscriptions.update_one(
                {"user_id": user["user_id"]},
                {
                    "$set": {"user_id": user["user_id"], "comp_reason": "admin", "comp_until": until, "updated_at": now},
                    "$setOnInsert": {"status": "none", "cancel_at_period_end": False, "created_at": now},
                },
                upsert=True,
            )
            await notify_user(
                db,
                user["user_id"],
                "billing",
                "You've been given Pro",
                f"Pro is free for you for {args.days} days." if args.days else "Pro is free for you, with no end date.",
                "/pro",
            )
            print(f"Granted Pro to {user['email']}.")
            return 0
    finally:
        client.close()
    return 1


def main() -> int:
    p = argparse.ArgumentParser(prog="python -m cli", description="HireLog mobile backend admin CLI")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("make-admin", "remove-admin", "reset-mfa"):
        sub.add_parser(name).add_argument("email")
    gp = sub.add_parser("grant-pro")
    gp.add_argument("email")
    gp.add_argument("--days", type=int, default=None)
    sub.add_parser("list-admins")
    return asyncio.run(_run(p.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
