# Admin two-step sign-in (TOTP)

**Status:** Built
**Code:** `backend/app/mfa.py`, `backend/app/routers/mfa.py`, `backend/app/deps.py`, `frontend/src/components/Mfa.tsx`

## Problem

An admin account can see every user, grant Pro, delete accounts and make other admins. A stolen password or session was enough to do all of that.

## Design

Admins must use an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, and so on). Regular users are not affected.

| Situation | Response |
|---|---|
| Not an admin | 404 on every admin endpoint (the admin area stays hidden) |
| Admin without two-step sign-in set up | 403 `mfa_setup_required`; the UI shows a setup card with a QR code |
| Admin who hasn't entered a code this session | 403 `mfa_required`; the UI asks for a code |
| Grant admin, revoke admin, delete user | Also need a code entered in the last 10 minutes, otherwise 403 `mfa_reauth_required`; the confirm dialog asks for one |

### Setup

1. `POST /api/auth/mfa/setup` creates a pending secret (20 random bytes, base32) and returns it with an `otpauth://` URI and a QR code (SVG from `segno`, as a data URI). Returns 409 if already enabled.
2. The admin scans the QR code and enters the 6-digit code at `POST /api/auth/mfa/enable`.
3. On success the secret becomes active, the current session is marked verified, every **other** session of that admin is signed out, and an `enable_mfa` entry is written to the audit log.

### Every session

`POST /api/auth/mfa/verify {code}` sets `user_sessions.mfa_at`. `GET /api/auth/mfa` returns `{required, enabled, verified}` for the UI.

## Algorithm

RFC 6238 TOTP: 30-second steps, 6 digits, HMAC-SHA1, codes from one step before or after are accepted for clock drift.

- **Replay protection:** the last accepted step is stored in `users.totp_last_step`; a code for that step or an earlier one is rejected, so a code seen over someone's shoulder can't be reused.
- **Brute force:** verify and enable are limited to 5 attempts per 5 minutes per user.
- **Constant-time compare** for codes.
- **Why HMAC-SHA1:** RFC 6238 specifies it, and authenticator apps only reliably support it. HMAC-SHA1 is still secure here because HMAC doesn't depend on SHA-1's collision resistance, which is the broken part. SHA-1 isn't used anywhere else in the app.

## Data model

```text
users          totp_secret (str 64, nullable), totp_pending_secret (str 64, nullable), totp_last_step (int, default 0)
               mfa_enabled = totp_secret is not null
user_sessions  mfa_at (datetime, nullable)
```

Migration: `a3c9e1f40b7d_admin_mfa_and_webhook_order`.

## Recovery

- **Lost phone:** on the server, run `hirelog reset-mfa <email>`. It clears the secrets, signs out all of that admin's sessions and writes a `reset_mfa` audit entry. The admin sets up again on next visit.
- **Revoking admin** also clears that user's TOTP secrets.

## Known limits

- TOTP secrets are stored in the database without separate encryption. Anyone with a copy of the database could generate codes; protect backups accordingly.
- No backup codes yet; recovery needs server access.
- Passkeys (WebAuthn) would be stronger against phishing; a possible future step.
