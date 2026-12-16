import React, { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, FlatList, Pressable, TextInput, ActivityIndicator, RefreshControl, ScrollView } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CalendarBlank, CaretLeft, CaretRight, ListBullets, MagnifyingGlass, Plus, VideoCamera } from "phosphor-react-native";

import { apiFetch } from "@/src/api";
import { StatusBadge } from "@/src/components/StatusBadge";
import { EmptyState } from "@/src/components/EmptyState";
import { ChipRow } from "@/src/components/ChipRow";
import type { Round } from "@/src/types";
import { formatDate, parseIsoDate, toIsoDate, todayLocal } from "@/src/util";
import { makeStyles, spacing, radius, fontSize, useTheme, statusColor } from "@/src/theme";

const FILTERS = ["All", "Upcoming", "Completed", "Rescheduled", "Cancelled"] as const;
type Filter = (typeof FILTERS)[number];
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function startOfWeek(d: Date): Date {
  const x = new Date(d);
  x.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return x;
}

function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(d.getDate() + n);
  return x;
}

export default function InterviewsScreen() {
  const insets = useSafeAreaInsets();
  const styles = useStyles();
  const { colors } = useTheme();
  const router = useRouter();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ filter?: string; view?: string }>();
  const initialFilter = FILTERS.includes(params.filter as Filter) ? (params.filter as Filter) : "Upcoming";
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [view, setView] = useState<"list" | "calendar">(params.view === "calendar" ? "calendar" : "list");
  const [q, setQ] = useState("");

  useEffect(() => {
    if (params.filter && FILTERS.includes(params.filter as Filter)) setFilter(params.filter as Filter);
  }, [params.filter]);

  const { data, isLoading, refetch, isRefetching } = useQuery<Round[]>({
    queryKey: ["rounds", filter, q],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (q.trim()) sp.set("q", q.trim());
      if (filter === "Upcoming") {
        sp.set("upcoming", "true");
        sp.set("today", todayLocal());
      } else if (filter !== "All") {
        sp.set("status", filter);
      }
      return apiFetch<Round[]>(`/rounds?${sp.toString()}`);
    },
    enabled: view === "list",
  });

  useFocusEffect(
    useCallback(() => {
      qc.invalidateQueries({ queryKey: ["rounds"] });
    }, [qc]),
  );

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Interviews</Text>
          <Pressable style={styles.addBtn} onPress={() => router.push("/round/new" as any)} testID="interviews-schedule-btn">
            <Plus color={colors.onBrandPrimary} size={16} weight="bold" />
            <Text style={{ color: colors.onBrandPrimary, fontWeight: "700", fontSize: fontSize.sm }}>Schedule</Text>
          </Pressable>
        </View>

        <View style={styles.segment}>
          <Pressable
            onPress={() => setView("list")}
            style={[styles.segBtn, view === "list" && { backgroundColor: colors.brandPrimary }]}
            testID="interviews-view-list"
          >
            <ListBullets size={16} color={view === "list" ? colors.onBrandPrimary : colors.onSurface} />
            <Text style={{ color: view === "list" ? colors.onBrandPrimary : colors.onSurface, fontWeight: "700" }}>List</Text>
          </Pressable>
          <Pressable
            onPress={() => setView("calendar")}
            style={[styles.segBtn, view === "calendar" && { backgroundColor: colors.brandPrimary }]}
            testID="interviews-view-calendar"
          >
            <CalendarBlank size={16} color={view === "calendar" ? colors.onBrandPrimary : colors.onSurface} />
            <Text style={{ color: view === "calendar" ? colors.onBrandPrimary : colors.onSurface, fontWeight: "700" }}>Calendar</Text>
          </Pressable>
        </View>
      </View>

      {view === "list" ? (
        <>
          <View style={{ paddingHorizontal: spacing.xl, paddingTop: spacing.sm }}>
            <View style={styles.search}>
              <MagnifyingGlass color={colors.muted} size={18} />
              <TextInput
                placeholder="Search company, role, round or interviewer"
                placeholderTextColor={colors.muted}
                value={q}
                onChangeText={setQ}
                style={styles.searchInput}
                testID="interviews-search"
              />
            </View>
          </View>
          <ChipRow options={FILTERS} value={filter} onChange={setFilter} testID="interviews-filter" />
          {isLoading ? (
            <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
          ) : (data?.length ?? 0) === 0 ? (
            <EmptyState title="No interviews" subtitle="Scheduled rounds will appear here." testID="rounds-empty" />
          ) : (
            <FlatList
              data={data!}
              keyExtractor={(i) => i.round_id}
              contentContainerStyle={{ paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing.xxxl }}
              refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={colors.brandPrimary} />}
              renderItem={({ item }) => (
                <Pressable
                  style={styles.card}
                  onPress={() => router.push(`/round/${item.round_id}` as any)}
                  testID={`round-card-${item.round_id}`}
                >
                  <View style={styles.iconBox}><VideoCamera color={colors.brandPrimary} size={22} weight="fill" /></View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.company}>{item.company_name}</Text>
                    <Text style={styles.role}>R{item.round_number} · {item.round_name}</Text>
                    <Text style={styles.meta}>{formatDate(item.interview_date)} {item.interview_time ? `· ${item.interview_time}` : ""}</Text>
                  </View>
                  <StatusBadge status={item.interview_status} kind="interview" />
                </Pressable>
              )}
              ItemSeparatorComponent={() => <View style={{ height: spacing.md }} />}
            />
          )}
        </>
      ) : (
        <CalendarView />
      )}
    </View>
  );
}

function CalendarView() {
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const [mode, setMode] = useState<"month" | "week">("month");
  const [cursor, setCursor] = useState(() => new Date());
  const [selected, setSelected] = useState<string>(todayLocal());

  const days = useMemo(() => {
    if (mode === "week") {
      const s = startOfWeek(cursor);
      return Array.from({ length: 7 }, (_, i) => addDays(s, i));
    }
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const s = startOfWeek(first);
    return Array.from({ length: 42 }, (_, i) => addDays(s, i));
  }, [cursor, mode]);

  const from = toIsoDate(days[0]);
  const to = toIsoDate(days[days.length - 1]);
  const { data, isLoading } = useQuery<Round[]>({
    queryKey: ["rounds", "range", from, to],
    queryFn: () => apiFetch<Round[]>(`/rounds?date_from=${from}&date_to=${to}`),
  });

  const byDay = useMemo(() => {
    const m = new Map<string, Round[]>();
    for (const r of data ?? []) {
      if (!r.interview_date) continue;
      const list = m.get(r.interview_date) ?? [];
      list.push(r);
      m.set(r.interview_date, list);
    }
    return m;
  }, [data]);

  const move = (dir: number) => {
    const d = new Date(cursor);
    if (mode === "week") d.setDate(d.getDate() + 7 * dir);
    else d.setMonth(d.getMonth() + dir, 1);
    setCursor(d);
  };

  const title =
    mode === "month"
      ? cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" })
      : `${days[0].toLocaleDateString(undefined, { day: "numeric", month: "short" })} – ${days[6].toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
  const today = todayLocal();
  const selectedRounds = byDay.get(selected) ?? [];

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.md }}>
      <View style={styles.calCard}>
        <View style={styles.calHead}>
          <Pressable onPress={() => move(-1)} style={styles.calNavBtn} testID="cal-prev"><CaretLeft color={colors.onSurface} size={18} /></Pressable>
          <Text style={styles.calTitle}>{title}</Text>
          <Pressable onPress={() => move(1)} style={styles.calNavBtn} testID="cal-next"><CaretRight color={colors.onSurface} size={18} /></Pressable>
        </View>
        <View style={styles.calModes}>
          <Pressable style={styles.todayChip} onPress={() => { setCursor(new Date()); setSelected(today); }} testID="cal-today">
            <Text style={{ color: colors.onBrandTertiary, fontWeight: "700", fontSize: fontSize.sm }}>Today</Text>
          </Pressable>
          <View style={styles.calModeSeg}>
            {(["month", "week"] as const).map((m) => (
              <Pressable key={m} onPress={() => setMode(m)} style={[styles.calModeBtn, mode === m && { backgroundColor: colors.brandPrimary }]}>
                <Text style={{ color: mode === m ? colors.onBrandPrimary : colors.onSurface, fontWeight: "600", fontSize: fontSize.sm, textTransform: "capitalize" }}>{m}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.calGrid}>
          {DOW.map((d) => (
            <View key={d} style={styles.calDow}><Text style={styles.calDowText}>{d}</Text></View>
          ))}
          {days.map((d) => {
            const iso = toIsoDate(d);
            const items = byDay.get(iso) ?? [];
            const isOther = mode === "month" && d.getMonth() !== cursor.getMonth();
            const isToday = iso === today;
            const isSelected = iso === selected;
            return (
              <Pressable
                key={iso}
                onPress={() => setSelected(iso)}
                style={[
                  styles.calCell,
                  isToday && { borderColor: colors.brandPrimary, borderWidth: 1 },
                  isSelected && { backgroundColor: colors.brandTertiary },
                  isOther && { opacity: 0.45 },
                ]}
              >
                <Text style={[styles.calNum, isSelected && { color: colors.brandPrimary, fontWeight: "800" }]}>{d.getDate()}</Text>
                {items.length > 0 ? (
                  <View style={styles.calDots}>
                    {items.slice(0, 3).map((r) => (
                      <View key={r.round_id} style={[styles.calDot, { backgroundColor: statusColor(colors, r.interview_status, "interview").fg }]} />
                    ))}
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        {isLoading ? <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.sm }} /> : null}
      </View>

      <View style={styles.titleRow}>
        <Text style={styles.dayHeading}>
          {parseIsoDate(selected)?.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
        </Text>
        <Pressable style={styles.dayAddBtn} onPress={() => router.push(`/round/new?date=${selected}` as any)} testID="cal-add-btn">
          <Plus color={colors.onBrandTertiary} size={14} weight="bold" />
          <Text style={{ color: colors.onBrandTertiary, fontWeight: "700", fontSize: fontSize.sm }}>Add</Text>
        </Pressable>
      </View>

      {selectedRounds.length === 0 ? (
        <Text style={{ color: colors.muted }}>No interviews on this day.</Text>
      ) : (
        <View style={{ gap: spacing.md }}>
          {selectedRounds.map((item) => (
            <Pressable
              key={item.round_id}
              style={styles.card}
              onPress={() => router.push(`/round/${item.round_id}` as any)}
            >
              <View style={styles.iconBox}><VideoCamera color={colors.brandPrimary} size={22} weight="fill" /></View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.company}>{item.company_name}</Text>
                <Text style={styles.role}>R{item.round_number} · {item.round_name}</Text>
                <Text style={styles.meta}>{item.interview_time || "Time not set"}</Text>
              </View>
              <StatusBadge status={item.interview_status} kind="interview" />
            </Pressable>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  header: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, gap: spacing.md },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: fontSize.xxl, fontWeight: "800", color: c.onSurface, letterSpacing: -0.5 },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    backgroundColor: c.brandPrimary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
  },
  segment: { flexDirection: "row", backgroundColor: c.surfaceTertiary, borderRadius: radius.pill, padding: 4, gap: 4 },
  segBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.xs, paddingVertical: spacing.sm, borderRadius: radius.pill },
  search: {
    flexDirection: "row", alignItems: "center", gap: spacing.sm,
    backgroundColor: c.surfaceTertiary, borderRadius: radius.pill, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
    borderWidth: 1, borderColor: c.border,
  },
  searchInput: { flex: 1, color: c.onSurface, fontSize: fontSize.base },
  card: {
    flexDirection: "row", gap: spacing.md, alignItems: "center",
    backgroundColor: c.surfaceSecondary, padding: spacing.lg, borderRadius: radius.lg,
    borderWidth: 1, borderColor: c.border,
  },
  iconBox: { width: 44, height: 44, borderRadius: radius.md, backgroundColor: c.brandTertiary, alignItems: "center", justifyContent: "center" },
  company: { fontSize: fontSize.lg, fontWeight: "700", color: c.onSurface },
  role: { fontSize: fontSize.base, color: c.onSurfaceSecondary },
  meta: { fontSize: fontSize.sm, color: c.muted, marginTop: 2 },
  calCard: {
    backgroundColor: c.surfaceSecondary,
    borderRadius: radius.lg,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: c.border,
    gap: spacing.sm,
  },
  calHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  calNavBtn: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: c.surfaceTertiary },
  calTitle: { fontSize: fontSize.lg, fontWeight: "700", color: c.onSurface },
  calModes: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  todayChip: { backgroundColor: c.brandTertiary, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill },
  calModeSeg: { flexDirection: "row", backgroundColor: c.surfaceTertiary, borderRadius: radius.pill, padding: 2 },
  calModeBtn: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill },
  calGrid: { flexDirection: "row", flexWrap: "wrap" },
  calDow: { width: "14.285%", alignItems: "center", paddingVertical: spacing.xs },
  calDowText: { fontSize: 11, fontWeight: "700", color: c.muted },
  calCell: { width: "14.285%", aspectRatio: 1, alignItems: "center", justifyContent: "center", borderRadius: radius.sm, gap: 2 },
  calNum: { fontSize: fontSize.sm, color: c.onSurface, fontWeight: "600" },
  calDots: { flexDirection: "row", gap: 2 },
  calDot: { width: 5, height: 5, borderRadius: 2.5 },
  dayHeading: { fontSize: fontSize.base, fontWeight: "700", color: c.onSurface, flex: 1 },
  dayAddBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    backgroundColor: c.brandTertiary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
  },
}));
