"""Authenticator-app sign-in check for admins. Regular accounts don't use it."""
import logging

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete

from .. import mfa
from ..deps import DB, CurrentSession
from ..models import AdminAuditLog, UserSession, utcnow
from ..notifications import notify_admins
from ..schemas import In
from ..security import limiter

log = logging.getLogger("hirelog.mfa")
router = APIRouter(prefix="/auth/mfa", tags=["auth"])


class MfaOut(BaseModel):
    required: bool
    enabled: bool
    verified: bool


class MfaSetupOut(BaseModel):
    secret: str
    uri: str
    qr: str


class CodeIn(In):
    code: str = Field(..., min_length=6, max_length=12)


def _state(sess) -> MfaOut:
    return MfaOut(required=sess.user.is_admin, enabled=sess.user.mfa_enabled, verified=sess.mfa_at is not None)


def _require_admin(sess) -> None:
    if not sess.user.is_admin:
        raise HTTPException(status_code=404, detail="not_found")


def _throttle(sess) -> None:
    # 5 guesses per 5 minutes per account: a 6-digit code would take years to brute-force.
    if not limiter.allow(f"mfa:{sess.user_id}", 5, 300):
        raise HTTPException(status_code=429, detail="too_many_requests")


@router.get("", response_model=MfaOut)
async def mfa_state(sess: CurrentSession) -> MfaOut:
    return _state(sess)


@router.post("/setup", response_model=MfaSetupOut)
async def mfa_setup(sess: CurrentSession, db: DB) -> MfaSetupOut:
    _require_admin(sess)
    user = sess.user
    if user.mfa_enabled:
        raise HTTPException(status_code=409, detail="mfa_already_enabled")
    user.totp_pending_secret = mfa.new_secret()
    await db.commit()
    uri = mfa.provisioning_uri(user.totp_pending_secret, user.email)
    return MfaSetupOut(secret=user.totp_pending_secret, uri=uri, qr=mfa.qr_svg_data_uri(uri))


@router.post("/enable", response_model=MfaOut)
async def mfa_enable(body: CodeIn, sess: CurrentSession, db: DB) -> MfaOut:
    _require_admin(sess)
    _throttle(sess)
    user = sess.user
    if user.mfa_enabled:
        raise HTTPException(status_code=409, detail="mfa_already_enabled")
    if not user.totp_pending_secret:
        raise HTTPException(status_code=409, detail="mfa_setup_first")
    step = mfa.verify(user.totp_pending_secret, body.code, 0)
    if step is None:
        raise HTTPException(status_code=400, detail="invalid_code")
    user.totp_secret, user.totp_pending_secret, user.totp_last_step = user.totp_pending_secret, None, step
    sess.mfa_at = utcnow()
    # Any other session was opened with the password alone; end them.
    await db.execute(delete(UserSession).where(UserSession.user_id == user.user_id, UserSession.session_id != sess.session_id))
    db.add(AdminAuditLog(admin_id=user.user_id, admin_email=user.email, action="enable_mfa",
                         target_user_id=user.user_id, target_email=user.email))
    await notify_admins(db, "security", "Two-step sign-in turned on", user.email, "/admin/audit")
    await db.commit()
    log.info("mfa.enabled user=%s", user.user_id)
    return _state(sess)


@router.post("/verify", response_model=MfaOut)
async def mfa_verify(body: CodeIn, sess: CurrentSession, db: DB) -> MfaOut:
    user = sess.user
    if not user.mfa_enabled:
        raise HTTPException(status_code=409, detail="mfa_not_enabled")
    _throttle(sess)
    step = mfa.verify(user.totp_secret, body.code, user.totp_last_step)
    if step is None:
        log.info("mfa.failed user=%s", user.user_id)
        raise HTTPException(status_code=400, detail="invalid_code")
    user.totp_last_step = step
    sess.mfa_at = utcnow()
    await db.commit()
    return _state(sess)
