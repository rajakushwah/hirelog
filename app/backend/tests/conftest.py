"""Shared test setup: a random session token per run, seeded for the test user and removed afterwards.

Never commit a fixed token: the tests run against a real deployment, so a constant token would be a working
credential for anyone who reads the repository.
"""
import hashlib
import os
import secrets
from datetime import datetime, timedelta, timezone

import pytest
from dotenv import load_dotenv
from pymongo import MongoClient

load_dotenv("/app/backend/.env")
load_dotenv("/app/frontend/.env")

TEST_USER_ID = "usr_testuser0001"
TEST_EMAIL = "test.user@example.com"
os.environ.setdefault("HIRELOG_TEST_TOKEN", secrets.token_urlsafe(32))


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def seed_session(db, user_id: str, token: str, ttl: timedelta = timedelta(hours=2)) -> None:
    now = datetime.now(timezone.utc)
    db.user_sessions.insert_one({"token_hash": token_hash(token), "user_id": user_id, "created_at": now, "expires_at": now + ttl})


@pytest.fixture(scope="session", autouse=True)
def _test_session():
    client = MongoClient(os.environ["MONGO_URL"])
    db = client[os.environ["DB_NAME"]]
    db.users.update_one(
        {"user_id": TEST_USER_ID},
        {"$setOnInsert": {"user_id": TEST_USER_ID, "email": TEST_EMAIL, "name": "Test User", "created_at": datetime.now(timezone.utc)}},
        upsert=True,
    )
    db.subscriptions.update_one(
        {"user_id": TEST_USER_ID},
        {"$set": {"user_id": TEST_USER_ID, "comp_reason": "test", "comp_until": None}},
        upsert=True,
    )
    token = os.environ["HIRELOG_TEST_TOKEN"]
    seed_session(db, TEST_USER_ID, token)
    yield
    db.user_sessions.delete_one({"token_hash": token_hash(token)})
    client.close()
