import React, { useDeferredValue, useState } from "react";
import { View, Text, ScrollView, Pressable, TextInput, ActivityIndicator } from "react-native";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowLeft, Briefcase, ChatCircleText, MagnifyingGlass, VideoCamera, X } from "phosphor-react-native";

import { apiFetch } from "@/src/api";
import { goBack } from "@/src/nav";
import { StatusBadge } from "@/src/components/StatusBadge";
import { EmptyState } from "@/src/components/EmptyState";
import type { Application, Question, Round } from "@/src/types";
import { formatDate } from "@/src/util";
import { makeStyles, spacing, radius, fontSize, useTheme } from "@/src/theme";

export default function SearchScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const enabled = query.length >= 2;

  const { data, isFetching, error } = useQuery({
    queryKey: ["search", query],
    queryFn: async () => {
      const p = `q=${encodeURIComponent(query)}&limit=20`;
      const [apps, rounds, questions] = await Promise.all([
        apiFetch<Application[]>(`/applications?${p}`),
        apiFetch<Round[]>(`/rounds?${p}`),
        apiFetch<Question[]>(`/questions?${p}`),
      ]);
      return { apps, rounds, questions };
    },
    enabled,
    placeholderData: keepPreviousData,
  });

  const empty = data && !data.apps.length && !data.rounds.length && !data.questions.length;

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack(router, "/(tabs)")} style={styles.back} testID="search-back">
          <ArrowLeft color={colors.onSurface} size={22} />
        </Pressable>
        <Text style={styles.title}>Search</Text>
      </View>

      <View style={styles.searchWrap}>
        <View style={styles.searchBox}>
          <MagnifyingGlass color={colors.muted} size={18} />
          <TextInput
            autoFocus
            placeholder="Companies, roles, interviewers, questions…"
            placeholderTextColor={colors.muted}
            value={q}
            onChangeText={setQ}
            maxLength={200}
            style={styles.searchInput}
            testID="global-search-input"
          />
          {q.length > 0 ? (
            <Pressable onPress={() => setQ("")} hitSlop={8} testID="global-search-clear">
              <X color={colors.muted} size={16} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {!enabled ? (
        <EmptyState title="Search everything" subtitle="Type at least 2 characters to search across applications, rounds and questions." testID="search-prompt" />
      ) : error ? (
        <Text style={styles.err}>{(error as Error).message}</Text>
      ) : !data && isFetching ? (
        <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
      ) : empty ? (
        <EmptyState title="No results" subtitle={`Nothing matched “${query}”.`} testID="search-empty" />
      ) : data ? (
        <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.lg }}>
          {data.apps.length > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <Text style={styles.sectionTitle}>Applications ({data.apps.length})</Text>
              {data.apps.map((a) => (
                <Pressable
                  key={a.application_id}
                  style={styles.card}
                  onPress={() => router.push(`/application/${a.application_id}` as any)}
                  testID={`search-app-${a.application_id}`}
                >
                  <View style={styles.iconBox}>
                    <Briefcase color={colors.brandPrimary} size={20} weight="fill" />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.primary} numberOfLines={1}>{a.company_name}</Text>
                    <Text style={styles.secondary} numberOfLines={1}>{a.job_role}</Text>
                  </View>
                  <StatusBadge status={a.application_status} kind="application" />
                </Pressable>
              ))}
            </View>
          ) : null}

          {data.rounds.length > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <Text style={styles.sectionTitle}>Interview rounds ({data.rounds.length})</Text>
              {data.rounds.map((r) => (
                <Pressable
                  key={r.round_id}
                  style={styles.card}
                  onPress={() => router.push(`/round/${r.round_id}` as any)}
                  testID={`search-round-${r.round_id}`}
                >
                  <View style={styles.iconBox}>
                    <VideoCamera color={colors.brandPrimary} size={20} weight="fill" />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.primary} numberOfLines={1}>{r.company_name}</Text>
                    <Text style={styles.secondary} numberOfLines={1}>R{r.round_number} · {r.round_name}</Text>
                    <Text style={styles.meta}>{formatDate(r.interview_date)}</Text>
                  </View>
                  <StatusBadge status={r.interview_status} kind="interview" />
                </Pressable>
              ))}
            </View>
          ) : null}

          {data.questions.length > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <Text style={styles.sectionTitle}>Questions ({data.questions.length})</Text>
              {data.questions.map((x) => (
                <Pressable
                  key={x.question_id}
                  style={styles.card}
                  onPress={() => router.push(`/question/new?id=${x.question_id}` as any)}
                  testID={`search-question-${x.question_id}`}
                >
                  <View style={styles.iconBox}>
                    <ChatCircleText color={colors.brandPrimary} size={20} weight="fill" />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.primary} numberOfLines={2}>{x.question}</Text>
                    <Text style={styles.meta}>{x.category}</Text>
                  </View>
                  <StatusBadge status={x.difficulty} kind="difficulty" />
                </Pressable>
              ))}
            </View>
          ) : null}
        </ScrollView>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm },
  back: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  title: { fontSize: fontSize.xxl, fontWeight: "800", color: c.onSurface, letterSpacing: -0.5 },
  searchWrap: { paddingHorizontal: spacing.xl, paddingBottom: spacing.sm },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: c.surfaceTertiary,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: c.border,
  },
  searchInput: { flex: 1, color: c.onSurface, fontSize: fontSize.base },
  sectionTitle: { fontSize: fontSize.sm, color: c.muted, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: c.surfaceSecondary,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: c.border,
  },
  iconBox: { width: 40, height: 40, borderRadius: radius.md, backgroundColor: c.brandTertiary, alignItems: "center", justifyContent: "center" },
  primary: { fontSize: fontSize.base, fontWeight: "700", color: c.onSurface },
  secondary: { fontSize: fontSize.base, color: c.onSurfaceSecondary },
  meta: { fontSize: fontSize.sm, color: c.muted },
  err: { color: c.error, paddingHorizontal: spacing.xl, marginTop: spacing.md },
}));
