import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Platform } from "react-native";
import { apiFetch } from "./api";
import type { Billing } from "./types";

export const PRO_PATH = "/pro";

const LIMIT_BANNER_DISMISS_MS = 15 * 60 * 1000;
let limitBannerDismissedUntil: number | null = null;
let limitBannerTimer: ReturnType<typeof setTimeout> | null = null;
const limitBannerListeners = new Set<() => void>();

function notifyLimitBanner() {
  for (const cb of limitBannerListeners) cb();
}

export function dismissLimitBannerTemporarily() {
  limitBannerDismissedUntil = Date.now() + LIMIT_BANNER_DISMISS_MS;
  if (limitBannerTimer) clearTimeout(limitBannerTimer);
  limitBannerTimer = setTimeout(() => {
    limitBannerDismissedUntil = null;
    limitBannerTimer = null;
    notifyLimitBanner();
  }, LIMIT_BANNER_DISMISS_MS);
  notifyLimitBanner();
}

export function resetLimitBannerDismissal() {
  if (limitBannerDismissedUntil === null) return;
  limitBannerDismissedUntil = null;
  if (limitBannerTimer) {
    clearTimeout(limitBannerTimer);
    limitBannerTimer = null;
  }
  notifyLimitBanner();
}

export function useBilling(enabled = true) {
  return useQuery<Billing>({
    queryKey: ["billing"],
    queryFn: () => apiFetch<Billing>("/billing"),
    staleTime: 60_000,
    enabled,
  });
}

export function useApplicationLimitBanner(enabled = true) {
  const { data: billing } = useBilling(enabled);
  const [, setTick] = useState(0);

  useEffect(() => {
    const onChange = () => setTick((t) => t + 1);
    limitBannerListeners.add(onChange);
    return () => {
      limitBannerListeners.delete(onChange);
    };
  }, []);

  const cap = billing?.limits.max_applications ?? null;
  const used = billing?.usage.applications ?? 0;
  const atLimit = enabled && !!billing && billing.plan === "free" && cap !== null && used >= cap;

  useEffect(() => {
    if (enabled && billing && !atLimit) {
      resetLimitBannerDismissal();
    }
  }, [enabled, billing, atLimit]);

  const dismissed = limitBannerDismissedUntil !== null && Date.now() < limitBannerDismissedUntil;
  const visible = atLimit && !dismissed;

  return {
    atLimit,
    visible,
    cap,
    used,
    priceInr: billing?.price_inr,
    dismiss: dismissLimitBannerTemporarily,
  };
}

/** True while loading so Pro users do not see an upgrade flash. */
export function useIsPro(): boolean {
  const { data } = useBilling();
  return data ? data.plan === "pro" : true;
}

export type RazorpayVerifyPayload = {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
};

type RazorpayCheckout = {
  open: () => void;
  on: (event: string, cb: (r: { error?: { description?: string } }) => void) => void;
};

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayCheckout;
  }
}

const CHECKOUT_SRC = "https://checkout.razorpay.com/v1/checkout.js";

function loadWebCheckout(): Promise<void> {
  if (typeof window === "undefined") return Promise.reject(new Error("Web checkout unavailable"));
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error("Couldn't load the payment window. Check your connection and try again."));
    };
    document.head.appendChild(script);
  });
}

export function buildRazorpayHtml(opts: {
  keyId: string;
  subscriptionId: string;
  name: string;
  email: string;
  color: string;
}): string {
  const safe = (v: string) => JSON.stringify(v);
  return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <script src="${CHECKOUT_SRC}"></script>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; background: #f9fafa; color: #1a1c1b; }
  </style>
</head>
<body>
  <p>Opening Razorpay Checkout…</p>
  <script>
    function post(msg) {
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(msg));
    }
    try {
      var rzp = new Razorpay({
        key: ${safe(opts.keyId)},
        subscription_id: ${safe(opts.subscriptionId)},
        name: "HireLog",
        description: "HireLog Pro · monthly",
        prefill: { name: ${safe(opts.name)}, email: ${safe(opts.email)} },
        theme: { color: ${safe(opts.color)} },
        handler: function (r) { post({ type: "paid", payload: r }); },
        modal: { ondismiss: function () { post({ type: "dismissed" }); } }
      });
      rzp.on("payment.failed", function (r) {
        post({ type: "failed", message: (r && r.error && r.error.description) || "The payment failed. No money was taken." });
      });
      rzp.open();
    } catch (e) {
      post({ type: "failed", message: String(e && e.message || e) });
    }
  </script>
</body>
</html>`;
}

export function useVerifyCheckout() {
  const qc = useQueryClient();
  return async (payload: RazorpayVerifyPayload): Promise<Billing> => {
    const billing = await apiFetch<Billing>("/billing/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    qc.setQueryData(["billing"], billing);
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["app-access"] });
    qc.invalidateQueries({ queryKey: ["notifications"] });
    return billing;
  };
}

export async function runWebRazorpayCheckout(
  keyId: string,
  subscriptionId: string,
  user: { name: string; email: string },
  color: string,
): Promise<RazorpayVerifyPayload | null> {
  if (Platform.OS !== "web") return null;
  await loadWebCheckout();
  return new Promise<RazorpayVerifyPayload | null>((resolve, reject) => {
    const rzp = new window.Razorpay!({
      key: keyId,
      subscription_id: subscriptionId,
      name: "HireLog",
      description: "HireLog Pro · monthly",
      prefill: { name: user.name, email: user.email },
      theme: { color },
      handler: (r: RazorpayVerifyPayload) => resolve(r),
      modal: { ondismiss: () => resolve(null) },
    });
    rzp.on("payment.failed", (r) => reject(new Error(r.error?.description || "The payment failed. No money was taken.")));
    rzp.open();
  });
}
