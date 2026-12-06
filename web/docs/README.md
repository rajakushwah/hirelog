# HireLog design docs

One folder per feature. Each `design.md` describes the problem, the design, the data model, security notes and open questions.

| Feature | Status | Doc |
|---|---|---|
| Notifications (in-app, Telegram, email, browser push) | In-app built; other channels proposed | [notifications/design.md](notifications/design.md) |
| Free and Pro subscriptions (Razorpay, ₹99/month) | Built | [subscriptions/design.md](subscriptions/design.md) |
| Admin two-step sign-in (TOTP) | Built | [admin-two-step-sign-in/design.md](admin-two-step-sign-in/design.md) |
| Attachment storage | Built | [attachments/design.md](attachments/design.md) |
| Security hardening (December 2026 review) | Built | [security-hardening/design.md](security-hardening/design.md) |

## Conventions

- Configuration comes from `HIRELOG_*` environment variables (see `backend/app/config.py`). Secrets are never committed.
- Schema changes ship as Alembic migrations in `backend/migrations/versions/`; they run automatically on startup.
- Every new endpoint gets tests in `backend/tests/`.
