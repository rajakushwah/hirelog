# Security hardening (December 2026 review)

**Status:** Built, not yet committed
**Scope:** web app (`web/`) and legacy Expo backend (`app/backend/`)

The full review with all 18 findings is kept outside the repository (`security_report/sec_review_hirelog_2026-12-06_10-28-15.md` in the workspace). This doc records the design decisions behind each fix.

## Web app

### Google sign-in can't take over an existing account
Someone could register with another person's email and a password, then wait for the real owner to sign in with Google. Now, when Google signs in to an existing account that has a password, the password is removed and every session of that account is ended (`auth.google_link_cleared_password` in the logs). Trade-off: a user who registered with a password and later uses Google loses password sign-in.

### Client IP only from the trusted proxy
Rate limits and logs used the left-most `X-Forwarded-For` value, which a client can forge. New setting `HIRELOG_TRUSTED_PROXY_HOPS` (1 on Railway, set in the Dockerfile): the client IP is the entry that many hops from the right. With 0, the socket address is used. Check after deploying that `ip=` values in `auth.login_failed` logs are real client IPs.

### Admin two-step sign-in
See [admin-two-step-sign-in/design.md](../admin-two-step-sign-in/design.md).

### PDF export can't exhaust memory
- At most 150 MB of attachments are embedded in one PDF; the rest are listed as "Not included, the report reached its size limit".
- At most 2 PDF exports run at once on the server, and one per user (429 `export_in_progress`).

### Razorpay webhook edge cases
Missing event ids rejected, other plans ignored, stale events can't roll back state, one subscribe request at a time per user. See [subscriptions/design.md](../subscriptions/design.md#webhook).

### Contact inbox
The `mailto:` link in the admin inbox is built with `encodeURIComponent`.

## Legacy backend (`app/backend/server.py`)

The published APK still uses this backend, so every change keeps it working.

| Change | Design |
|---|---|
| No test token in the repo | Tests generate `HIRELOG_TEST_TOKEN` per run in `tests/conftest.py`; `app/test_reports` deleted and git-ignored |
| Our own session tokens | HireLog creates a random token (`secrets.token_urlsafe(32)`) instead of reusing the one from Emergent auth |
| Hashed tokens | Only SHA-256 hashes are stored; old raw tokens are upgraded on first use; partial unique indexes allow both during the transition |
| Safe uploads | 25 MB cap while reading, type from content with an allow-list (415 otherwise), extension from the detected type, server-built storage path, cleaned file name, generic `upload_failed` error, 60 uploads per 5 minutes per user |
| Safe downloads | Only image, video and PDF render in the browser; everything else downloads as `application/octet-stream`; `nosniff`, sandboxed CSP, `no-store`, `no-referrer`, encoded file name |
| CORS | `allow_credentials=False` (auth is a bearer header, never a cookie) |
| Dependencies | FastAPI 0.162.4, Starlette 1.10.0 (startup moved to a lifespan handler), uvicorn 0.54.0, pymongo 4.18.3, filelock 4.3.0, dnspython 2.9.2 |

## Accepted risks

- Legacy `?token=` in download URLs still works because the published APK uses it.
- `python-jose` and `ecdsa` in the legacy requirements have advisories with no fix; nothing imports them directly.
- Registration still returns 409 for an existing email; fixing it needs email delivery (see [notifications](../notifications/design.md)).
- Password policy, checkout script pinning, Railway container settings and mobile app permissions are unchanged.
- The rate limiter is in memory, which is fine with one server process.

## Owner actions

1. Delete the `test_session_token_123` session from the Emergent database and shut down or rotate that preview. The token is still in git history.
2. Set up two-step sign-in on the next admin visit.
3. Verify the Railway proxy-hops value from the logs.

## Verification

- Web: 61 backend tests pass, including `tests/test_security.py`; frontend typecheck and build succeed; `pip-audit` clean.
- Legacy: a 28-check smoke test with an in-memory MongoDB and fake storage passed.
