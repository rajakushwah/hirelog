import React, { useState } from "react";
import { View, Text, ScrollView, Pressable, ActivityIndicator } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ArrowLeft,
  ChartLine,
  CheckCircle,
  Crown,
  HardDrives,
  ListChecks,
  Prohibit,
  ShieldCheck,
  SignOut,
  Trash,
  UserCirclePlus,
  Users,
  XCircle,
} from "phosphor-react-native";

import { apiFetch, ApiError } from "@/src/api";
import { ConfirmSheet } from "@/src/components/ConfirmSheet";
import { Field } from "@/src/components/Field";
import { CodeField, MFA_REAUTH, MfaGate, verifyMfaCode } from "@/src/components/Mfa";
import { goBack } from "@/src/nav";
import type { AdminUserDetail } from "@/src/types";
import { dateTime, formatBytes, inr, timeAgo } from "@/src/util";
import { makeStyles, spacing, radius, fontSize, useTheme } from "@/src/theme";

type Action = "disable" | "enable" | "signout" | "grant" | "revoke" | "delete" | "give_pro" | "remove_pro";

const PLAN_SOURCE: Record<string, string> = {
  staff: "Pro (admin account)",
  paid: "Pro (paid subscription)",
  early_supporter: "Pro (early supporter, free)",
  admin: "Pro (given by an admin)",
};
const PRO_DAYS = [
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "1 year", days: 365 },
  { label: "No end date", days: null },
] as const;
const ACCESS_LABEL: Record<AdminUserDetail["app_access"], string> = {
  none: "Not requested",
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
};

const ACTION_COPY: Record<Action, { title: string; message: string; label: string; tone: "primary" | "danger" }> = {
  disable: { title: "Disable this account?", message: "They are signed out everywhere and can't sign in until enabled again.", label: "Disable account", tone: "danger" },
  enable: { title: "Enable this account?", message: "They will be able to sign in again.", label: "Enable account", tone: "primary" },
  signout: { title: "Sign out of all devices?", message: "Every active session for this user ends now.", label: "Sign out everywhere", tone: "danger" },
  grant: { title: "Make this user an admin?", message: "Admins can see account details and usage, and disable or delete accounts.", label: "Make admin", tone: "primary" },
  revoke: { title: "Remove admin access?", message: "They keep their account but lose access to the admin portal.", label: "Remove admin", tone: "danger" },
  delete: { title: "Delete this user and all their data?", message: "Applications, rounds, questions and files are deleted permanently.", label: "Delete permanently", tone: "danger" },
  give_pro: { title: "Give this user Pro for free?", message: "They get every Pro feature without paying.", label: "Give Pro", tone: "primary" },
  remove_pro: { title: "Remove free Pro?", message: "Their account moves to Free unless they have a paid subscription.", label: "Remove free Pro", tone: "danger" },
};

export default function AdminUserDetailScreen() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const qc = useQueryClient();

  const [action, setAction] = useState<Action | null>(null);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [proDays, setProDays] = useState<number | null>(30);
  const [code, setCode] = useState("");

  const { data: u, isLoading, error } = useQuery<AdminUserDetail>({
    queryKey: ["admin", "user", id],
    queryFn: () => apiFetch<AdminUserDetail>(`/admin/users/${encodeURIComponent(id)}`),
  });

  const run = useMutation({
    mutationFn: async (a: Action) => {
      const base = `/admin/users/${encodeURIComponent(id)}`;
      if (code) await verifyMfaCode(code);
      if (a === "disable") return apiFetch(`${base}/disable`, { method: "POST" });
      if (a === "enable") return apiFetch(`${base}/enable`, { method: "POST" });
      if (a === "signout") return apiFetch(`${base}/signout`, { method: "POST" });
      if (a === "grant") return apiFetch(`${base}/admin`, { method: "POST" });
      if (a === "revoke") return apiFetch(`${base}/admin`, { method: "DELETE" });
      if (a === "give_pro") return apiFetch(`${base}/pro`, { method: "POST", body: JSON.stringify({ days: proDays }) });
      if (a === "remove_pro") return apiFetch(`${base}/pro`, { method: "DELETE" });
      return apiFetch(base, { method: "DELETE", body: JSON.stringify({ confirm_email: confirmEmail }) });
    },
    onSuccess: (_r, a) => {
      setAction(null);
      setConfirmEmail("");
      setCode("");
      qc.invalidateQueries({ queryKey: ["admin"] });
      if (a === "delete") goBack(router, "/admin");
    },
  });

  const access = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      apiFetch(`/admin/app-access/${encodeURIComponent(id)}/${decision}`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });

  const open = (a: Action) => {
    run.reset();
    setConfirmEmail("");
    setCode("");
    setAction(a);
  };

  const needsCode =
    run.error instanceof ApiError &&
    (run.error.detail === MFA_REAUTH || (!!code && run.error.detail === "invalid_code"));

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack(router, "/admin")} style={styles.back} testID="admin-user-back">
          <ArrowLeft color={colors.onSurface} size={22} />
        </Pressable>
        <Text style={styles.title}>User detail</Text>
      </View>

      <MfaGate>
        {isLoading ? (
          <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
        ) : error || !u ? (
          <Text style={styles.err}>{(error as Error)?.message || "User not found"}</Text>
        ) : (
          <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.lg }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
              <View style={[styles.avatar, { backgroundColor: colors.brandPrimary }]}>
                <Text style={{ color: colors.onBrandPrimary, fontSize: 22, fontWeight: "800" }}>
                  {u.name?.[0]?.toUpperCase() ?? "U"}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.userName}>{u.name}</Text>
                <Text style={styles.sub}>{u.email}</Text>
                <View style={{ flexDirection: "row", gap: spacing.xs, marginTop: spacing.xs }}>
                  {u.is_admin ? <View style={styles.pill}><Text style={styles.pillText}>Admin</Text></View> : null}
                  {u.disabled_at ? <View style={[styles.pill, { backgroundColor: colors.error + "22" }]}><Text style={[styles.pillText, { color: colors.error }]}>Disabled</Text></View> : null}
                </View>
              </View>
            </View>

            <View style={styles.grid}>
              <Metric icon={<ListChecks color={colors.brandPrimary} size={20} weight="fill" />} label="Applications" value={u.applications} hint={`${u.offers} offers`} />
              <Metric icon={<ChartLine color={colors.brandSecondary} size={20} weight="fill" />} label="Interview rounds" value={u.rounds} hint={`${u.questions} questions`} />
              <Metric icon={<HardDrives color={colors.warning} size={20} weight="fill" />} label="Storage" value={formatBytes(u.storage_bytes)} hint={`${u.attachments} files`} />
              <Metric icon={<Users color={colors.info} size={20} weight="fill" />} label="Active days (30d)" value={u.active_days_30} hint={`${u.active_sessions} sessions`} />
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Account</Text>
              <KV label="Joined" value={dateTime(u.created_at)} />
              <KV label="Last sign-in" value={dateTime(u.last_login_at)} />
              <KV label="Last active" value={u.last_active_at ? `${timeAgo(u.last_active_at)}` : "Never"} />
              <KV label="Plan" value={u.plan === "pro" ? PLAN_SOURCE[u.plan_source] ?? "Pro" : "Free"} />
              {u.subscription_status !== "none" ? (
                <KV
                  label="Subscription"
                  value={`${u.subscription_status}${u.paid_until ? ` · until ${dateTime(u.paid_until)}` : ""}${u.cancel_at_period_end ? " · won't renew" : ""}`}
                />
              ) : null}
              {u.comp_until ? <KV label="Free Pro ends" value={dateTime(u.comp_until)} /> : null}
              <KV label="Payments" value={u.payments_inr ? inr(u.payments_inr) : "None"} />
              <KV label="App access" value={ACCESS_LABEL[u.app_access]} />
              <KV label="Android app" value={u.apk_downloads ? `Downloaded ${u.apk_downloads}×` : "Not downloaded"} />
              {u.is_admin ? <KV label="Two-step sign-in" value={u.mfa_enabled ? "On" : "Not set up yet"} /> : null}
              <KV label="Status" value={u.disabled_at ? `Disabled ${dateTime(u.disabled_at)}` : "Active"} />
              <KV label="User ID" value={u.user_id} />
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Actions</Text>
              <Text style={styles.sub}>Every action is recorded in the audit log.</Text>
              {access.error ? <Text style={styles.err}>{(access.error as Error).message}</Text> : null}
              <View style={styles.actionsWrap}>
                {u.disabled_at ? (
                  <ActionBtn icon={<UserCirclePlus color={colors.onBrandTertiary} size={18} weight="bold" />} label="Enable account" onPress={() => open("enable")} />
                ) : (
                  <ActionBtn icon={<Prohibit color={colors.onBrandTertiary} size={18} weight="bold" />} label="Disable account" onPress={() => open("disable")} />
                )}
                <ActionBtn icon={<SignOut color={colors.onBrandTertiary} size={18} weight="bold" />} label="Sign out everywhere" onPress={() => open("signout")} />
                {u.is_admin ? (
                  <ActionBtn icon={<ShieldCheck color={colors.onBrandTertiary} size={18} weight="bold" />} label="Remove admin" onPress={() => open("revoke")} />
                ) : (
                  <ActionBtn icon={<ShieldCheck color={colors.onBrandTertiary} size={18} weight="bold" />} label="Make admin" disabled={!!u.disabled_at} onPress={() => open("grant")} />
                )}
                {u.app_access !== "approved" ? (
                  <ActionBtn icon={<CheckCircle color={colors.onBrandTertiary} size={18} weight="bold" />} label="Approve app access" disabled={access.isPending} onPress={() => access.mutate("approve")} />
                ) : !u.is_admin ? (
                  <ActionBtn icon={<XCircle color={colors.onBrandTertiary} size={18} weight="bold" />} label="Revoke app access" disabled={access.isPending} onPress={() => access.mutate("reject")} />
                ) : null}
                {!u.is_admin && ["admin", "early_supporter"].includes(u.plan_source) ? (
                  <ActionBtn icon={<Crown color={colors.onBrandTertiary} size={18} weight="bold" />} label="Remove free Pro" onPress={() => open("remove_pro")} />
                ) : !u.is_admin && u.plan === "free" ? (
                  <ActionBtn icon={<Crown color={colors.onBrandTertiary} size={18} weight="bold" />} label="Give Pro" onPress={() => open("give_pro")} />
                ) : null}
                <Pressable style={[styles.actionBtn, { backgroundColor: colors.error + "18" }]} onPress={() => open("delete")}>
                  <Trash color={colors.error} size={18} weight="bold" />
                  <Text style={[styles.actionText, { color: colors.error }]}>Delete user</Text>
                </Pressable>
              </View>
            </View>
          </ScrollView>
        )}
      </MfaGate>

      <ConfirmSheet
        visible={action !== null}
        title={action ? ACTION_COPY[action].title : ""}
        message={action ? ACTION_COPY[action].message : ""}
        confirmLabel={action ? ACTION_COPY[action].label : ""}
        tone={action ? ACTION_COPY[action].tone : "danger"}
        busy={run.isPending}
        confirmDisabled={
          (action === "delete" && !!u && confirmEmail.trim().toLowerCase() !== u.email.toLowerCase()) ||
          (needsCode && code.length !== 6)
        }
        onCancel={() => setAction(null)}
        onConfirm={() => action && run.mutate(action)}
      >
        {action === "delete" && u ? (
          <Field label={`Type ${u.email} to confirm`} value={confirmEmail} onChangeText={setConfirmEmail} autoCapitalize="none" />
        ) : null}
        {action === "give_pro" ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
            {PRO_DAYS.map((o) => {
              const selected = proDays === o.days;
              return (
                <Pressable
                  key={o.label}
                  onPress={() => setProDays(o.days)}
                  style={[
                    styles.proChip,
                    selected && { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary },
                  ]}
                >
                  <Text style={{ color: selected ? colors.onBrandPrimary : colors.onSurface, fontWeight: "600", fontSize: fontSize.sm }}>
                    {o.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {needsCode ? <CodeField value={code} onChange={setCode} /> : null}
        {run.error ? <Text style={styles.err}>{(run.error as Error).message}</Text> : null}
      </ConfirmSheet>
    </View>
  );
}

function Metric({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: React.ReactNode; hint?: string }) {
  const styles = useStyles();
  return (
    <View style={styles.stat}>
      {icon}
      <Text style={styles.statValue}>{String(value)}</Text>
      <Text style={styles.statLabel}>{label}</Text>
      {hint ? <Text style={styles.statHint}>{hint}</Text> : null}
    </View>
  );
}

function KV({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  return (
    <View style={styles.kvRow}>
      <Text style={styles.kvLabel}>{label}</Text>
      <Text style={styles.kvVal}>{value}</Text>
    </View>
  );
}

function ActionBtn({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable style={[styles.actionBtn, disabled && { opacity: 0.45 }]} disabled={disabled} onPress={onPress}>
      {icon}
      <Text style={styles.actionText}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm },
  back: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  title: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface },
  avatar: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center" },
  userName: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface },
  sub: { fontSize: fontSize.sm, color: c.muted },
  pill: { backgroundColor: c.brandTertiary, paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill },
  pillText: { fontSize: 11, fontWeight: "700", color: c.onBrandTertiary },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md },
  stat: { width: "47%", backgroundColor: c.surfaceSecondary, padding: spacing.md, borderRadius: radius.lg, gap: 3, borderWidth: 1, borderColor: c.border },
  statValue: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface, marginTop: spacing.xs },
  statLabel: { fontSize: fontSize.sm, color: c.muted, fontWeight: "600" },
  statHint: { fontSize: 11, color: c.muted },
  card: { backgroundColor: c.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, padding: spacing.lg, gap: spacing.sm },
  cardTitle: { fontSize: fontSize.lg, fontWeight: "800", color: c.onSurface },
  kvRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: spacing.md, paddingVertical: 4 },
  kvLabel: { fontSize: fontSize.sm, color: c.muted, fontWeight: "600" },
  kvVal: { fontSize: fontSize.sm, color: c.onSurface, flex: 1, textAlign: "right" },
  actionsWrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.xs },
  actionBtn: { flexDirection: "row", alignItems: "center", gap: spacing.xs, backgroundColor: c.brandTertiary, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.pill },
  actionText: { fontSize: fontSize.sm, fontWeight: "700", color: c.onBrandTertiary },
  proChip: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: c.border, backgroundColor: c.surfaceTertiary },
  err: { color: c.error, fontSize: fontSize.sm, fontWeight: "600" },
}));
