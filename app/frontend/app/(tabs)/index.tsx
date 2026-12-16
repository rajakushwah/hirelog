import React, { useCallback } from "react";
import { View, Text, ScrollView, Pressable, RefreshControl, ActivityIndicator } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PieChart, BarChart } from "react-native-gifted-charts";
import {
  Bell,
  Briefcase,
  Buildings,
  CalendarCheck,
  CalendarPlus,
  Clock,
  ListChecks,
  MagnifyingGlass,
  Plus,
  Trophy,
  VideoCamera,
  XCircle,
} from "phosphor-react-native";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { useUnreadCount } from "@/src/notifications";
import { UpgradeCard } from "@/src/components/Pro";
import { StatusBadge } from "@/src/components/StatusBadge";
import type { DashboardStats } from "@/src/types";
import { formatDate, monthLabel, todayLocal } from "@/src/util";
import { makeStyles, spacing, radius, fontSize, useTheme } from "@/src/theme";

export default function DashboardScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const styles = useStyles();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const { data: unread = 0 } = useUnreadCount(!!user);

  const { data, isLoading, refetch, isRefetching } = useQuery<DashboardStats>({
    queryKey: ["dashboard"],
    queryFn: () => apiFetch<DashboardStats>(`/dashboard/stats?today=${todayLocal()}`),
  });

  useFocusEffect(
    useCallback(() => {
      qc.invalidateQueries({ queryKey: ["dashboard"] });
    }, [qc]),
  );

  const palette = [colors.brandPrimary, colors.brandSecondary, colors.success, colors.warning, colors.error, colors.info];
  const pieData = (data?.status_distribution ?? []).slice(0, 6).map((s, i) => ({
    value: s.count,
    color: palette[i % 6],
    text: String(s.count),
  }));

  const barData = (data?.applications_by_month ?? []).map((m) => ({
    value: m.count,
    label: monthLabel(m.month),
    frontColor: colors.brandPrimary,
  }));
  const maxBar = Math.max(3, ...barData.map((b) => b.value));

  const companyData = (data?.rounds_by_company ?? []).map((c) => ({
    value: c.count,
    label: c.company.length > 8 ? c.company.slice(0, 7) + "…" : c.company,
    frontColor: colors.brandSecondary,
  }));
  const maxCompany = Math.max(3, ...companyData.map((b) => b.value));

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: spacing.xxxl }}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={colors.brandPrimary} />}
        testID="dashboard-scroll"
      >
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.greeting}>Hi, {user?.name?.split(" ")[0] ?? "there"}</Text>
            <Text style={styles.subGreet}>Here is your job-search at a glance</Text>
          </View>
          <View style={styles.headerActions}>
            <Pressable
              style={styles.iconBtn}
              onPress={() => router.push("/search" as any)}
              testID="dashboard-search-btn"
              accessibilityLabel="Search"
            >
              <MagnifyingGlass color={colors.onSurface} size={22} />
            </Pressable>
            <Pressable
              style={styles.iconBtn}
              onPress={() => router.push("/notifications" as any)}
              testID="dashboard-alerts-btn"
              accessibilityLabel="Notifications"
            >
              <Bell color={colors.onSurface} size={22} />
              {unread > 0 ? (
                <View style={[styles.bellBadge, { backgroundColor: colors.error }]}>
                  <Text style={[styles.bellBadgeText, { color: colors.onError }]}>{unread > 99 ? "99+" : unread}</Text>
                </View>
              ) : null}
            </Pressable>
          </View>
        </View>

        {isLoading ? (
          <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
        ) : (
          <>
            <View style={styles.grid}>
              <StatCard icon={<Buildings color={colors.brandPrimary} size={22} weight="fill" />} label="Companies" value={data?.total_companies ?? 0} onPress={() => router.push("/(tabs)/applications" as any)} />
              <StatCard icon={<Briefcase color={colors.brandSecondary} size={22} weight="fill" />} label="Applications" value={data?.total_applications ?? 0} onPress={() => router.push("/(tabs)/applications" as any)} />
              <StatCard icon={<CalendarCheck color={colors.info} size={22} weight="fill" />} label="Upcoming" value={data?.interviews_upcoming ?? 0} onPress={() => router.push("/(tabs)/interviews" as any)} />
              <StatCard icon={<VideoCamera color={colors.brandPrimary} size={22} weight="fill" />} label="Scheduled" value={data?.total_interviews_scheduled ?? 0} onPress={() => router.push("/(tabs)/interviews" as any)} />
              <StatCard icon={<CalendarCheck color={colors.brandSecondary} size={22} weight="fill" />} label="Completed" value={data?.interviews_completed ?? 0} onPress={() => router.push("/(tabs)/interviews?filter=Completed" as any)} />
              <StatCard icon={<Clock color={colors.warning} size={22} weight="fill" />} label="In Progress" value={data?.in_progress ?? 0} onPress={() => router.push("/(tabs)/applications" as any)} />
              <StatCard icon={<Trophy color={colors.success} size={22} weight="fill" />} label="Offers" value={data?.offers ?? 0} onPress={() => router.push("/(tabs)/applications?status=Offer%20Received" as any)} />
              <StatCard icon={<XCircle color={colors.error} size={22} weight="fill" />} label="Rejections" value={data?.rejections ?? 0} onPress={() => router.push("/(tabs)/applications?status=Rejected" as any)} />
            </View>

            <View style={styles.quickGrid}>
              <Pressable style={[styles.quickBtn, { backgroundColor: colors.brandPrimary }]} onPress={() => router.push("/application/new")} testID="quick-add-app">
                <Plus color={colors.onBrandPrimary} size={18} weight="bold" />
                <Text style={{ color: colors.onBrandPrimary, fontWeight: "700", fontSize: fontSize.sm }}>New application</Text>
              </Pressable>
              <Pressable style={[styles.quickBtn, { backgroundColor: colors.brandTertiary }]} onPress={() => router.push("/round/new" as any)} testID="quick-schedule-round">
                <CalendarPlus color={colors.onBrandTertiary} size={18} weight="bold" />
                <Text style={{ color: colors.onBrandTertiary, fontWeight: "700", fontSize: fontSize.sm }}>Schedule round</Text>
              </Pressable>
              <Pressable style={[styles.quickBtn, { backgroundColor: colors.brandTertiary }]} onPress={() => router.push("/(tabs)/applications" as any)} testID="quick-view-apps">
                <ListChecks color={colors.onBrandTertiary} size={18} weight="bold" />
                <Text style={{ color: colors.onBrandTertiary, fontWeight: "700", fontSize: fontSize.sm }}>View apps</Text>
              </Pressable>
              <Pressable style={[styles.quickBtn, { backgroundColor: colors.brandTertiary }]} onPress={() => router.push("/(tabs)/interviews" as any)} testID="quick-view-interviews">
                <CalendarCheck color={colors.onBrandTertiary} size={18} weight="bold" />
                <Text style={{ color: colors.onBrandTertiary, fontWeight: "700", fontSize: fontSize.sm }}>View interviews</Text>
              </Pressable>
            </View>

            {data?.analytics_locked ? (
              <View style={{ paddingHorizontal: spacing.xl, marginTop: spacing.lg }}>
                <UpgradeCard
                  title="Charts and analytics are part of Pro"
                  text="See your status breakdown, applications by month and interview rounds by company."
                />
              </View>
            ) : null}

            {pieData.length > 0 && (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Status distribution</Text>
                <View style={{ alignItems: "center", marginTop: spacing.md }}>
                  <PieChart data={pieData} donut radius={90} innerRadius={55} innerCircleColor={colors.surfaceSecondary} />
                </View>
                <View style={styles.legend}>
                  {(data?.status_distribution ?? []).slice(0, 6).map((s, i) => (
                    <View key={s.status} style={styles.legendRow}>
                      <View style={[styles.legendDot, { backgroundColor: pieData[i]?.color }]} />
                      <Text style={styles.legendText}>{s.status} · {s.count}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {barData.length > 0 && (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Applications by month</Text>
                <View style={{ marginTop: spacing.md }}>
                  <BarChart
                    data={barData}
                    barWidth={28}
                    height={160}
                    frontColor={colors.brandPrimary}
                    yAxisColor={colors.border}
                    xAxisColor={colors.border}
                    yAxisTextStyle={{ color: colors.muted, fontSize: 10 }}
                    xAxisLabelTextStyle={{ color: colors.muted, fontSize: 10 }}
                    noOfSections={3}
                    maxValue={Math.ceil(maxBar / 3) * 3}
                    stepValue={Math.ceil(maxBar / 3)}
                  />
                </View>
              </View>
            )}

            {companyData.length > 0 && (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Interview rounds by company</Text>
                <View style={{ marginTop: spacing.md }}>
                  <BarChart
                    data={companyData}
                    barWidth={28}
                    height={160}
                    frontColor={colors.brandSecondary}
                    yAxisColor={colors.border}
                    xAxisColor={colors.border}
                    yAxisTextStyle={{ color: colors.muted, fontSize: 10 }}
                    xAxisLabelTextStyle={{ color: colors.muted, fontSize: 10 }}
                    noOfSections={3}
                    maxValue={Math.ceil(maxCompany / 3) * 3}
                    stepValue={Math.ceil(maxCompany / 3)}
                  />
                </View>
              </View>
            )}

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Upcoming interviews</Text>
              {(data?.upcoming_rounds?.length ?? 0) === 0 ? (
                <Text style={styles.emptySub}>No interviews scheduled. Add a round to an application to see it here.</Text>
              ) : (
                <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
                  {data!.upcoming_rounds.map((r) => (
                    <Pressable
                      key={r.round_id}
                      style={styles.upcomingRow}
                      onPress={() => router.push(`/round/${r.round_id}` as any)}
                      testID={`dashboard-upcoming-${r.round_id}`}
                    >
                      <View style={styles.upIcon}>
                        <VideoCamera color={colors.brandPrimary} size={20} weight="fill" />
                      </View>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.upCompany} numberOfLines={1}>{r.company_name}</Text>
                        <Text style={styles.upRole} numberOfLines={1}>R{r.round_number} · {r.round_name}</Text>
                        <Text style={styles.upMeta}>{formatDate(r.interview_date)}{r.interview_time ? ` · ${r.interview_time}` : ""}</Text>
                      </View>
                      <StatusBadge status={r.interview_status} kind="interview" />
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

function StatCard({
  icon,
  label,
  value,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  onPress?: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable style={styles.stat} onPress={onPress} testID={`stat-${label.toLowerCase()}`}>
      <View style={styles.statIcon}>{icon}</View>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.md,
  },
  headerActions: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: c.surfaceSecondary,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: "center",
    justifyContent: "center",
  },
  bellBadge: {
    position: "absolute",
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  bellBadgeText: { fontSize: 10, fontWeight: "800" },
  greeting: { fontSize: fontSize.xxl, fontWeight: "800", color: c.onSurface, letterSpacing: -0.5 },
  subGreet: { fontSize: fontSize.base, color: c.muted, marginTop: spacing.xs },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md, paddingHorizontal: spacing.xl },
  stat: {
    width: "47%",
    backgroundColor: c.surfaceSecondary,
    padding: spacing.lg,
    borderRadius: radius.lg,
    gap: spacing.xs,
    borderWidth: 1,
    borderColor: c.border,
  },
  statIcon: { marginBottom: spacing.sm },
  statValue: { fontSize: fontSize.xxl, fontWeight: "800", color: c.onSurface },
  statLabel: { fontSize: fontSize.sm, color: c.muted, fontWeight: "600" },
  card: {
    marginHorizontal: spacing.xl,
    marginTop: spacing.lg,
    backgroundColor: c.surfaceSecondary,
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: c.border,
  },
  cardTitle: { fontSize: fontSize.lg, fontWeight: "700", color: c.onSurface },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md, marginTop: spacing.md },
  legendRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { fontSize: fontSize.sm, color: c.onSurface },
  quickGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    marginTop: spacing.lg,
  },
  quickBtn: {
    width: "47%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.pill,
  },
  emptySub: { fontSize: fontSize.base, color: c.muted, marginTop: spacing.sm },
  upcomingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: c.surfaceTertiary,
    padding: spacing.md,
    borderRadius: radius.md,
  },
  upIcon: { width: 38, height: 38, borderRadius: radius.md, backgroundColor: c.brandTertiary, alignItems: "center", justifyContent: "center" },
  upCompany: { fontSize: fontSize.base, fontWeight: "700", color: c.onSurface },
  upRole: { fontSize: fontSize.sm, color: c.onSurfaceSecondary },
  upMeta: { fontSize: fontSize.sm, color: c.muted },
}));
