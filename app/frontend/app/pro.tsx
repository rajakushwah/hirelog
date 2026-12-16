import React, { useState } from "react";
import { View, Text, ScrollView, Pressable, ActivityIndicator, Modal, Platform } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { ArrowLeft, Check, Crown, Heart, Minus, Warning, X } from "phosphor-react-native";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { buildRazorpayHtml, runWebRazorpayCheckout, useBilling, useVerifyCheckout } from "@/src/billing";
import { ConfirmSheet } from "@/src/components/ConfirmSheet";
import { ProBadge } from "@/src/components/Pro";
import { goBack } from "@/src/nav";
import type { Billing, PlanLimits } from "@/src/types";
import { formatBytes, formatDate } from "@/src/util";
import { makeStyles, spacing, radius, fontSize, useTheme } from "@/src/theme";

type RowDef = { label: string; value: (l: PlanLimits) => string | boolean };

const ROWS: RowDef[] = [
  { label: "Applications", value: (l) => (l.max_applications === null ? "Unlimited" : `Up to ${l.max_applications}`) },
  { label: "Interview rounds, questions and notes", value: () => true },
  { label: "Attachment size", value: (l) => `${formatBytes(l.max_file_bytes)} per file` },
  { label: "Attachment storage", value: (l) => formatBytes(l.storage_bytes) },
  { label: "Calendar invites and reminders", value: () => true },
  { label: "Dashboard charts and analytics", value: (l) => l.analytics },
  { label: "PDF and Excel exports", value: (l) => l.exports },
  { label: "Android app", value: (l) => l.mobile_app },
];

function CellValue({ v }: { v: string | boolean }) {
  const { colors } = useTheme();
  if (v === true) return <Check color={colors.success} size={18} weight="bold" />;
  if (v === false) return <Minus color={colors.muted} size={18} />;
  return <Text style={{ color: colors.onSurface, fontSize: fontSize.sm, fontWeight: "600", textAlign: "center" }}>{v}</Text>;
}

function Meter({
  label,
  used,
  cap,
  format,
}: {
  label: string;
  used: number;
  cap: number | null;
  format: (n: number) => string;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const pct = cap ? Math.min(100, Math.round((used / cap) * 100)) : 0;
  return (
    <View style={{ gap: spacing.xs }}>
      <View style={styles.meterHead}>
        <Text style={styles.meterLabel}>{label}</Text>
        <Text style={styles.meterValue}>
          {format(used)}{cap ? ` of ${format(cap)}` : " (Unlimited)"}
        </Text>
      </View>
      {cap ? (
        <View style={styles.track}>
          <View
            style={[
              styles.fill,
              { width: `${pct}%`, backgroundColor: pct >= 90 ? colors.error : colors.brandPrimary },
            ]}
          />
        </View>
      ) : null}
    </View>
  );
}

function PlanStatus({ billing, isAdmin }: { billing: Billing; isAdmin: boolean }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const cancel = useMutation({
    mutationFn: () => apiFetch<Billing>("/billing/cancel", { method: "POST" }),
    onSuccess: (b) => {
      qc.setQueryData(["billing"], b);
      setConfirmOpen(false);
    },
  });

  const sub = billing.subscription;
  const paidActive = !!sub.paid_until && new Date(sub.paid_until) > new Date();

  if (isAdmin) return <Text style={styles.sub}>Admins have every Pro feature.</Text>;
  if (sub.comp_reason === "early_supporter") {
    return (
      <View style={styles.noteRow}>
        <Heart color={colors.brandSecondary} size={18} weight="fill" />
        <Text style={styles.noteText}>
          You joined HireLog early, so Pro is free for you, with no end date. Thank you for your support!
        </Text>
      </View>
    );
  }
  if (sub.comp_reason) {
    return (
      <View style={styles.noteRow}>
        <Crown color={colors.brandSecondary} size={18} weight="fill" />
        <Text style={styles.noteText}>
          The HireLog team added Pro to your account{sub.comp_until ? ` until ${formatDate(sub.comp_until)}` : ""}.
        </Text>
      </View>
    );
  }
  if (!paidActive) return null;

  return (
    <>
      {sub.cancel_at_period_end ? (
        <Text style={styles.sub}>
          Your subscription is cancelled. You keep Pro until {formatDate(sub.paid_until)}, and you won’t be charged again.
        </Text>
      ) : (
        <View style={{ gap: spacing.sm }}>
          <Text style={styles.sub}>
            ₹{billing.price_inr}/month. Renews on {formatDate(sub.paid_until)}.
            {sub.status === "pending" ? " Your last renewal payment didn't go through; Razorpay will retry it." : ""}
          </Text>
          <Pressable style={styles.cancelSubBtn} onPress={() => setConfirmOpen(true)} testID="pro-cancel-btn">
            <Text style={styles.cancelSubText}>Cancel subscription</Text>
          </Pressable>
        </View>
      )}
      <ConfirmSheet
        visible={confirmOpen}
        title="Cancel Pro?"
        message={`You keep Pro until ${formatDate(sub.paid_until)}. After that your account moves to Free. Nothing is deleted, but you won't be able to add more than 5 applications or use exports.`}
        confirmLabel="Cancel subscription"
        busy={cancel.isPending}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => cancel.mutate()}
      >
        {cancel.error ? <Text style={styles.err}>{(cancel.error as Error).message}</Text> : null}
      </ConfirmSheet>
    </>
  );
}

export default function ProScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const { user } = useAuth();
  const { data: billing, isLoading, error } = useBilling();
  const verifyCheckout = useVerifyCheckout();

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [checkoutHtml, setCheckoutHtml] = useState<string | null>(null);

  const startUpgrade = async () => {
    if (!user) return;
    setBusy(true);
    setMsg(null);
    try {
      const { key_id, subscription_id } = await apiFetch<{ key_id: string; subscription_id: string }>("/billing/subscribe", {
        method: "POST",
      });
      if (Platform.OS === "web") {
        const res = await runWebRazorpayCheckout(key_id, subscription_id, user, colors.brandPrimary);
        if (res) {
          await verifyCheckout(res);
          setMsg({ ok: true, text: "Welcome to Pro! Every feature is now unlocked." });
        }
      } else {
        setCheckoutHtml(
          buildRazorpayHtml({
            keyId: key_id,
            subscriptionId: subscription_id,
            name: user.name,
            email: user.email,
            color: colors.brandPrimary,
          }),
        );
      }
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Could not start checkout." });
    } finally {
      setBusy(false);
    }
  };

  const onWebViewMessage = async (raw: string) => {
    try {
      const ev = JSON.parse(raw);
      if (ev.type === "dismissed") {
        setCheckoutHtml(null);
        return;
      }
      if (ev.type === "failed") {
        setCheckoutHtml(null);
        setMsg({ ok: false, text: ev.message || "Payment failed." });
        return;
      }
      if (ev.type === "paid" && ev.payload) {
        setCheckoutHtml(null);
        setBusy(true);
        try {
          await verifyCheckout(ev.payload);
          setMsg({ ok: true, text: "Welcome to Pro! Every feature is now unlocked." });
        } finally {
          setBusy(false);
        }
      }
    } catch (e: any) {
      setCheckoutHtml(null);
      setMsg({ ok: false, text: e?.message || "Could not verify payment." });
    }
  };

  const isPro = billing?.plan === "pro";
  const halted = billing?.subscription.status === "halted";

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack(router, "/(tabs)/profile")} style={styles.back} testID="pro-back">
          <ArrowLeft color={colors.onSurface} size={22} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>HireLog Pro</Text>
          <Text style={styles.sub}>Everything you need for a serious job search.</Text>
        </View>
      </View>

      {isLoading ? (
        <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
      ) : error || !billing || !user ? (
        <Text style={[styles.err, { paddingHorizontal: spacing.xl }]}>
          {(error as Error)?.message || "Could not load plan details."}
        </Text>
      ) : (
        <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.lg }}>
          <View style={styles.heroCard} testID="pro-hero-card">
            <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
              <Text style={styles.heroTitle}>{isPro ? "You're on Pro" : "You're on Free"}</Text>
              {isPro ? <ProBadge /> : null}
            </View>

            {isPro ? (
              <PlanStatus billing={billing} isAdmin={!!user.is_admin} />
            ) : (
              <>
                {halted ? (
                  <View style={styles.warnBox}>
                    <Warning color={colors.error} size={16} weight="fill" />
                    <Text style={styles.err}>
                      Your Pro renewal payment failed, so your account moved to Free. Subscribe again to get Pro back.
                    </Text>
                  </View>
                ) : null}
                <View style={{ flexDirection: "row", alignItems: "baseline", gap: spacing.xs }}>
                  <Text style={styles.priceBig}>₹{billing.price_inr}</Text>
                  <Text style={styles.sub}>/ month</Text>
                </View>
                <Pressable
                  style={[styles.upgradeBtn, (busy || !billing.billing_enabled) && { opacity: 0.55 }]}
                  disabled={busy || !billing.billing_enabled}
                  onPress={startUpgrade}
                  testID="pro-upgrade-btn"
                >
                  {busy ? (
                    <ActivityIndicator color={colors.onBrandPrimary} />
                  ) : (
                    <>
                      <Crown color={colors.onBrandPrimary} size={20} weight="fill" />
                      <Text style={styles.upgradeBtnText}>Upgrade to Pro</Text>
                    </>
                  )}
                </Pressable>
                <Text style={styles.noteText}>
                  {billing.billing_enabled
                    ? "Billed monthly through Razorpay with UPI AutoPay, card or netbanking. Cancel anytime and keep Pro until the end of the month you paid for."
                    : "Payments aren't switched on yet. Check back soon."}
                </Text>
              </>
            )}

            {msg ? (
              <Text style={{ color: msg.ok ? colors.success : colors.error, fontWeight: "600", fontSize: fontSize.sm }} testID="pro-msg">
                {msg.text}
              </Text>
            ) : null}
          </View>

          <View style={{ gap: spacing.sm }}>
            <Text style={styles.sectionTitle}>Your usage</Text>
            <View style={styles.card}>
              <Meter label="Applications" used={billing.usage.applications} cap={billing.limits.max_applications} format={String} />
              <Meter label="Attachment storage" used={billing.usage.storage_bytes} cap={billing.limits.storage_bytes} format={formatBytes} />
            </View>
          </View>

          <View style={{ gap: spacing.sm }}>
            <Text style={styles.sectionTitle}>Free vs Pro</Text>
            <View style={styles.tableCard}>
              <View style={[styles.tableRow, styles.tableHead]}>
                <Text style={[styles.tableFeature, styles.tableHeadText]}>Feature</Text>
                <Text style={[styles.tableCell, styles.tableHeadText]}>Free</Text>
                <Text style={[styles.tableCell, styles.tableHeadText]}>Pro · ₹{billing.price_inr}/mo</Text>
              </View>
              {ROWS.map((r, i) => (
                <View key={r.label} style={[styles.tableRow, i > 0 && styles.tableBorder]}>
                  <Text style={styles.tableFeature}>{r.label}</Text>
                  <View style={styles.tableCell}><CellValue v={r.value(billing.free_limits)} /></View>
                  <View style={styles.tableCell}><CellValue v={r.value(billing.pro_limits)} /></View>
                </View>
              ))}
            </View>
          </View>
        </ScrollView>
      )}

      <Modal visible={!!checkoutHtml} animationType="slide" onRequestClose={() => setCheckoutHtml(null)}>
        <View style={[styles.wrap, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <Text style={[styles.title, { flex: 1 }]}>Razorpay Checkout</Text>
            <Pressable onPress={() => setCheckoutHtml(null)} style={styles.back} testID="checkout-close">
              <X color={colors.onSurface} size={22} />
            </Pressable>
          </View>
          {checkoutHtml ? (
            <WebView
              source={{ html: checkoutHtml }}
              onMessage={(e) => onWebViewMessage(e.nativeEvent.data)}
              javaScriptEnabled
              domStorageEnabled
            />
          ) : null}
        </View>
      </Modal>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm },
  back: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  title: { fontSize: fontSize.xxl, fontWeight: "800", color: c.onSurface, letterSpacing: -0.5 },
  sub: { fontSize: fontSize.sm, color: c.muted, lineHeight: 19 },
  heroCard: {
    backgroundColor: c.surfaceSecondary,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: c.border,
    padding: spacing.xl,
    gap: spacing.md,
  },
  heroTitle: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface },
  priceBig: { fontSize: 32, fontWeight: "800", color: c.onSurface },
  upgradeBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    backgroundColor: c.brandPrimary,
    paddingVertical: spacing.lg,
    borderRadius: radius.pill,
  },
  upgradeBtnText: { color: c.onBrandPrimary, fontWeight: "800", fontSize: fontSize.lg },
  cancelSubBtn: {
    alignSelf: "flex-start",
    backgroundColor: c.surfaceTertiary,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
  },
  cancelSubText: { color: c.onSurface, fontWeight: "700", fontSize: fontSize.sm },
  noteRow: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  noteText: { flex: 1, fontSize: fontSize.sm, color: c.muted, lineHeight: 18 },
  warnBox: { flexDirection: "row", gap: spacing.sm, alignItems: "center", backgroundColor: c.error + "15", padding: spacing.md, borderRadius: radius.md },
  err: { color: c.error, fontSize: fontSize.sm, fontWeight: "600", flex: 1 },
  sectionTitle: { fontSize: fontSize.sm, color: c.muted, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  card: { backgroundColor: c.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, padding: spacing.lg, gap: spacing.md },
  meterHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  meterLabel: { fontSize: fontSize.sm, fontWeight: "700", color: c.onSurface },
  meterValue: { fontSize: fontSize.sm, color: c.muted },
  track: { height: 8, borderRadius: 4, backgroundColor: c.surfaceTertiary, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 4 },
  tableCard: { backgroundColor: c.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, overflow: "hidden" },
  tableRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.md, paddingVertical: spacing.md, gap: spacing.sm },
  tableHead: { backgroundColor: c.surfaceTertiary },
  tableHeadText: { fontWeight: "800", fontSize: fontSize.sm, color: c.onSurface },
  tableBorder: { borderTopWidth: 1, borderColor: c.divider },
  tableFeature: { flex: 1.5, fontSize: fontSize.sm, color: c.onSurface, fontWeight: "600" },
  tableCell: { flex: 1, alignItems: "center", justifyContent: "center", textAlign: "center" },
}));
