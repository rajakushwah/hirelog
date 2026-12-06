"""Server-side admin management. Run from web/backend:

    .venv/bin/python -m app.cli make-admin you@example.com
    .venv/bin/python -m app.cli remove-admin someone@example.com
    .venv/bin/python -m app.cli list-admins
    .venv/bin/python -m app.cli reset-mfa admin@example.com   # lost authenticator: they set it up again
    .venv/bin/python -m app.cli backup /data/backups   # SQLite snapshot + uploads tarball
"""

import argparse
import asyncio
import logging
import sys
from pathlib import Path

from sqlalchemy import delete, select

from .db import dispose_engine, get_sessionmaker
from .main import run_migrations
from .models import AdminAuditLog, User, UserSession
from .notifications import drop_admin_notifications, notify_admins


async def _set_admin(email: str, value: bool) -> int:
    async with get_sessionmaker()() as db:
        user = await db.scalar(select(User).where(User.email == email.strip().lower()))
        if user is None:
            print(f"No account with email {email!r}. Sign up on the website first.", file=sys.stderr)
            return 1
        if value and user.is_disabled:
            print("That account is disabled. Enable it first.", file=sys.stderr)
            return 1
        user.is_admin = value
        if not value:
            await drop_admin_notifications(db, user.user_id)
        db.add(AdminAuditLog(admin_id=None, admin_email="server-cli", action="grant_admin" if value else "revoke_admin",
                             target_user_id=user.user_id, target_email=user.email, detail="via command line"))
        await db.flush()
        await notify_admins(db, "security", "Admin access granted" if value else "Admin access removed",
                            f"{user.email}, from the server command line", "/admin/audit")
        await db.commit()
        print(f"{user.email} is {'now an admin' if value else 'no longer an admin'}.")
        return 0


async def _reset_mfa(email: str) -> int:
    async with get_sessionmaker()() as db:
        user = await db.scalar(select(User).where(User.email == email.strip().lower()))
        if user is None:
            print(f"No account with email {email!r}.", file=sys.stderr)
            return 1
        user.totp_secret = user.totp_pending_secret = None
        user.totp_last_step = 0
        await db.execute(delete(UserSession).where(UserSession.user_id == user.user_id))
        db.add(AdminAuditLog(admin_id=None, admin_email="server-cli", action="reset_mfa",
                             target_user_id=user.user_id, target_email=user.email, detail="via command line"))
        await notify_admins(db, "security", "Two-step sign-in reset", f"{user.email}, from the server command line", "/admin/audit")
        await db.commit()
        print(f"Two-step sign-in reset for {user.email}. They set it up again on their next visit to the admin portal.")
        return 0


async def _list() -> int:
    async with get_sessionmaker()() as db:
        admins = list(await db.scalars(select(User).where(User.is_admin.is_(True)).order_by(User.email)))
        print("\n".join(f"{u.email}  ({u.name})" for u in admins) or "No admins yet.")
        return 0


def _backup(dest: Path) -> int:
    from .backup import make_backup

    try:
        db_out, up_out = make_backup(dest)
    except ValueError as e:
        print(str(e), file=sys.stderr)
        return 1
    print(f"Wrote {db_out} and {up_out}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(prog="python -m app.cli", description="HireLog admin management")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("make-admin", "remove-admin", "reset-mfa"):
        sub.add_parser(name).add_argument("email")
    sub.add_parser("list-admins")
    sub.add_parser("backup").add_argument("dest", type=Path)
    args = p.parse_args()

    async def run() -> int:
        try:
            if args.cmd == "backup":
                return _backup(args.dest)
            if args.cmd == "list-admins":
                return await _list()
            if args.cmd == "reset-mfa":
                return await _reset_mfa(args.email)
            return await _set_admin(args.email, args.cmd == "make-admin")
        finally:
            await dispose_engine()

    logging.getLogger("alembic").setLevel(logging.WARNING)
    run_migrations()
    return asyncio.run(run())


if __name__ == "__main__":
    raise SystemExit(main())
