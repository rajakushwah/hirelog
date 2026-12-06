import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { Billing } from "./types";

export const PRO_PATH = "/pro";

export function useBilling() {
  return useQuery({ queryKey: ["billing"], queryFn: () => api<Billing>("/billing"), staleTime: 60_000 });
}

/** True while loading, so Pro users never see a flash of upgrade prompts. */
export function useIsPro(): boolean {
  const { data } = useBilling();
  return data ? data.plan === "pro" : true;
}

type RazorpayResponse = { razorpay_payment_id: string; razorpay_subscription_id: string; razorpay_signature: string };
type RazorpayCheckout = { open: () => void; on: (event: string, cb: (r: { error?: { description?: string } }) => void) => void };
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayCheckout;
  }
}

const CHECKOUT_SRC = "https://checkout.razorpay.com/v1/checkout.js";

function loadCheckout(): Promise<void> {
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

export function useCheckout() {
  const qc = useQueryClient();
  return async (user: { name: string; email: string }, color: string): Promise<"paid" | "dismissed"> => {
    const [{ key_id, subscription_id }] = await Promise.all([
      api<{ key_id: string; subscription_id: string }>("/billing/subscribe", { method: "POST" }),
      loadCheckout(),
    ]);
    const response = await new Promise<RazorpayResponse | null>((resolve, reject) => {
      const rzp = new window.Razorpay!({
        key: key_id,
        subscription_id,
        name: "HireLog",
        description: "HireLog Pro · monthly",
        prefill: { name: user.name, email: user.email },
        theme: { color },
        handler: (r: RazorpayResponse) => resolve(r),
        modal: { ondismiss: () => resolve(null) },
      });
      rzp.on("payment.failed", (r) => reject(new Error(r.error?.description || "The payment failed. No money was taken.")));
      rzp.open();
    });
    if (!response) return "dismissed";
    const billing = await api<Billing>("/billing/verify", { json: response });
    qc.setQueryData(["billing"], billing);
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["app-access"] });
    return "paid";
  };
}
