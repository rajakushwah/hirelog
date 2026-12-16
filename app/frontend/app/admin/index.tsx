import React, { useDeferredValue, useState } from "react";
import { View, Text, ScrollView, Pressable, TextInput, ActivityIndicator, Linking } from "react-native";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BarChart, LineChart, PieChart } from "react-native-gifted-charts";
import {
  AndroidLogo,
  ArrowLeft,
  CaretLeft,
  CaretRight,
  ChartLine,
  CheckCircle,
  Crown,
  CurrencyInr,
  Envelope,
  EnvelopeOpen,
  HardDrives,
  ListChecks,
  MagnifyingGlass,
  ShieldCheck,
  Sparkle,
  Trash,
  Trophy,
  Users,
  XCircle,
} from "phosphor-react-native";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { ChipRow } from "@/src/components/ChipRow";
import { ConfirmSheet } from "@/src/components/ConfirmSheet";
import { EmptyState } from "@/src/components/EmptyState";
import { Field } from "@/src/components/Field";
import { MfaGate } from "@/src/components/Mfa";
import { ProBadge } from "@/src/components/Pro";
import { goBack } from "@/src/nav";
import type {
  AdminAccessRequest,
  AdminAuditEntry,
  AdminBadges,
  AdminMessage,
  AdminOverview,
  AdminUserPage,
} from "@/src/types";
import { dateTime, formatBytes, inr, timeAgo } from "@/src/util";
import { makeStyles, spacing, radius, fontSize, useTheme } from "@/src/theme";

type AdminTab = "Overview" | "Users" | "App access" | "Messages" | "Audit log" | "Announce";
const ADMIN_TABS: AdminTab[] = ["Overview", "Users", "App access", "Messages", "Audit log", "Announce"];
const RANGES = ["7 days", "30 days", "90 days", "1 year"] as const;
const RANGE_DAYS: Record<(typeof RANGES)[number], number> = { "7 days": 7, "30 days": 30, "90 days": 90, "1 year": 365 };

const USER_FILTERS = ["All", "Pro", "Free", "Active (30 days)", "Inactive", "Downloaded app", "Disabled", "Admins"] as const;
const FILTER_PARAM: Record<(typeof USER_FILTERS)[number], string> = {
  All: "all",
  Pro: "pro",
  Free: "free",
  "Active (30 days)": "active",
  Inactive: "inactive",
  "Downloaded app": "downloaded",
  Disabled: "disabled",
  Admins: "admins",
};
const SORT_LABELS = ["Newest", "Oldest", "Recently active", "Recently downloaded", "Name"] as const;
const SORT_PARAM: Record<(typeof SORT_LABELS)[number], string> = {
  Newest: "created_desc",
  Oldest: "created_asc",
  "Recently active": "active_desc",
  "Recently downloaded": "download_desc",
  Name: "name",
};
const ACCESS_FILTERS = ["Pending", "Approved", "Rejected", "All"] as const;
const MSG_FILTERS = ["Unread", "All"] as const;

const ACTION_LABELS: Record<string, string> = {
  disable_user: "Disabled account",
  enable_user: "Enabled account",
  sign_out_user: "Signed out all devices",
  grant_admin: "Made admin",
  revoke_admin: "Removed admin",
  delete_user: "Deleted user",
  delete_message: "Deleted message",
  approve_app_access: "Approved app access",
  reject_app_access: "Rejected app access",
  revoke_app_access: "Revoked app access",
  grant_pro: "Gave Pro",
  revoke_pro: "Removed free Pro",
  enable_mfa: "Enabled two-step sign-in",
  reset_mfa: "Reset two-step sign-in",
  publish_announcement: "Published feature announcement",
};

function dayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export default function AdminPortalScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const { user } = useAuth();
  const [tab, setTab] = useState<AdminTab>("Overview");
  const [userFilter, setUserFilter] = useState<(typeof USER_FILTERS)[number]>("All");

  const { data: badges } = useQuery<AdminBadges>({
    queryKey: ["admin", "badges"],
    queryFn: () => apiFetch<AdminBadges>("/admin/badges"),
    staleTime: 30_000,
    enabled: !!user?.is_admin,
  });

  if (!user?.is_admin) {
    return (
      <View style={[styles.wrap, { paddingTop: insets.top }]}>
        <View style={styles.header}>
          <Pressable onPress={() => goBack(router, "/(tabs)/profile")} style={styles.back}>
            <ArrowLeft color={colors.onSurface} size={22} />
          </Pressable>
          <Text style={styles.title}>Admin portal</Text>
        </View>
        <EmptyState title="Admin access required" subtitle="Only administrators can open this section." />
      </View>
    );
  }

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack(router, "/(tabs)/profile")} style={styles.back} testID="admin-back">
          <ArrowLeft color={colors.onSurface} size={22} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Admin portal</Text>
          <Text style={styles.sub}>Analytics, users, subscriptions and logs</Text>
        </View>
        <View style={styles.adminPill}>
          <ShieldCheck color={colors.onBrandTertiary} size={14} weight="fill" />
          <Text style={styles.adminPillText}>Admin</Text>
        </View>
      </View>

      <MfaGate>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerStyle={{ paddingHorizontal: spacing.xl, paddingVertical: spacing.xs, gap: spacing.xs }}
        >
          {ADMIN_TABS.map((t) => {
            const selected = tab === t;
            const badgeCount = t === "App access" ? badges?.pending_access : t === "Messages" ? badges?.unread_messages : 0;
            const label = badgeCount ? `${t} (${badgeCount})` : t;
            return (
              <Pressable
                key={t}
                onPress={() => setTab(t)}
                style={[
                  styles.tabChip,
                  {
                    backgroundColor: selected ? colors.brandPrimary : colors.surfaceTertiary,
                    borderColor: selected ? colors.brandPrimary : colors.border,
                  },
                ]}
                testID={`admin-tab-${t}`}
              >
                <Text style={{ color: selected ? colors.onBrandPrimary : colors.onSurfaceTertiary, fontWeight: "700", fontSize: fontSize.sm }}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {tab === "Overview" ? (
          <OverviewSection
            onOpenUsers={(f) => {
              setUserFilter(f);
              setTab("Users");
            }}
          />
        ) : null}
        {tab === "Users" ? <UsersSection initialFilter={userFilter} /> : null}
        {tab === "App access" ? <AppAccessSection /> : null}
        {tab === "Messages" ? <MessagesSection /> : null}
        {tab === "Audit log" ? <AuditSection /> : null}
        {tab === "Announce" ? <AnnounceSection /> : null}
      </MfaGate>
    </View>
  );
}

function OverviewSection({ onOpenUsers }: { onOpenUsers: (f: (typeof USER_FILTERS)[number]) => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [range, setRange] = useState<(typeof RANGES)[number]>("30 days");
  const days = RANGE_DAYS[range];
  const { data, isLoading, error } = useQuery<AdminOverview>({
    queryKey: ["admin", "overview", days],
    queryFn: () => apiFetch<AdminOverview>(`/admin/overview?days=${days}`),
    placeholderData: keepPreviousData,
  });

  if (isLoading) return <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />;
  if (error || !data) return <Text style={styles.err}>{(error as Error)?.message || "Failed to load analytics"}</Text>;

  const stickiness = data.mau ? Math.round((data.dau / data.mau) * 100) : 0;
  let running = data.users_total - data.users_new;
  const series = data.series.map((d) => {
    running += d.signups;
    return { ...d, label: dayLabel(d.date), total: running };
  });
  const step = Math.max(1, Math.floor(series.length / 5));
  const sampled = series.map((d, idx) => ({ ...d, shortLabel: idx % step === 0 ? d.label : "" }));

  const growthLine = sampled.map((d) => ({ value: d.total, label: d.shortLabel }));
  const activeBars = sampled.map((d) => ({ value: d.active, label: d.shortLabel, frontColor: colors.success }));
  const activityBars = sampled.map((d) => ({
    value: d.applications + d.rounds + d.questions + d.attachments,
    label: d.shortLabel,
    frontColor: colors.brandPrimary,
  }));
  const downloadBars = sampled.map((d) => ({ value: d.downloads, label: d.shortLabel, frontColor: colors.info }));

  const palette = [colors.brandPrimary, colors.brandSecondary, colors.success, colors.warning, colors.error, colors.info];
  const pie = data.status_distribution.slice(0, 6).map((s, i) => ({
    value: s.count,
    color: palette[i % 6],
    text: String(s.count),
    label: s.label,
  }));
  const resultBars = data.interview_results.map((r) => ({
    value: r.count,
    label: r.label.slice(0, 8),
    frontColor: colors.brandSecondary,
  }));

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.lg }}>
      <ChipRow options={RANGES} value={range} onChange={setRange} testID="admin-range" />

      <Text style={styles.sectionTitle}>Users</Text>
      <View style={styles.grid}>
        <Metric icon={<Users color={colors.brandPrimary} size={20} weight="fill" />} label="Total users" value={data.users_total} hint={`+${data.users_new} in ${range}`} />
        <Metric icon={<ChartLine color={colors.success} size={20} weight="fill" />} label="Active today" value={data.dau} hint={`${stickiness}% of MAU`} />
        <Metric icon={<ChartLine color={colors.info} size={20} weight="fill" />} label="Active this week" value={data.wau} />
        <Metric icon={<ChartLine color={colors.brandSecondary} size={20} weight="fill" />} label="Active this month" value={data.mau} hint={`${data.admins} admin · ${data.disabled} disabled`} />
      </View>

      <Text style={styles.sectionTitle}>Usage</Text>
      <View style={styles.grid}>
        <Metric icon={<ListChecks color={colors.brandPrimary} size={20} weight="fill" />} label="Applications" value={data.applications} hint={`${data.rounds} rounds · ${data.questions} Qs`} />
        <Metric icon={<Trophy color={colors.success} size={20} weight="fill" />} label="Offers" value={data.offers} hint={`${data.rejections} rejections`} />
        <Metric icon={<HardDrives color={colors.warning} size={20} weight="fill" />} label="Storage" value={formatBytes(data.storage_bytes)} hint={`${data.attachments} files`} />
        <Metric
          icon={<AndroidLogo color={colors.info} size={20} weight="fill" />}
          label="App downloads"
          value={data.downloads_total}
          hint={`${data.downloaders} users · ${data.downloads_window} in ${range}`}
          onPress={() => onOpenUsers("Downloaded app")}
        />
      </View>

      <Text style={styles.sectionTitle}>Subscriptions</Text>
      <View style={styles.grid}>
        <Metric
          icon={<Crown color={colors.brandSecondary} size={20} weight="fill" />}
          label="Pro users"
          value={data.pro_users}
          hint={`${data.users_total - data.pro_users} on Free`}
          onPress={() => onOpenUsers("Pro")}
        />
        <Metric icon={<Crown color={colors.success} size={20} weight="fill" />} label="Paying subscribers" value={data.paying_users} hint="Paid through Razorpay" />
        <Metric icon={<CurrencyInr color={colors.brandPrimary} size={20} weight="fill" />} label="Monthly recurring" value={inr(data.mrr_inr)} hint="Renewing subs" />
        <Metric icon={<CurrencyInr color={colors.info} size={20} weight="fill" />} label="Revenue" value={inr(data.revenue_window_inr)} hint={`${inr(data.revenue_total_inr)} all time`} />
      </View>

      {growthLine.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>User growth</Text>
          <View style={{ marginTop: spacing.md }}>
            <LineChart
              data={growthLine}
              height={150}
              color={colors.brandPrimary}
              thickness={2.5}
              areaChart
              startFillColor={colors.brandPrimary}
              endFillColor={colors.brandPrimary}
              startOpacity={0.2}
              endOpacity={0.02}
              hideDataPoints={growthLine.length > 15}
              yAxisColor={colors.border}
              xAxisColor={colors.border}
              yAxisTextStyle={{ color: colors.muted, fontSize: 10 }}
              xAxisLabelTextStyle={{ color: colors.muted, fontSize: 9 }}
              noOfSections={3}
            />
          </View>
        </View>
      ) : null}

      {activeBars.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Active users per day</Text>
          <View style={{ marginTop: spacing.md }}>
            <BarChart
              data={activeBars}
              barWidth={days > 30 ? 4 : 10}
              spacing={days > 30 ? 3 : 6}
              height={140}
              yAxisColor={colors.border}
              xAxisColor={colors.border}
              yAxisTextStyle={{ color: colors.muted, fontSize: 10 }}
              xAxisLabelTextStyle={{ color: colors.muted, fontSize: 9 }}
              noOfSections={3}
            />
          </View>
        </View>
      ) : null}

      {activityBars.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Activity over time (apps, rounds, Qs, files)</Text>
          <View style={{ marginTop: spacing.md }}>
            <BarChart
              data={activityBars}
              barWidth={days > 30 ? 4 : 10}
              spacing={days > 30 ? 3 : 6}
              height={140}
              yAxisColor={colors.border}
              xAxisColor={colors.border}
              yAxisTextStyle={{ color: colors.muted, fontSize: 10 }}
              xAxisLabelTextStyle={{ color: colors.muted, fontSize: 9 }}
              noOfSections={3}
            />
          </View>
        </View>
      ) : null}

      {downloadBars.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Android APK downloads</Text>
          <View style={{ marginTop: spacing.md }}>
            <BarChart
              data={downloadBars}
              barWidth={days > 30 ? 4 : 10}
              spacing={days > 30 ? 3 : 6}
              height={130}
              yAxisColor={colors.border}
              xAxisColor={colors.border}
              yAxisTextStyle={{ color: colors.muted, fontSize: 10 }}
              xAxisLabelTextStyle={{ color: colors.muted, fontSize: 9 }}
              noOfSections={3}
            />
          </View>
        </View>
      ) : null}

      {pie.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Application outcomes (all users)</Text>
          <View style={{ alignItems: "center", marginTop: spacing.md }}>
            <PieChart data={pie} donut radius={85} innerRadius={50} innerCircleColor={colors.surfaceSecondary} />
          </View>
          <View style={styles.legend}>
            {pie.map((s) => (
              <View key={s.label} style={styles.legendRow}>
                <View style={[styles.legendDot, { backgroundColor: s.color }]} />
                <Text style={styles.legendText}>{s.label} · {s.value}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {resultBars.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Interview results (all users)</Text>
          <View style={{ marginTop: spacing.md }}>
            <BarChart
              data={resultBars}
              barWidth={32}
              height={140}
              yAxisColor={colors.border}
              xAxisColor={colors.border}
              yAxisTextStyle={{ color: colors.muted, fontSize: 10 }}
              xAxisLabelTextStyle={{ color: colors.muted, fontSize: 10 }}
              noOfSections={3}
            />
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}

function Metric({
  icon,
  label,
  value,
  hint,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  hint?: string;
  onPress?: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable style={styles.stat} onPress={onPress} disabled={!onPress}>
      {icon}
      <Text style={styles.statValue}>{String(value)}</Text>
      <Text style={styles.statLabel}>{label}</Text>
      {hint ? <Text style={styles.statHint}>{hint}</Text> : null}
    </Pressable>
  );
}

function UsersSection({ initialFilter }: { initialFilter: (typeof USER_FILTERS)[number] }) {
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const [filter, setFilter] = useState<(typeof USER_FILTERS)[number]>(initialFilter);
  const [sortLabel, setSortLabel] = useState<(typeof SORT_LABELS)[number]>(
    initialFilter === "Downloaded app" ? "Recently downloaded" : "Newest",
  );
  const [page, setPage] = useState(0);
  const PAGE = 25;

  const { data, isLoading, error } = useQuery<AdminUserPage>({
    queryKey: ["admin", "users", query, filter, sortLabel, page],
    queryFn: () =>
      apiFetch<AdminUserPage>(
        `/admin/users?${new URLSearchParams({
          q: query,
          filter: FILTER_PARAM[filter],
          sort: SORT_PARAM[sortLabel],
          limit: String(PAGE),
          offset: String(page * PAGE),
        }).toString()}`,
      ),
    placeholderData: keepPreviousData,
  });

  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE));

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: spacing.xxxl, gap: spacing.sm }}>
      <View style={{ paddingHorizontal: spacing.xl, paddingTop: spacing.sm, gap: spacing.xs }}>
        <Text style={styles.sub}>{data ? `${data.total} account${data.total === 1 ? "" : "s"}` : "All accounts"}</Text>
        <View style={styles.search}>
          <MagnifyingGlass color={colors.muted} size={18} />
          <TextInput
            placeholder="Search name or email"
            placeholderTextColor={colors.muted}
            value={q}
            onChangeText={(v) => {
              setQ(v);
              setPage(0);
            }}
            style={styles.searchInput}
            testID="admin-users-search"
          />
        </View>
      </View>

      <ChipRow
        options={USER_FILTERS}
        value={filter}
        onChange={(f) => {
          setFilter(f);
          setPage(0);
        }}
        testID="admin-users-filter"
      />
      <ChipRow
        options={SORT_LABELS}
        value={sortLabel}
        onChange={(s) => {
          setSortLabel(s);
          setPage(0);
        }}
        testID="admin-users-sort"
      />

      {isLoading ? (
        <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
      ) : error || !data ? (
        <Text style={styles.err}>{(error as Error)?.message || "Failed to load users"}</Text>
      ) : data.items.length === 0 ? (
        <EmptyState title="No users found" subtitle="Try a different search or filter." />
      ) : (
        <View style={{ paddingHorizontal: spacing.xl, gap: spacing.sm }}>
          {data.items.map((u) => (
            <Pressable
              key={u.user_id}
              style={styles.userCard}
              onPress={() => router.push(`/admin/user/${u.user_id}` as any)}
              testID={`admin-user-${u.user_id}`}
            >
              <View style={[styles.avatarSm, { backgroundColor: colors.brandPrimary }]}>
                <Text style={{ color: colors.onBrandPrimary, fontWeight: "800" }}>
                  {u.name?.[0]?.toUpperCase() ?? "U"}
                </Text>
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs, flexWrap: "wrap" }}>
                  <Text style={styles.itemTitle} numberOfLines={1}>{u.name}</Text>
                  {u.plan === "pro" ? <ProBadge small /> : null}
                  {u.is_admin ? <View style={styles.miniBadge}><Text style={styles.miniBadgeText}>Admin</Text></View> : null}
                  {u.disabled_at ? <View style={[styles.miniBadge, { backgroundColor: colors.error + "22" }]}><Text style={[styles.miniBadgeText, { color: colors.error }]}>Disabled</Text></View> : null}
                </View>
                <Text style={styles.itemBody} numberOfLines={1}>{u.email}</Text>
                <Text style={styles.meta}>
                  Joined {new Date(u.created_at).toLocaleDateString()} · {u.last_active_at ? `Active ${timeAgo(u.last_active_at)}` : "Not active yet"}
                </Text>
                <Text style={styles.meta}>
                  {u.applications} apps · {u.rounds} rounds · {u.questions} Qs · {formatBytes(u.storage_bytes)}
                </Text>
              </View>
              <CaretRight color={colors.muted} size={18} />
            </Pressable>
          ))}

          {pages > 1 ? (
            <View style={styles.pager}>
              <Pressable disabled={page === 0} onPress={() => setPage(page - 1)} style={[styles.calNavBtn, page === 0 && { opacity: 0.4 }]}>
                <CaretLeft color={colors.onSurface} size={18} />
              </Pressable>
              <Text style={styles.meta}>Page {page + 1} of {pages}</Text>
              <Pressable disabled={page + 1 >= pages} onPress={() => setPage(page + 1)} style={[styles.calNavBtn, page + 1 >= pages && { opacity: 0.4 }]}>
                <CaretRight color={colors.onSurface} size={18} />
              </Pressable>
            </View>
          ) : null}
        </View>
      )}
    </ScrollView>
  );
}

function AppAccessSection() {
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<(typeof ACCESS_FILTERS)[number]>("Pending");

  const { data, isLoading, error } = useQuery<AdminAccessRequest[]>({
    queryKey: ["admin", "app-access", filter],
    queryFn: () => apiFetch<AdminAccessRequest[]>(`/admin/app-access?filter=${filter.toLowerCase()}`),
    placeholderData: keepPreviousData,
  });

  const decide = useMutation({
    mutationFn: ({ userId, decision }: { userId: string; decision: "approve" | "reject" }) =>
      apiFetch(`/admin/app-access/${encodeURIComponent(userId)}/${decision}`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: spacing.xxxl, gap: spacing.sm }}>
      <ChipRow options={ACCESS_FILTERS} value={filter} onChange={setFilter} />
      {decide.error ? <Text style={styles.err}>{(decide.error as Error).message}</Text> : null}
      {isLoading ? (
        <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
      ) : error || !data ? (
        <Text style={styles.err}>{(error as Error)?.message || "Failed to load requests"}</Text>
      ) : data.length === 0 ? (
        <EmptyState title={filter === "Pending" ? "No pending requests" : "Nothing here yet"} subtitle="App access requests show up here." />
      ) : (
        <View style={{ paddingHorizontal: spacing.xl, gap: spacing.sm }}>
          {data.map((r) => (
            <View key={r.user_id} style={styles.card}>
              <Pressable onPress={() => router.push(`/admin/user/${r.user_id}` as any)}>
                <Text style={styles.itemTitle}>{r.name}</Text>
                <Text style={styles.itemBody}>{r.email}</Text>
              </Pressable>
              {r.note ? <Text style={styles.itemBody}>“{r.note}”</Text> : null}
              <Text style={styles.meta}>
                Status: {r.status}{r.requested_at ? ` · requested ${timeAgo(r.requested_at)}` : ""}
              </Text>
              <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs }}>
                {r.status !== "approved" ? (
                  <Pressable
                    style={styles.smallPrimary}
                    disabled={decide.isPending}
                    onPress={() => decide.mutate({ userId: r.user_id, decision: "approve" })}
                  >
                    <CheckCircle color={colors.onBrandPrimary} size={15} weight="bold" />
                    <Text style={{ color: colors.onBrandPrimary, fontWeight: "700", fontSize: fontSize.sm }}>Approve</Text>
                  </Pressable>
                ) : null}
                {r.status !== "rejected" ? (
                  <Pressable
                    style={styles.smallSecondary}
                    disabled={decide.isPending}
                    onPress={() => decide.mutate({ userId: r.user_id, decision: "reject" })}
                  >
                    <XCircle color={colors.onSurface} size={15} weight="bold" />
                    <Text style={{ color: colors.onSurface, fontWeight: "700", fontSize: fontSize.sm }}>
                      {r.status === "approved" ? "Revoke" : "Reject"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function MessagesSection() {
  const styles = useStyles();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<(typeof MSG_FILTERS)[number]>("Unread");
  const [toDelete, setToDelete] = useState<AdminMessage | null>(null);

  const { data, isLoading, error } = useQuery<AdminMessage[]>({
    queryKey: ["admin", "messages", filter],
    queryFn: () => apiFetch<AdminMessage[]>(`/admin/messages?filter=${filter === "Unread" ? "unread" : "all"}`),
    placeholderData: keepPreviousData,
  });

  const mark = useMutation({
    mutationFn: (m: AdminMessage) =>
      apiFetch(`/admin/messages/${encodeURIComponent(m.message_id)}/read`, {
        method: "POST",
        body: JSON.stringify({ read: !m.read_at }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });

  const remove = useMutation({
    mutationFn: (m: AdminMessage) =>
      apiFetch(`/admin/messages/${encodeURIComponent(m.message_id)}`, { method: "DELETE" }),
    onSuccess: () => {
      setToDelete(null);
      qc.invalidateQueries({ queryKey: ["admin"] });
    },
  });

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: spacing.xxxl, gap: spacing.sm }}>
      <ChipRow options={MSG_FILTERS} value={filter} onChange={setFilter} />
      {isLoading ? (
        <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
      ) : error || !data ? (
        <Text style={styles.err}>{(error as Error)?.message || "Failed to load messages"}</Text>
      ) : data.length === 0 ? (
        <EmptyState title={filter === "Unread" ? "Inbox zero" : "No messages yet"} subtitle="Contact messages appear here." />
      ) : (
        <View style={{ paddingHorizontal: spacing.xl, gap: spacing.sm }}>
          {data.map((m) => (
            <View key={m.message_id} style={[styles.card, !m.read_at && { borderColor: colors.brandPrimary }]}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={styles.itemTitle}>{m.name}</Text>
                <View style={styles.miniBadge}><Text style={styles.miniBadgeText}>{m.topic}</Text></View>
              </View>
              <Pressable onPress={() => Linking.openURL(`mailto:${encodeURIComponent(m.email)}`)}>
                <Text style={{ color: colors.brandPrimary, fontSize: fontSize.sm, fontWeight: "600" }}>{m.email}</Text>
              </Pressable>
              <Text style={styles.itemBody}>{m.message}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: spacing.xs }}>
                <Text style={styles.meta}>{dateTime(m.created_at)}</Text>
                <View style={{ flexDirection: "row", gap: spacing.md }}>
                  <Pressable onPress={() => mark.mutate(m)} hitSlop={8}>
                    {m.read_at ? <Envelope color={colors.muted} size={20} /> : <EnvelopeOpen color={colors.brandPrimary} size={20} />}
                  </Pressable>
                  <Pressable onPress={() => setToDelete(m)} hitSlop={8}>
                    <Trash color={colors.error} size={20} />
                  </Pressable>
                </View>
              </View>
            </View>
          ))}
        </View>
      )}
      <ConfirmSheet
        visible={!!toDelete}
        title="Delete this message?"
        message="It's removed permanently."
        busy={remove.isPending}
        onCancel={() => setToDelete(null)}
        onConfirm={() => toDelete && remove.mutate(toDelete)}
      />
    </ScrollView>
  );
}

function AuditSection() {
  const styles = useStyles();
  const { colors } = useTheme();
  const { data, isLoading, error } = useQuery<AdminAuditEntry[]>({
    queryKey: ["admin", "audit"],
    queryFn: () => apiFetch<AdminAuditEntry[]>("/admin/audit"),
  });

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.sm }}>
      {isLoading ? (
        <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
      ) : error || !data ? (
        <Text style={styles.err}>{(error as Error)?.message || "Failed to load audit log"}</Text>
      ) : data.length === 0 ? (
        <EmptyState title="No admin actions yet" subtitle="Admin actions are recorded here." />
      ) : (
        <View style={styles.card}>
          {data.map((e, i) => (
            <View key={e.entry_id} style={i > 0 ? { borderTopWidth: 1, borderColor: colors.divider, paddingTop: spacing.sm, marginTop: spacing.sm } : undefined}>
              <Text style={styles.itemTitle}>
                {ACTION_LABELS[e.action] ?? e.action}{e.target_email ? ` · ${e.target_email}` : ""}
              </Text>
              <Text style={styles.meta}>
                by {e.admin_email}{e.detail ? ` · ${e.detail}` : ""}
              </Text>
              <Text style={styles.meta}>{dateTime(e.created_at)}</Text>
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function AnnounceSection() {
  const styles = useStyles();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [link, setLink] = useState("/search");
  const [sent, setSent] = useState<string | null>(null);

  const send = useMutation({
    mutationFn: () =>
      apiFetch("/admin/announcements", {
        method: "POST",
        body: JSON.stringify({ title: title.trim(), body: body.trim(), link: link.trim() }),
      }),
    onSuccess: () => {
      setSent("Feature announcement sent to all users.");
      setTitle("");
      setBody("");
      qc.invalidateQueries({ queryKey: ["notifications"] });
      qc.invalidateQueries({ queryKey: ["admin", "audit"] });
    },
  });

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.md }}>
      <View style={styles.card}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
          <Sparkle color={colors.brandPrimary} size={20} weight="fill" />
          <Text style={styles.cardTitle}>Broadcast new feature notification</Text>
        </View>
        <Text style={styles.itemBody}>
          Send an in-app announcement to all active users (respects their “New features & updates” preference).
        </Text>
        <Field label="Title *" value={title} onChangeText={setTitle} placeholder="e.g. Interview Calendar is live" testID="announce-title" />
        <Field label="Description" value={body} onChangeText={setBody} multiline placeholder="What's new and where to find it" testID="announce-body" />
        <Field label="In-app link (optional)" value={link} onChangeText={setLink} autoCapitalize="none" placeholder="/search or /pro" testID="announce-link" />
        {send.error ? <Text style={styles.err}>{(send.error as Error).message}</Text> : null}
        {sent ? <Text style={{ color: colors.success, fontWeight: "600", fontSize: fontSize.sm }}>{sent}</Text> : null}
        <Pressable
          style={[styles.primaryBtn, (!title.trim() || send.isPending) && { opacity: 0.5 }]}
          disabled={!title.trim() || send.isPending}
          onPress={() => {
            setSent(null);
            send.mutate();
          }}
          testID="announce-submit"
        >
          {send.isPending ? (
            <ActivityIndicator color={colors.onBrandPrimary} />
          ) : (
            <Text style={styles.primaryBtnText}>Send announcement</Text>
          )}
        </Pressable>
      </View>
    </ScrollView>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm },
  back: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  title: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface },
  sub: { fontSize: fontSize.sm, color: c.muted },
  adminPill: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: c.brandTertiary, paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radius.pill },
  adminPillText: { color: c.onBrandTertiary, fontWeight: "700", fontSize: 12 },
  tabChip: { height: 34, paddingHorizontal: spacing.md, borderRadius: radius.pill, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  sectionTitle: { fontSize: fontSize.sm, color: c.muted, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md },
  stat: { width: "47%", backgroundColor: c.surfaceSecondary, padding: spacing.md, borderRadius: radius.lg, gap: 3, borderWidth: 1, borderColor: c.border },
  statValue: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface, marginTop: spacing.xs },
  statLabel: { fontSize: fontSize.sm, color: c.muted, fontWeight: "600" },
  statHint: { fontSize: 11, color: c.muted },
  card: { backgroundColor: c.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, padding: spacing.lg, gap: spacing.sm },
  cardTitle: { fontSize: fontSize.base, fontWeight: "800", color: c.onSurface },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md, marginTop: spacing.sm },
  legendRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { fontSize: fontSize.sm, color: c.onSurface },
  search: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: c.surfaceTertiary, borderRadius: radius.pill, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderWidth: 1, borderColor: c.border },
  searchInput: { flex: 1, color: c.onSurface, fontSize: fontSize.base },
  userCard: { flexDirection: "row", alignItems: "center", gap: spacing.md, backgroundColor: c.surfaceSecondary, padding: spacing.md, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border },
  avatarSm: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  itemTitle: { fontSize: fontSize.base, fontWeight: "700", color: c.onSurface },
  itemBody: { fontSize: fontSize.sm, color: c.onSurfaceSecondary },
  meta: { fontSize: 11, color: c.muted },
  miniBadge: { backgroundColor: c.brandTertiary, paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.pill },
  miniBadgeText: { fontSize: 10, fontWeight: "700", color: c.onBrandTertiary },
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.md, marginTop: spacing.sm },
  calNavBtn: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: c.surfaceTertiary },
  smallPrimary: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: c.brandPrimary, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill },
  smallSecondary: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: c.surfaceTertiary, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill },
  primaryBtn: { backgroundColor: c.brandPrimary, borderRadius: radius.pill, paddingVertical: spacing.md, alignItems: "center" },
  primaryBtnText: { color: c.onBrandPrimary, fontWeight: "700", fontSize: fontSize.base },
  err: { color: c.error, paddingHorizontal: spacing.xl, fontSize: fontSize.sm, fontWeight: "600" },
}));
