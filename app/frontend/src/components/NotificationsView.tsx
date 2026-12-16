import React, { useCallback, useState } from "react";
import { View, Text, ScrollView, Pressable, ActivityIndicator, RefreshControl, Switch } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ArrowLeft,
  Bell,
  CalendarCheck,
  Checks,
  Crown,
  DeviceMobile,
  DownloadSimple,
  EnvelopeSimple,
  ShieldCheck,
  Sparkle,
  Trash,
  UserPlus,
} from "phosphor-react-native";

import { useAuth } from "@/src/auth-context";
import { CodeField, useMfaState, useMfaVerify } from "@/src/components/Mfa";
import { goBack } from "@/src/nav";
import {
  resolveNotificationRoute,
  useDeleteNotification,
  useMarkRead,
  useNotificationPrefs,
  useNotifications,
  useSavePref,
  useUnreadCount,
} from "@/src/notifications";
import type { NotificationItem } from "@/src/types";
import { timeAgo } from "@/src/util";
import { makeStyles, spacing, radius, fontSize, useTheme } from "@/src/theme";

function kindIcon(kind: string, color: string) {
  switch (kind) {
    case "signup":
      return <UserPlus color={color} size={20} weight="bold" />;
    case "access_request":
    case "access_decision":
      return <DeviceMobile color={color} size={20} weight="bold" />;
    case "apk_download":
      return <DownloadSimple color={color} size={20} weight="bold" />;
    case "contact":
      return <EnvelopeSimple color={color} size={20} weight="bold" />;
    case "payment":
    case "billing":
      return <Crown color={color} size={20} weight="bold" />;
    case "security":
      return <ShieldCheck color={color} size={20} weight="bold" />;
    case "reminder":
      return <CalendarCheck color={color} size={20} weight="bold" />;
    case "feature":
      return <Sparkle color={color} size={20} weight="bold" />;
    default:
      return <Bell color={color} size={20} weight="bold" />;
  }
}

function AdminNotificationsLock({ enabled }: { enabled: boolean }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const router = useRouter();
  const [code, setCode] = useState("");
  const verify = useMfaVerify();

  return (
    <View style={styles.lockCard} testID="admin-notifications-lock">
      <View style={{ flexDirection: "row", gap: spacing.md, alignItems: "center" }}>
        <View style={styles.iconBox}>{kindIcon("security", colors.brandPrimary)}</View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.itemTitle}>
            {enabled ? "Admin notifications are locked" : "Set up two-step sign-in"}
          </Text>
          <Text style={styles.itemBody}>
            {enabled
              ? "Enter your authenticator code to view admin notifications in this session."
              : "Admin notifications are hidden until two-step sign-in is set up."}
          </Text>
        </View>
      </View>

      {enabled ? (
        <View style={{ gap: spacing.sm }}>
          <CodeField value={code} onChange={setCode} />
          {verify.error ? <Text style={styles.err}>{(verify.error as Error).message}</Text> : null}
          <Pressable
            style={[styles.primaryBtn, (code.length !== 6 || verify.isPending) && { opacity: 0.5 }]}
            disabled={code.length !== 6 || verify.isPending}
            onPress={() => verify.mutate(code)}
            testID="unlock-admin-notifications"
          >
            {verify.isPending ? (
              <ActivityIndicator color={colors.onBrandPrimary} />
            ) : (
              <Text style={styles.primaryBtnText}>Unlock admin notifications</Text>
            )}
          </Pressable>
        </View>
      ) : (
        <Pressable style={styles.primaryBtn} onPress={() => router.push("/admin" as any)}>
          <Text style={styles.primaryBtnText}>Set up two-step sign-in</Text>
        </Pressable>
      )}
    </View>
  );
}

export function NotificationsView({ showBack = false }: { showBack?: boolean }) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const { user } = useAuth();
  const { data: mfa } = useMfaState(!!user?.is_admin);
  const adminLocked = !!user?.is_admin && !!mfa && (!mfa.enabled || !mfa.verified);

  const list = useNotifications();
  const { data: unread = 0 } = useUnreadCount(!!user);
  const mark = useMarkRead();
  const del = useDeleteNotification();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const prefs = useNotificationPrefs();
  const savePref = useSavePref();

  useFocusEffect(
    useCallback(() => {
      qc.invalidateQueries({ queryKey: ["notifications"] });
    }, [qc]),
  );

  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const openItem = (n: NotificationItem) => {
    if (!n.read_at) mark.mutate(n.notification_id);
    const to = resolveNotificationRoute(n.link);
    if (to) router.push(to as any);
  };

  const deleteItem = (id: string) => {
    if (del.isPending) return;
    setDeletingId(id);
    del.mutate(id, {
      onSettled: () => setDeletingId((cur) => (cur === id ? null : cur)),
    });
  };

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        {showBack ? (
          <Pressable onPress={() => goBack(router, "/(tabs)")} style={styles.back} testID="notifications-back">
            <ArrowLeft color={colors.onSurface} size={22} />
          </Pressable>
        ) : null}
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Notifications</Text>
          <Text style={styles.sub}>{unread ? `${unread} unread` : "You're all caught up"}</Text>
        </View>
        {unread > 0 ? (
          <Pressable
            style={styles.markAllBtn}
            onPress={() => mark.mutate("all")}
            disabled={mark.isPending}
            testID="notifications-mark-all"
          >
            <Checks color={colors.onBrandTertiary} size={16} weight="bold" />
            <Text style={styles.markAllText}>Mark all read</Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.lg }}
        refreshControl={
          <RefreshControl
            refreshing={list.isRefetching}
            onRefresh={() => qc.invalidateQueries({ queryKey: ["notifications"] })}
            tintColor={colors.brandPrimary}
          />
        }
      >
        {mark.error ? <Text style={styles.err}>{(mark.error as Error).message}</Text> : null}
        {del.error ? <Text style={styles.err}>{(del.error as Error).message}</Text> : null}
        {adminLocked && mfa ? <AdminNotificationsLock enabled={mfa.enabled} /> : null}

        {list.isPending ? (
          <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
        ) : list.error ? (
          <Text style={styles.err}>{(list.error as Error).message}</Text>
        ) : items.length === 0 ? (
          adminLocked ? null : (
            <View style={styles.emptyBox} testID="notifications-empty">
              <View style={styles.emptyCircle}>
                <Bell color={colors.brandPrimary} size={28} weight="fill" />
              </View>
              <Text style={styles.emptyTitle}>No notifications yet</Text>
              <Text style={styles.emptySub}>Updates about interviews, plans and new features will show up here.</Text>
            </View>
          )
        ) : (
          <View style={{ gap: spacing.sm }}>
            {items.map((n) => {
              const isUnread = !n.read_at;
              const isDeleting = del.isPending && deletingId === n.notification_id;
              return (
                <Pressable
                  key={n.notification_id}
                  onPress={() => openItem(n)}
                  style={[styles.card, isUnread && styles.cardUnread]}
                  testID={`notification-${n.notification_id}`}
                >
                  <View style={styles.iconBox}>{kindIcon(n.kind, colors.brandPrimary)}</View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.itemTitle}>{n.title}</Text>
                    {n.body ? <Text style={styles.itemBody}>{n.body}</Text> : null}
                  </View>
                  <View style={styles.metaCol}>
                    <Text style={styles.timeText}>{timeAgo(n.created_at)}</Text>
                    <View style={styles.cardActions}>
                      {isUnread ? <View style={[styles.dot, { backgroundColor: colors.brandPrimary }]} /> : null}
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
                          deleteItem(n.notification_id);
                        }}
                        disabled={del.isPending}
                        hitSlop={8}
                        style={styles.deleteBtn}
                        accessibilityLabel="Delete notification"
                        testID={`delete-notification-${n.notification_id}`}
                      >
                        {isDeleting ? (
                          <ActivityIndicator size="small" color={colors.error} />
                        ) : (
                          <Trash color={colors.muted} size={16} />
                        )}
                      </Pressable>
                    </View>
                  </View>
                </Pressable>
              );
            })}

            {list.hasNextPage ? (
              <Pressable
                style={styles.moreBtn}
                onPress={() => list.fetchNextPage()}
                disabled={list.isFetchingNextPage}
                testID="notifications-show-older"
              >
                <Text style={styles.moreText}>{list.isFetchingNextPage ? "Loading…" : "Show older"}</Text>
              </Pressable>
            ) : null}
          </View>
        )}

        <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
          <Text style={styles.sectionTitle}>What to notify me about</Text>
          {prefs.error ? (
            <Text style={styles.err}>{(prefs.error as Error).message}</Text>
          ) : !prefs.data ? (
            <ActivityIndicator color={colors.brandPrimary} />
          ) : (
            <View style={styles.prefGroup}>
              {prefs.data.map((p, i) => (
                <View key={p.kind}>
                  {i > 0 ? <View style={styles.divider} /> : null}
                  <View style={styles.prefRow}>
                    <View style={styles.iconBox}>{kindIcon(p.kind, colors.brandPrimary)}</View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={styles.itemTitle}>{p.label}</Text>
                      <Text style={styles.itemBody}>
                        {p.locked ? `${p.description} Always on.` : p.description}
                      </Text>
                    </View>
                    <Switch
                      value={p.in_app}
                      disabled={p.locked || savePref.isPending}
                      onValueChange={(val) => savePref.mutate({ kind: p.kind, in_app: val })}
                      trackColor={{ false: colors.borderStrong, true: colors.brandPrimary }}
                      testID={`notif-pref-${p.kind}`}
                    />
                  </View>
                </View>
              ))}
            </View>
          )}
          {savePref.error ? <Text style={styles.err}>{(savePref.error as Error).message}</Text> : null}
        </View>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  back: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  title: { fontSize: fontSize.xxl, fontWeight: "800", color: c.onSurface, letterSpacing: -0.5 },
  sub: { fontSize: fontSize.sm, color: c.muted, marginTop: 2 },
  markAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    backgroundColor: c.brandTertiary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
  },
  markAllText: { color: c.onBrandTertiary, fontWeight: "700", fontSize: fontSize.sm },
  lockCard: {
    backgroundColor: c.surfaceSecondary,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: c.border,
    padding: spacing.lg,
    gap: spacing.md,
  },
  primaryBtn: {
    backgroundColor: c.brandPrimary,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    alignItems: "center",
  },
  primaryBtnText: { color: c.onBrandPrimary, fontWeight: "700", fontSize: fontSize.base },
  emptyBox: { alignItems: "center", paddingVertical: spacing.xxl, gap: spacing.sm },
  emptyCircle: { width: 64, height: 64, borderRadius: 32, backgroundColor: c.brandTertiary, alignItems: "center", justifyContent: "center" },
  emptyTitle: { fontSize: fontSize.lg, fontWeight: "700", color: c.onSurface },
  emptySub: { fontSize: fontSize.base, color: c.muted, textAlign: "center", maxWidth: 280 },
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
    backgroundColor: c.surfaceSecondary,
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: c.border,
  },
  cardUnread: {
    borderColor: c.brandPrimary,
    backgroundColor: c.brandTertiary,
  },
  iconBox: { width: 38, height: 38, borderRadius: radius.md, backgroundColor: c.surfaceTertiary, alignItems: "center", justifyContent: "center" },
  itemTitle: { fontSize: fontSize.base, fontWeight: "700", color: c.onSurface },
  itemBody: { fontSize: fontSize.sm, color: c.muted, lineHeight: 18 },
  metaCol: { alignItems: "flex-end", gap: spacing.sm },
  cardActions: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  deleteBtn: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  timeText: { fontSize: 11, color: c.muted },
  dot: { width: 10, height: 10, borderRadius: 5 },
  moreBtn: { backgroundColor: c.surfaceTertiary, paddingVertical: spacing.md, borderRadius: radius.pill, alignItems: "center", marginTop: spacing.xs },
  moreText: { color: c.onSurface, fontWeight: "700", fontSize: fontSize.base },
  sectionTitle: { fontSize: fontSize.sm, color: c.muted, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  prefGroup: { backgroundColor: c.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, overflow: "hidden" },
  prefRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.lg },
  divider: { height: 1, backgroundColor: c.divider, marginLeft: spacing.lg + 38 + spacing.md },
  err: { color: c.error, fontSize: fontSize.sm, fontWeight: "600" },
}));
