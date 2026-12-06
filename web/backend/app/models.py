import uuid
from datetime import date, datetime, timezone
from typing import Optional

from sqlalchemy import JSON, Boolean, Date, DateTime, ForeignKey, Index, Integer, MetaData, String, Text, TypeDecorator, false
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class UTCDateTime(TypeDecorator):
    """Timezone-aware UTC datetimes on every backend (SQLite stores them naive)."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime")
        value = value.astimezone(timezone.utc)
        return value.replace(tzinfo=None) if dialect.name == "sqlite" else value

    def process_result_value(self, value, dialect):
        if value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(column_0_label)s",
            "uq": "uq_%(table_name)s_%(column_0_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )


class User(Base):
    __tablename__ = "users"

    user_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("usr"))
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(200))
    password_hash: Mapped[Optional[str]] = mapped_column(String(255))
    google_sub: Mapped[Optional[str]] = mapped_column(String(255), unique=True)
    profile_image: Mapped[Optional[str]] = mapped_column(String(1000))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    # Granted only from the server CLI (python -m app.cli) or by another admin; never self-service.
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    disabled_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)
    last_login_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)
    last_active_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime, index=True)
    # Authenticator-app (TOTP) secret, base32. Required before an admin can use the admin API.
    totp_secret: Mapped[Optional[str]] = mapped_column(String(64))
    totp_pending_secret: Mapped[Optional[str]] = mapped_column(String(64))
    # Last accepted 30-second time step, so a code can't be replayed within its window.
    totp_last_step: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    @property
    def has_password(self) -> bool:
        return self.password_hash is not None

    @property
    def mfa_enabled(self) -> bool:
        return self.totp_secret is not None

    @property
    def is_disabled(self) -> bool:
        return self.disabled_at is not None


class UserActivityDay(Base):
    """One row per user per UTC day with any authenticated activity. Powers DAU/WAU/MAU without tracking requests."""

    __tablename__ = "user_activity_days"

    user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True, index=True)


class UserSession(Base):
    __tablename__ = "user_sessions"

    session_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("ses"))
    # Only a SHA-256 of the cookie value is stored, so a leaked database can't be replayed as sessions.
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    csrf_token: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"), index=True)
    user_agent: Mapped[str] = mapped_column(String(300), default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
    # When this session last passed an authenticator-app check.
    mfa_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)

    user: Mapped[User] = relationship(lazy="joined", innerjoin=True)


class Application(Base):
    __tablename__ = "applications"
    __table_args__ = (Index("ix_applications_user_applied", "user_id", "applied_date"),)

    application_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("app"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"))
    company_name: Mapped[str] = mapped_column(String(200))
    company_website: Mapped[str] = mapped_column(String(500), default="")
    job_role: Mapped[str] = mapped_column(String(200))
    job_description: Mapped[str] = mapped_column(Text, default="")
    job_location: Mapped[str] = mapped_column(String(200), default="")
    job_type: Mapped[str] = mapped_column(String(40), default="Full-time")
    employment_type: Mapped[str] = mapped_column(String(200), default="")
    applied_date: Mapped[date] = mapped_column(Date)
    job_source: Mapped[str] = mapped_column(String(40), default="Other")
    recruiter_name: Mapped[str] = mapped_column(String(200), default="")
    recruiter_email: Mapped[str] = mapped_column(String(320), default="")
    recruiter_phone: Mapped[str] = mapped_column(String(40), default="")
    expected_ctc: Mapped[str] = mapped_column(String(200), default="")
    offered_ctc: Mapped[str] = mapped_column(String(200), default="")
    notice_period: Mapped[str] = mapped_column(String(200), default="")
    application_status: Mapped[str] = mapped_column(String(40), default="Applied")
    offer_date: Mapped[Optional[date]] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class InterviewRound(Base):
    __tablename__ = "interview_rounds"
    __table_args__ = (
        Index("ix_rounds_user_date", "user_id", "interview_date"),
        Index("ix_rounds_app_number", "application_id", "round_number"),
    )

    round_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("rnd"))
    application_id: Mapped[str] = mapped_column(ForeignKey("applications.application_id", ondelete="CASCADE"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"))
    round_number: Mapped[int] = mapped_column(Integer, default=1)
    round_name: Mapped[str] = mapped_column(String(200))
    interview_types: Mapped[list] = mapped_column(JSON, default=list)
    interview_date: Mapped[Optional[date]] = mapped_column(Date)
    interview_time: Mapped[str] = mapped_column(String(20), default="")
    duration: Mapped[str] = mapped_column(String(40), default="")
    interviewer_name: Mapped[str] = mapped_column(String(200), default="")
    interviewer_designation: Mapped[str] = mapped_column(String(200), default="")
    interviewer_email: Mapped[str] = mapped_column(String(320), default="")
    interview_platform: Mapped[str] = mapped_column(String(40), default="Google Meet")
    meeting_link: Mapped[str] = mapped_column(String(1000), default="")
    interview_status: Mapped[str] = mapped_column(String(40), default="Scheduled")
    interview_result: Mapped[str] = mapped_column(String(40), default="Pending")
    feedback: Mapped[str] = mapped_column(Text, default="")
    difficulty: Mapped[str] = mapped_column(String(20), default="Medium")
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)

    application: Mapped[Application] = relationship(lazy="joined", innerjoin=True)

    @property
    def company_name(self) -> str:
        return self.application.company_name

    @property
    def job_role(self) -> str:
        return self.application.job_role

    @property
    def interview_type(self) -> str:
        return " + ".join(self.interview_types or []) or "Other"


class Question(Base):
    __tablename__ = "interview_questions"
    __table_args__ = (
        Index("ix_questions_user_round", "user_id", "round_id"),
        Index("ix_questions_user_category", "user_id", "category"),
    )

    question_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("qst"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"))
    round_id: Mapped[Optional[str]] = mapped_column(ForeignKey("interview_rounds.round_id", ondelete="CASCADE"), index=True)
    application_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("applications.application_id", ondelete="CASCADE"), index=True
    )
    question: Mapped[str] = mapped_column(Text)
    answer: Mapped[str] = mapped_column(Text, default="")
    category: Mapped[str] = mapped_column(String(60), default="Other")
    difficulty: Mapped[str] = mapped_column(String(20), default="Medium")
    tags: Mapped[list] = mapped_column(JSON, default=list)
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class Attachment(Base):
    __tablename__ = "attachments"
    __table_args__ = (Index("ix_attachments_user_round", "user_id", "round_id"),)

    attachment_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("att"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"))
    application_id: Mapped[str] = mapped_column(ForeignKey("applications.application_id", ondelete="CASCADE"), index=True)
    round_id: Mapped[str] = mapped_column(ForeignKey("interview_rounds.round_id", ondelete="CASCADE"), index=True)
    file_name: Mapped[str] = mapped_column(String(255))
    file_type: Mapped[str] = mapped_column(String(120))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    storage_key: Mapped[str] = mapped_column(String(200))
    uploaded_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ContactMessage(Base):
    __tablename__ = "contact_messages"

    message_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("msg"))
    name: Mapped[str] = mapped_column(String(200))
    email: Mapped[str] = mapped_column(String(320))
    topic: Mapped[str] = mapped_column(String(40))
    message: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    read_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)


APP_ACCESS_STATUSES = ("pending", "approved", "rejected")


class AppAccess(Base):
    """Admin approval for downloading the mobile app. One row per user; re-requesting resets it to pending."""

    __tablename__ = "app_access"

    user_id: Mapped[str] = mapped_column(String(40), ForeignKey("users.user_id", ondelete="CASCADE"), primary_key=True)
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    note: Mapped[str] = mapped_column(String(500), default="")
    requested_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime, index=True)
    decided_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)
    decided_by: Mapped[str] = mapped_column(String(320), default="")


class DownloadEvent(Base):
    """A started app download by a signed-in user. No IP or user agent is kept."""

    __tablename__ = "download_events"

    event_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("dl"))
    user_id: Mapped[Optional[str]] = mapped_column(String(40), ForeignKey("users.user_id", ondelete="SET NULL"), index=True)
    platform: Mapped[str] = mapped_column(String(20))
    version: Mapped[str] = mapped_column(String(40), default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class Subscription(Base):
    """A user's Pro plan. No row means Free.

    Pro comes either from a paid Razorpay subscription (paid_until is the end of the paid period) or from a
    complimentary grant (comp_reason set; comp_until empty means no end date).
    """

    __tablename__ = "subscriptions"

    user_id: Mapped[str] = mapped_column(String(40), ForeignKey("users.user_id", ondelete="CASCADE"), primary_key=True)
    razorpay_subscription_id: Mapped[Optional[str]] = mapped_column(String(64), unique=True)
    status: Mapped[str] = mapped_column(String(20), default="none")
    paid_until: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)
    cancel_at_period_end: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    comp_reason: Mapped[str] = mapped_column(String(40), default="")
    comp_until: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)
    # Creation time of the newest webhook applied, so a late-delivered older event can't roll the state back.
    last_event_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class Payment(Base):
    """A captured subscription charge, as reported by a verified Razorpay webhook. Amounts are in paise."""

    __tablename__ = "payments"

    payment_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[Optional[str]] = mapped_column(String(40), ForeignKey("users.user_id", ondelete="SET NULL"), index=True)
    razorpay_subscription_id: Mapped[str] = mapped_column(String(64), default="")
    amount: Mapped[int] = mapped_column(Integer)
    currency: Mapped[str] = mapped_column(String(3), default="INR")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class BillingEvent(Base):
    """Razorpay webhook event ids already processed, so retried deliveries are applied once."""

    __tablename__ = "billing_events"

    event_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    event: Mapped[str] = mapped_column(String(60))
    received_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Notification(Base):
    """An in-app notification for one recipient. Admin events are fanned out as one row per admin."""

    __tablename__ = "notifications"
    __table_args__ = (Index("ix_notifications_user_created", "user_id", "created_at"),)

    notification_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("ntf"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(30))
    # Shown only to admin sessions that passed two-step sign-in; these rows carry other users' details.
    admin_only: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    title: Mapped[str] = mapped_column(String(120))
    body: Mapped[str] = mapped_column(String(500), default="")
    link: Mapped[str] = mapped_column(String(200), default="")
    # Similar events close together are merged into one row ("3 app downloads").
    count: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    read_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime)


class NotificationPref(Base):
    """A user's choice for one kind of notification. No row means the default (on)."""

    __tablename__ = "notification_prefs"

    user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"), primary_key=True)
    kind: Mapped[str] = mapped_column(String(30), primary_key=True)
    in_app: Mapped[bool] = mapped_column(Boolean, default=True)


class AdminAuditLog(Base):
    """Append-only record of admin actions. Emails are copied so entries survive user deletion."""

    __tablename__ = "admin_audit_log"

    entry_id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("aud"))
    admin_id: Mapped[Optional[str]] = mapped_column(String(40))
    admin_email: Mapped[str] = mapped_column(String(320))
    action: Mapped[str] = mapped_column(String(40))
    target_user_id: Mapped[Optional[str]] = mapped_column(String(40))
    target_email: Mapped[str] = mapped_column(String(320), default="")
    detail: Mapped[str] = mapped_column(String(500), default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
