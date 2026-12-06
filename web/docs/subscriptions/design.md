# Free and Pro subscriptions

**Status:** Built (Razorpay, ₹99/month)
**Code:** `backend/app/plans.py`, `backend/app/routers/billing.py`, `frontend/src/components/Pro.tsx`, Profile and Dashboard pages

## Plans

| | Free | Pro |
|---|---|---|
| Applications | 5 | Unlimited |
| Largest file | 5 MB | 25 MB (`HIRELOG_MAX_UPLOAD_MB`) |
| Total storage | 50 MB | 2 GB |
| Exports (PDF, spreadsheet) | No | Yes |
| Charts and analytics | No | Yes |
| Android app | No | Yes |
| Price | ₹0 | ₹99/month (`HIRELOG_PRO_PRICE_INR`) |

Limits live in one place, `limits_for()` in `plans.py`. Admins are always Pro.

## Who counts as Pro

`is_pro()` returns true when either:

- an admin granted Pro (`comp_reason` set, and `comp_until` is empty or in the future), or
- a paid period hasn't ended (`paid_until` in the future). A cancelled subscription keeps Pro until the end of the period already paid for.

Feature checks call `require_feature(db, user, "exports" | "analytics" | "mobile_app")`, which returns **402 `pro_required`**. The frontend shows an upgrade card instead of an error.

## Payment flow

```mermaid
sequenceDiagram
  participant U as Browser
  participant H as HireLog API
  participant R as Razorpay
  U->>H: POST /api/billing/subscribe
  H->>R: create subscription (plan_id, notes.user_id)
  R-->>H: subscription id
  H-->>U: key_id + subscription id
  U->>R: Razorpay Checkout (card / UPI)
  R-->>U: payment_id + signature
  U->>H: POST /api/billing/verify
  H->>H: check HMAC-SHA256 signature
  H->>R: GET subscription (real state)
  H-->>U: plan = pro
  R-)H: webhook subscription.* (renewals, failures, cancel)
```

- **Subscribe:** one Razorpay subscription per user, tied to the user before checkout. Abandoned checkouts are reused instead of creating new ones. Requests are rate-limited (10 per hour) and run one at a time per user.
- **Verify:** the signature proves Razorpay issued the callback. The state is then fetched from Razorpay; the browser's word is never trusted.
- **Cancel:** cancels at the end of the current period.
- **Account deletion:** the subscription is cancelled at Razorpay first; if Razorpay can't be reached, the deletion is blocked so the user isn't charged after leaving.

## Webhook

`POST /api/billing/webhook`, called by Razorpay.

1. Signature checked with HMAC-SHA256 and a constant-time compare.
2. Events without `x-razorpay-event-id` are rejected; each id is stored in `billing_events` so replays and duplicates are ignored.
3. Events for a plan other than `HIRELOG_RAZORPAY_PLAN_ID` are ignored.
4. Events older than the last one applied (`subscriptions.last_event_at`) don't change state, so out-of-order deliveries can't roll a subscription back.
5. `subscription.charged` with a captured payment records a row in `payments`.

## Data model

```text
subscriptions     user_id (pk), razorpay_subscription_id, status, paid_until, cancel_at_period_end,
                  comp_reason, comp_until, last_event_at, updated_at
payments          payment_id (pk), user_id, razorpay_subscription_id, amount (paise), currency, created_at
billing_events    event_id (pk), event, received_at
```

## Admin tools

- Grant Pro for N days or with no end date, and revoke it (`POST/DELETE /api/admin/users/{id}/pro`). Both are written to the admin audit log.

## Configuration

| Variable | Purpose |
|---|---|
| `HIRELOG_RAZORPAY_KEY_ID`, `HIRELOG_RAZORPAY_KEY_SECRET` | API keys |
| `HIRELOG_RAZORPAY_WEBHOOK_SECRET` | Webhook signature secret |
| `HIRELOG_RAZORPAY_PLAN_ID` | Monthly plan created in the Razorpay dashboard |
| `HIRELOG_PRO_PRICE_INR` | Price shown in the UI (default 99) |

Billing is enabled only when all four Razorpay values are set; otherwise upgrade buttons explain that upgrading is unavailable. The page's CSP only allows Razorpay's checkout script when billing is enabled.

## Owner setup

1. In Razorpay, create a monthly plan for ₹99 and copy its id.
2. Add a webhook to `https://<your domain>/api/billing/webhook` with the `subscription.*` events and a strong secret.
3. Set the four variables in Railway.

## Open questions

- Yearly plan or discounts?
- Grace period after a failed renewal (currently Pro ends when Razorpay marks the subscription `halted`).
