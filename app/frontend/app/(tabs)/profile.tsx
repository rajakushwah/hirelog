import React, { useState } from "react";
import { View, Text, Pressable, ScrollView, Image, StyleSheet, Switch } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Bell,
  CaretRight,
  Crown,
  Devices,
  Envelope,
  Monitor,
  Moon,
  ShieldCheck,
  SignOut,
  Sun,
  Trash,
} from "phosphor-react-native";

import { useAuth } from "@/src/auth-context";
import { PRO_PATH, useBilling } from "@/src/billing";
import { ConfirmSheet } from "@/src/components/ConfirmSheet";
import { ExportCard } from "@/src/components/ExportCard";
import { Field } from "@/src/components/Field";
import { ProBadge } from "@/src/components/Pro";
import { remindersSupported, useReminderSetting } from "@/src/reminders";
import { formatDate } from "@/src/util";
import { makeStyles, spacing, radius, fontSize, useTheme, useThemePreference } from "@/src/theme";

export default function ProfileScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, logout, deleteAccount } = useAuth();
  const { data: billing } = useBilling(!!user);
  const styles = useStyles();
  const { colors } = useTheme();
  const { preference, setPreference } = useThemePreference();
  const [reminders, setReminders] = useReminderSetting();
  const [reminderMsg, setReminderMsg] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"logout" | "everywhere" | "delete" | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const isPro = billing?.plan === "pro";
  const paying =
    !!billing?.subscription.paid_until &&
    !billing.subscription.cancel_at_period_end &&
    new Date(billing.subscription.paid_until) > new Date();

  const close = () => {
    if (busy) return;
    setSheet(null);
    setTyped("");
    setErr(null);
  };

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setSheet(null);
    } catch (e: any) {
      setErr(e?.message || "Action failed");
      setBusy(false);
    }
  };

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <ScrollView contentContainerStyle={{ paddingBottom: spacing.xxxl }}>
        <View style={styles.hero}>
          {user?.profile_image ? (
            <Image source={{ uri: user.profile_image }} style={styles.avatar} />
          ) : (
            <View style={[styles.avatar, { backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center" }]}>
              <Text style={{ color: colors.onBrandPrimary, fontSize: 28, fontWeight: "800" }}>
                {user?.name?.[0]?.toUpperCase() ?? "U"}
              </Text>
            </View>
          )}
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs, marginTop: spacing.sm }}>
            <Text style={styles.name} testID="profile-name">{user?.name}</Text>
            {isPro ? <ProBadge small /> : null}
          </View>
          <Text style={styles.email}>
            <Envelope color={colors.muted} size={14} />  {user?.email}
          </Text>
          {user?.created_at ? (
            <Text style={styles.since}>Member since {formatDate(user.created_at)}</Text>
          ) : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Plan</Text>
          <Pressable style={styles.row} onPress={() => router.push(PRO_PATH as any)} testID="profile-plan-row">
            <View style={[styles.rowIcon, { backgroundColor: colors.brandTertiary }]}>
              <Crown color={colors.onBrandTertiary} size={20} weight="bold" />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
                <Text style={[styles.rowText, { color: colors.onSurface }]}>
                  {isPro ? "HireLog Pro" : "Free plan"}
                </Text>
                {isPro ? <ProBadge small /> : null}
              </View>
              <Text style={styles.rowSub}>
                {isPro
                  ? "Unlimited applications, exports, analytics and the Android app."
                  : `Up to 5 applications. Upgrade to Pro for ₹${billing?.price_inr ?? 99}/month to unlock everything.`}
              </Text>
            </View>
            <CaretRight color={colors.muted} size={18} />
          </Pressable>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Appearance & Reminders</Text>
          <View style={styles.segment}>
            {(["light", "dark", "system"] as const).map((opt) => {
              const selected = preference === opt;
              return (
                <Pressable
                  key={opt}
                  onPress={() => setPreference(opt)}
                  style={[
                    styles.segmentBtn,
                    { backgroundColor: selected ? colors.brandPrimary : "transparent" },
                  ]}
                  testID={`theme-${opt}`}
                >
                  {opt === "light" ? (
                    <Sun size={16} color={selected ? colors.onBrandPrimary : colors.onSurface} />
                  ) : opt === "dark" ? (
                    <Moon size={16} color={selected ? colors.onBrandPrimary : colors.onSurface} />
                  ) : (
                    <Monitor size={16} color={selected ? colors.onBrandPrimary : colors.onSurface} />
                  )}
                  <Text style={{ color: selected ? colors.onBrandPrimary : colors.onSurface, fontWeight: "600", textTransform: "capitalize" }}>{opt}</Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.row} testID="profile-reminders-row">
            <View style={[styles.rowIcon, { backgroundColor: colors.brandTertiary }]}>
              <Bell color={colors.onBrandTertiary} size={20} weight="bold" />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.rowText, { color: colors.onSurface }]}>Interview reminders</Text>
              <Text style={styles.rowSub}>
                {remindersSupported()
                  ? "Reminders 24 hours and 1 hour before scheduled interviews."
                  : "This browser doesn't support notifications."}
              </Text>
              {reminderMsg ? <Text style={{ color: colors.error, fontSize: fontSize.sm }}>{reminderMsg}</Text> : null}
            </View>
            <Switch
              value={reminders}
              disabled={!remindersSupported()}
              onValueChange={async (val) => setReminderMsg(await setReminders(val))}
              trackColor={{ false: colors.borderStrong, true: colors.brandPrimary }}
              testID="profile-reminders-toggle"
            />
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Export</Text>
          <ExportCard />
        </View>

        {user?.is_admin ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Admin</Text>
            <Pressable style={styles.row} onPress={() => router.push("/admin" as any)} testID="profile-admin-portal">
              <View style={[styles.rowIcon, { backgroundColor: colors.brandTertiary }]}>
                <ShieldCheck color={colors.onBrandTertiary} size={20} weight="bold" />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.rowText, { color: colors.onSurface }]}>Admin portal</Text>
                <Text style={styles.rowSub}>Users, analytics, contact messages and the audit log.</Text>
              </View>
              <CaretRight color={colors.muted} size={18} />
            </Pressable>
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Account</Text>
          <View style={styles.group}>
            <Pressable style={styles.groupRow} onPress={() => setSheet("logout")} testID="profile-logout">
              <View style={[styles.rowIcon, { backgroundColor: colors.surfaceTertiary }]}>
                <SignOut color={colors.onSurface} size={20} weight="bold" />
              </View>
              <Text style={[styles.rowText, { color: colors.onSurface }]}>Sign out</Text>
            </Pressable>
            <View style={styles.divider} />
            <Pressable style={styles.groupRow} onPress={() => setSheet("everywhere")} testID="profile-logout-all">
              <View style={[styles.rowIcon, { backgroundColor: colors.surfaceTertiary }]}>
                <Devices color={colors.onSurface} size={20} weight="bold" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowText, { color: colors.onSurface }]}>Sign out everywhere</Text>
                <Text style={styles.rowSub}>Ends every session on all devices.</Text>
              </View>
            </Pressable>
            <View style={styles.divider} />
            <Pressable style={styles.groupRow} onPress={() => setSheet("delete")} testID="profile-delete-account">
              <View style={[styles.rowIcon, { backgroundColor: colors.error + "22" }]}>
                <Trash color={colors.error} size={20} weight="bold" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowText, { color: colors.error }]}>Delete account</Text>
                <Text style={styles.rowSub}>
                  Permanently removes your account, applications, rounds, questions and files{paying ? ", and cancels your Pro subscription" : ""}.
                </Text>
              </View>
            </Pressable>
          </View>
        </View>
      </ScrollView>

      <ConfirmSheet
        visible={sheet === "logout" || sheet === "everywhere"}
        title={sheet === "everywhere" ? "Sign out of all devices?" : "Sign out?"}
        confirmLabel="Sign out"
        busy={busy}
        onCancel={close}
        onConfirm={() => runAction(() => logout(sheet === "everywhere"))}
      >
        {err ? <Text style={{ color: colors.error }}>{err}</Text> : null}
      </ConfirmSheet>

      <ConfirmSheet
        visible={sheet === "delete"}
        title="Delete your account?"
        message="This can't be undone. Export your data first if you want a copy."
        confirmLabel="Delete forever"
        busy={busy}
        confirmDisabled={typed !== "DELETE"}
        onCancel={close}
        onConfirm={() => runAction(deleteAccount)}
      >
        <Field
          label='Type "DELETE" to confirm'
          value={typed}
          onChangeText={setTyped}
          autoCapitalize="characters"
          testID="profile-delete-confirm-input"
        />
        {err ? <Text style={{ color: colors.error }}>{err}</Text> : null}
      </ConfirmSheet>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  hero: {
    alignItems: "center",
    paddingVertical: spacing.xl,
    gap: spacing.xs,
    backgroundColor: c.surfaceSecondary,
    marginBottom: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  avatar: { width: 88, height: 88, borderRadius: 44 },
  name: { fontSize: fontSize.xxl, fontWeight: "800", color: c.onSurface },
  email: { fontSize: fontSize.base, color: c.muted },
  since: { fontSize: fontSize.sm, color: c.muted },
  section: { paddingHorizontal: spacing.xl, marginBottom: spacing.xl, gap: spacing.md },
  sectionTitle: { fontSize: fontSize.sm, color: c.muted, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  segment: { flexDirection: "row", gap: spacing.xs, backgroundColor: c.surfaceTertiary, borderRadius: radius.pill, padding: 4 },
  segmentBtn: { flex: 1, flexDirection: "row", gap: spacing.sm, alignItems: "center", justifyContent: "center", paddingVertical: spacing.md, borderRadius: radius.pill },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, backgroundColor: c.surfaceSecondary, borderRadius: radius.lg, padding: spacing.lg, borderWidth: 1, borderColor: c.border },
  rowIcon: { width: 36, height: 36, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  rowText: { fontSize: fontSize.base, fontWeight: "700" },
  rowSub: { fontSize: fontSize.sm, color: c.muted, lineHeight: 18 },
  group: { backgroundColor: c.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, overflow: "hidden" },
  groupRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.lg },
  divider: { height: 1, backgroundColor: c.divider, marginLeft: spacing.lg + 36 + spacing.md },
}));
