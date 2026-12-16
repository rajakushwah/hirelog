"""Shared security, datetime, and rate-limiting helpers for the mobile API."""

import os
import re
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Optional

from fastapi import HTTPException


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def aware(dt: Optional[datetime]) -> Optional[datetime]:
    """Attach UTC to naive datetimes returned by Motor/PyMongo."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def env_str(name: str, default: str = "") -> str:
    """Read HIRELOG_<NAME> first, falling back to <NAME>."""
    return (os.environ.get(f"HIRELOG_{name}") or os.environ.get(name) or default).strip()


def env_int(name: str, default: int) -> int:
    raw = env_str(name)
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def regex_query(q: str) -> dict:
    return {"$regex": re.escape(q.strip()), "$options": "i"}


class RateLimiter:
    """In-memory sliding-window rate limiter keyed by user/endpoint."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = {}

    def allow(self, key: str, limit: int, window_s: float) -> bool:
        now = time.monotonic()
        q = self._hits.setdefault(key, deque())
        while q and now - q[0] > window_s:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        return True

    def reset(self) -> None:
        self._hits.clear()


limiter = RateLimiter()


def throttle(key: str, limit: int, window_s: float) -> None:
    if not limiter.allow(key, limit, window_s):
        raise HTTPException(status_code=429, detail="too_many_requests")
