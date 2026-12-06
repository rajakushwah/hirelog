import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Crown, Heart, Minus, Warning } from "@phosphor-icons/react";
import { api } from "../api";
import { useAuth } from "../auth";
import { useBilling, useCheckout } from "../billing";
import { ProBadge } from "../components/Pro";
import { ConfirmSheet, ErrorNote, InlineSpinner, Spinner } from "../components/ui";
import { useTheme } from "../theme";
import type { Billing, PlanLimits } from "../types";
import { formatBytes, formatDate } from "../util";

type Row = { label: string; value: (l: PlanLimits) => string | boolean };

const ROWS: Row[] = [
  { label: "Applications", value: (l) => (l.max_applications === null ? "Unlimited" : `Up to ${l.max_applications}`) },
  { label: "Interview rounds, questions and notes", value: () => true },
  { label: "Attachment size", value: (l) => `${formatBytes(l.max_file_bytes)} per file` },
  { label: "Attachment storage", value: (l) => formatBytes(l.storage_bytes) },
  { label: "Calendar invites and reminders", value: () => true },
  { label: "Dashboard charts and analytics", value: (l) => l.analytics },
  { label: "PDF and Excel exports", value: (l) => l.exports },
  { label: "Android app", value: (l) => l.mobile_app },
];

function Cell({ v }: { v: string | boolean }) {
  if (v === true) return <Check size={18} weight="bold" className="plan-yes" aria-label="Included" />;
  if (v === false) return <Minus size={18} className="plan-no" aria-label="Not included" />;
  return <>{v}</>;
}

function Meter({ label, used, cap, format }: { label: string; used: number; cap: number | null; format: (n: number) => string }) {
  const pct = cap ? Math.min(100, Math.round((used / cap) * 100)) : 0;
  return (
    <div className="meter">
      <div className="row small" style={{ justifyContent: "space-between" }}>
        <span>{label}</span>
        <span>{format(used)}{cap ? ` of ${format(cap)}` : ""}</span>
      </div>
      {cap ? (
        <div className="meter-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
          <span className={`meter-fill${pct >= 90 ? " full" : ""}`} style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </div>
  );
}

function PlanStatus({ billing, isAdmin }: { billing: Billing; isAdmin: boolean }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const cancel = useMutation({
    mutationFn: () => api<Billing>("/billing/cancel", { method: "POST" }),
    onSuccess: (b) => {
      qc.setQueryData(["billing"], b);
      setConfirm(false);
    },
  });
  const sub = billing.subscription;
  const paidActive = !!sub.paid_until && new Date(sub.paid_until) > new Date();

  if (isAdmin) return <p className="sub">Admins have every Pro feature.</p>;
  if (sub.comp_reason === "early_supporter") {
    return (
      <p className="plan-note">
        <Heart size={18} weight="fill" /> You joined HireLog early, so Pro is free for you, with no end date. Thank you for your support!
      </p>
    );
  }
  if (sub.comp_reason) {
    return (
      <p className="plan-note">
        <Crown size={18} weight="fill" /> The HireLog team added Pro to your account{sub.comp_until ? ` until ${formatDate(sub.comp_until)}` : ""}.
      </p>
    );
  }
  if (!paidActive) return null;
  return (
    <>
      {sub.cancel_at_period_end ? (
        <p className="sub">Your subscription is cancelled. You keep Pro until {formatDate(sub.paid_until!)}, and you won&rsquo;t be charged again.</p>
      ) : (
        <>
          <p className="sub">
            ₹{billing.price_inr}/month. Renews on {formatDate(sub.paid_until!)}.
            {sub.status === "pending" ? " Your last renewal payment didn't go through; Razorpay will retry it." : ""}
          </p>
          <button className="btn btn-secondary" onClick={() => setConfirm(true)}>Cancel subscription</button>
        </>
      )}
      <ConfirmSheet
        open={confirm}
        title="Cancel Pro?"
        message={`You keep Pro until ${formatDate(sub.paid_until!)}. After that your account moves to Free. Nothing is deleted, but you won't be able to add more than 5 applications or use exports.`}
        confirmLabel="Cancel subscription"
        busy={cancel.isPending}
        onConfirm={() => cancel.mutate()}
        onCancel={() => setConfirm(false)}
      >
        <ErrorNote error={cancel.error} />
      </ConfirmSheet>
    </>
  );
}

export function Pro() {
  const { user } = useAuth();
  const { colors } = useTheme();
  const { data: billing, isLoading, error } = useBilling();
  const checkout = useCheckout();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (isLoading) return <Spinner />;
  if (error || !billing || !user) return <div className="page narrow"><ErrorNote error={error} /></div>;

  const isPro = billing.plan === "pro";
  const halted = billing.subscription.status === "halted";

  const upgrade = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const result = await checkout(user, colors.brandPrimary);
      if (result === "paid") setMsg({ ok: true, text: "Welcome to Pro! Every feature is now unlocked." });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page narrow">
      <div className="page-head">
        <div className="grow">
          <h1 className="page-title">HireLog Pro</h1>
          <span className="sub">Everything you need for a serious job search.</span>
        </div>
      </div>

      <div className="card plan-hero">
        <div className="row" style={{ gap: 10 }}>
          <h2 style={{ margin: 0 }}>{isPro ? "You're on Pro" : "You're on Free"}</h2>
          {isPro ? <ProBadge /> : null}
        </div>
        {isPro ? (
          <PlanStatus billing={billing} isAdmin={!!user.is_admin} />
        ) : (
          <>
            {halted ? (
              <p className="alert error" role="alert">
                <Warning size={16} weight="fill" /> Your Pro renewal payment failed, so your account moved to Free. Subscribe again to get Pro back.
              </p>
            ) : null}
            <p className="plan-price">
              <strong>₹{billing.price_inr}</strong> / month
            </p>
            <button className="btn btn-primary lg" onClick={upgrade} disabled={busy || !billing.billing_enabled}>
              {busy ? <InlineSpinner /> : <><Crown size={20} weight="fill" /> Upgrade to Pro</>}
            </button>
            <p className="small" style={{ margin: 0 }}>
              {billing.billing_enabled
                ? "Billed monthly through Razorpay with UPI AutoPay, card or netbanking. Cancel anytime and keep Pro until the end of the month you paid for."
                : "Payments aren't switched on yet. Check back soon."}
            </p>
          </>
        )}
        {msg ? <p className={`alert ${msg.ok ? "ok" : "error"}`} role="status">{msg.text}</p> : null}
      </div>

      <div className="section-head"><h2>Your usage</h2></div>
      <div className="card" style={{ display: "grid", gap: 14 }}>
        <Meter label="Applications" used={billing.usage.applications} cap={billing.limits.max_applications} format={String} />
        <Meter label="Attachment storage" used={billing.usage.storage_bytes} cap={billing.limits.storage_bytes} format={formatBytes} />
      </div>

      <div className="section-head"><h2>Free vs Pro</h2></div>
      <div className="card plan-table-wrap">
        <table className="plan-table">
          <thead>
            <tr>
              <th scope="col"><span className="sr-only">Feature</span></th>
              <th scope="col">Free</th>
              <th scope="col">Pro · ₹{billing.price_inr}/mo</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                <td><Cell v={r.value(billing.free_limits)} /></td>
                <td><Cell v={r.value(billing.pro_limits)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

