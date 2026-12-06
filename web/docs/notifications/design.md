# Notifications

**Status:** Phase 1 (in-app) built; phases 2–4 proposed
**Scope chosen:** all four channels (in-app, Telegram, email, browser push), for admins and users, with an instant alert for every APK download.

## Problem

HireLog records important events (new sign-ups, Android access requests, APK downloads, contact messages, payments) but nobody is told when they happen. Admins have to open the admin panel to notice them, and users get no reminders or status updates.

## Goals

- Admins hear about important events within seconds, on their phone if they want.
- Users get useful, low-noise notices (access approved, interview reminders, billing).
- Turning on a channel only needs environment variables; until then it stays off and nothing breaks.
- A slow or failing channel never slows down or breaks the request that caused the event.
- Costs nothing at current scale.

## Non-goals

- Real-time chat or WebSockets. Polling every 60 seconds is enough for a bell icon.
- SMS or WhatsApp (paid per message).
- Marketing email or newsletters.

## Events

### For admins

| Event | Source in code | Delivery |
|---|---|---|
| New sign-up | `routers/auth.py` register, and the first Google sign-in | Instant |
| Android access request | `routers/downloads.py` `request_access` | Instant, links to Approve/Reject |
| APK downloaded | `routers/downloads.py` `_count_download` | Instant, capped (see [Rate caps](#rate-caps-and-the-download-summary)) |
| Contact message | `routers/contact.py` | Instant |
| New Pro subscriber, payment failed, subscription cancelled | `routers/billing.py` webhook | Instant |
| Security: admin granted or revoked, two-step sign-in reset | `routers/admin.py`, `cli.py` | Instant, can't be turned off |

### For users

| Event | Channels |
|---|---|
| Android access approved or rejected | In-app, email, push |
| Interview reminder, 24 hours and 1 hour before | In-app, email, push |
| Pro is active, a payment failed, Pro renews in 3 days | In-app, email |
| Sign-in from a new device | Email (security, can't be turned off) |

Telegram is admin-only: linking a Telegram account per user is extra setup most users won't do.

## Architecture

```mermaid
flowchart LR
  E[Event happens<br/>signup / access request / payment] --> N["notify() helper<br/>same DB transaction"]
  N --> T[(notifications<br/>one row per recipient)]
  N --> O[(notification_outbox)]
  T --> B[Bell + inbox<br/>web app]
  O --> W[Background worker<br/>retries with backoff]
  W --> TG[Telegram Bot API]
  W --> EM[Email - Resend]
  W --> WP[Web Push - VAPID]
  S[Scheduler<br/>every minute] --> N
```

1. **`notify()` helper** (`app/notifications.py`). Called where the event already happens, inside the same database transaction. If the request fails and rolls back, no notification is created; if it succeeds, the notification is guaranteed to exist.
   ```python
   await notify(db, kind="signup", audience="admins", title="New sign-up",
                body=mask_email(user.email), link=f"/admin/users/{user.user_id}")
   ```
   `audience` is either `"admins"` (fanned out to every admin) or a single `user_id`.
2. **In-app inbox.** The frontend polls `GET /api/notifications/unread-count` every 60 seconds (same pattern as `/admin/badges`) and shows a bell with a count. Clicking opens a list; each item links to the related page.
3. **Outbox and worker.** For each external channel a recipient has enabled, `notify()` adds an outbox row. A background task started in `main.py` lifespan picks up due rows, sends them, and retries failures with exponential backoff (1, 5, 15, 60 minutes, then gives up and logs). This is the transactional outbox pattern: delivery is decoupled from the request.
4. **Scheduler.** A background loop runs every minute to create time-based notifications: interview reminders and the "renews in 3 days" notice. Each reminder has a unique key (`reminder:24h:<round_id>`) so it's sent exactly once even after a restart.
5. **Clean-up.** Notifications older than 90 days and sent outbox rows older than 7 days are deleted daily.

## Data model

New Alembic migration, SQLite on the existing `/data` volume.

```text
notifications
  id              str  pk        ntf_<random>
  user_id         str  fk users  recipient, indexed with created_at
  kind            str            signup | access_request | apk_download | contact | payment | security | reminder | billing
  title           str(120)
  body            str(500)
  link            str(200)       in-app path only, never an external URL
  dedupe_key      str  unique    nullable; prevents duplicate reminders
  created_at      datetime
  read_at         datetime       nullable

notification_outbox
  id              int  pk
  notification_id str  fk notifications (cascade delete)
  channel         str            telegram | email | push
  status          str            pending | sent | failed
  attempts        int
  next_attempt_at datetime       indexed with status
  last_error      str(200)       error code only, never message content

notification_prefs
  user_id         str  fk users
  kind            str
  in_app          bool           default true
  email           bool
  push            bool
  telegram        bool           admins only
  pk (user_id, kind)

push_subscriptions
  id              str  pk
  user_id         str  fk users (cascade delete)
  endpoint        str  unique    browser push service URL
  p256dh          str
  auth            str
  user_agent      str(200)
  created_at      datetime
```

Defaults: if a user has no row for a kind, use the defaults in the event tables above.

## API

| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/notifications?before=<id>` | Signed in | Page of 30, newest first |
| `GET /api/notifications/unread-count` | Signed in | `{count}` for the bell |
| `POST /api/notifications/{id}/read` | Owner | Mark one read |
| `POST /api/notifications/read-all` | Signed in | Mark all read |
| `GET /api/notifications/prefs` | Signed in | Current preferences and which channels are configured on the server |
| `PUT /api/notifications/prefs` | Signed in | Update preferences |
| `POST /api/notifications/push` | Signed in | Save a browser push subscription |
| `DELETE /api/notifications/push` | Signed in | Remove one |
| `POST /api/notifications/test` | Admin | Send a test message to every channel the admin enabled |

All mutating requests use the existing CSRF token and origin check.

## Channels

### In-app
Always on. Bell in the top bar for every user; admins also see admin events.

### Telegram (admins)
- Bot created with [@BotFather](https://t.me/BotFather).
- Each admin links their chat from Profile: the app shows a one-time code; the admin sends `/start <code>` to the bot; the worker reads the bot's updates and stores the chat id on the admin. No chat id is ever hard-coded.
- Messages are plain text (no Markdown parsing), so user-entered values can't inject formatting or links.

### Email
- Sent through the [Resend](https://resend.com) HTTP API (Brevo works the same way).
- Needs a domain with SPF, DKIM and DMARC records so mail isn't marked as spam.
- Short HTML and plain-text templates; every value is HTML-escaped.
- Every email has a link to notification settings. Security emails can't be turned off.

### Browser push
- Standard Web Push with VAPID keys, generated once (`hirelog vapid-keys` CLI command) and stored as environment variables.
- A service worker (`frontend/public/sw.js`) shows the notification and opens the link on click.
- The browser permission prompt only appears after the user clicks "Enable notifications"; never on page load.
- When the push service answers 404 or 410, the subscription is deleted.
- iPhone and iPad only support push when HireLog is added to the home screen (iOS 16.4+).

## Rate caps and the download summary

Every APK download triggers an instant alert, so external channels are capped:

- At most **30 external messages per hour per admin per kind**. Past that, the rest are folded into one summary at the top of the next hour: "+42 more APK downloads in the last hour".
- At most **10 emails per user per day** for non-security events.
- In-app notifications aren't capped, but consecutive download notifications within 5 minutes are merged into one row ("5 APK downloads").

This keeps email inside the free tier and stops Telegram from throttling the bot (about 30 messages per second, 20 per minute per group).

## Security

- **Secrets:** the Telegram bot token, Resend API key and VAPID private key come from environment variables only (`HIRELOG_TELEGRAM_BOT_TOKEN`, `HIRELOG_RESEND_API_KEY`, `HIRELOG_EMAIL_FROM`, `HIRELOG_VAPID_PUBLIC_KEY`, `HIRELOG_VAPID_PRIVATE_KEY`, `HIRELOG_VAPID_SUBJECT`). They are never logged or returned by the API.
- **Little personal data outside the app:** Telegram, email and push messages carry a masked email (`r***@gmail.com`) and a link. Full details stay behind the admin login, which requires two-step sign-in.
- **Escaping:** user-entered text (names, contact message subjects) is truncated and escaped for each channel.
- **Links:** `link` must be an in-app path starting with `/`; external URLs are rejected so a notification can't become a phishing link.
- **Access control:** users can only read and change their own notifications and push subscriptions (queries always filter by `user_id`).
- **Logging:** the outbox stores error codes, not message content.
- **TLS:** all outbound calls use httpx with certificate verification on.

## Configuration

| Variable | Needed for |
|---|---|
| `HIRELOG_TELEGRAM_BOT_TOKEN` | Telegram |
| `HIRELOG_RESEND_API_KEY`, `HIRELOG_EMAIL_FROM` | Email |
| `HIRELOG_VAPID_PUBLIC_KEY`, `HIRELOG_VAPID_PRIVATE_KEY`, `HIRELOG_VAPID_SUBJECT` | Browser push |
| `HIRELOG_NOTIFY_HOURLY_CAP` (default 30) | Rate cap |

A channel is enabled only when all its variables are set. `GET /api/notifications/prefs` reports which channels are available so the UI can hide the others.

## Cost

| Item | Cost |
|---|---|
| In-app, browser push | Free |
| Telegram | Free |
| Email (Resend) | Free up to 3,000/month and 100/day; about $20/month beyond that |
| Railway | No noticeable change (small background task in the existing process) |

Interview reminders are the main email volume: about two emails per interview.

## Owner setup

1. Create a Telegram bot with @BotFather and copy its token.
2. Create a Resend account, add your domain, and add the three DNS records it shows.
3. Run `hirelog vapid-keys` locally once.
4. Add the variables above in Railway and redeploy.

## Build plan

Each phase is tested on its own and can ship independently.

1. **Core and in-app (built):** migration `b7e2d4a91c3f`, `notify_admins()` / `notify_user()` in `app/notifications.py`, notification API, bell and inbox UI, preferences, daily clean-up, and hooks in sign-up, Google sign-up, access request and decision, download, contact, billing webhook, admin Pro grants and security events. The outbox table and worker move to phase 2, where the first external channel needs them.
2. **Telegram and email:** senders, chat linking, templates, rate caps and the hourly summary. Tested with fake HTTP transports, so no real keys are needed.
3. **Browser push:** VAPID CLI, service worker, enable button, sending, and removing dead subscriptions.
4. **User reminders:** interview reminders, renewal and payment notices, new-device sign-in email.

## Phase 1 as built

- **Where:** a **Notifications** item with an unread count in the desktop sidebar, and an **Alerts** tab in the mobile tab bar. Preferences sit on the same page, under "What to notify me about", rather than on Profile.
- **Admin rows are hidden until two-step sign-in is verified.** Admin notifications contain other users' names and emails, so `admin_only` rows are only listed, counted or markable for a session that passed the authenticator check. Removing someone's admin access deletes the admin notifications they had.
- **Merging:** downloads, access requests and contact messages within 5 minutes merge into one unread row with a count ("3 Android app downloads").
- **Billing notices** come from verified Razorpay webhooks only: `subscription.activated`, `pending`, `halted` and `cancelled`. Renewals (`charged`) don't notify.
- **Extra user notices:** Android access removed, and Pro granted by an admin.
- **Tests:** `tests/test_notifications.py` (14 tests) and `test_webhook_sends_billing_notifications`.

| Admin, desktop | Admin, mobile | User |
|---|---|---|
| ![Admin desktop](screenshots/admin-desktop.png) | ![Admin mobile](screenshots/admin-mobile.png) | ![User desktop](screenshots/member-desktop.png) |

## Testing

- Unit: masking, escaping, link validation, cap and summary logic, reminder dedupe keys.
- API: each endpoint, including that one user can't read or mark another user's notifications.
- Worker: retries and backoff, give-up after the last attempt, 410 removes a push subscription.
- Integration: sign-up creates one notification per admin plus outbox rows only for enabled channels; a rolled-back request creates none.

## Open questions

- Should the bell also appear in the legacy Expo app, or only in the web app and future mobile build?
- Which domain will send email (needed before phase 2)?
- Should users be able to pick their reminder times, or are 24 hours and 1 hour enough?
