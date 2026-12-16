import React, { useCallback, useMemo, useState } from "react";
import { View, Text, FlatList, Pressable, ActivityIndicator, TextInput, RefreshControl } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MagnifyingGlass, PencilSimple, Plus } from "phosphor-react-native";

import { apiFetch } from "@/src/api";
import { StatusBadge } from "@/src/components/StatusBadge";
import { EmptyState } from "@/src/components/EmptyState";
import { ChipRow } from "@/src/components/ChipRow";
import { DIFFICULTY_LEVELS, QUESTION_CATEGORIES } from "@/src/constants";
import type { Application, Question, Round } from "@/src/types";
import { makeStyles, spacing, radius, fontSize, useTheme } from "@/src/theme";

const CATEGORY_FILTER = ["All", ...QUESTION_CATEGORIES] as const;
const DIFFICULTY_FILTER = ["All", ...DIFFICULTY_LEVELS] as const;

export default function QuestionsScreen() {
  const insets = useSafeAreaInsets();
  const styles = useStyles();
  const { colors } = useTheme();
  const router = useRouter();
  const qc = useQueryClient();
  const [category, setCategory] = useState<(typeof CATEGORY_FILTER)[number]>("All");
  const [difficulty, setDifficulty] = useState<(typeof DIFFICULTY_FILTER)[number]>("All");
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const { data, isLoading, refetch, isRefetching } = useQuery<Question[]>({
    queryKey: ["questions", category, difficulty, q],
    queryFn: () => {
      const sp = new URLSearchParams({ category, difficulty, q });
      return apiFetch<Question[]>(`/questions?${sp.toString()}`);
    },
  });

  const { data: rounds } = useQuery<Round[]>({ queryKey: ["rounds", "all"], queryFn: () => apiFetch<Round[]>("/rounds") });
  const { data: apps } = useQuery<Application[]>({ queryKey: ["apps", "all"], queryFn: () => apiFetch<Application[]>("/applications") });

  const labelFor = useMemo(() => {
    const r = new Map((rounds ?? []).map((x) => [x.round_id, `${x.company_name} · R${x.round_number} ${x.round_name}`]));
    const a = new Map((apps ?? []).map((x) => [x.application_id, x.company_name]));
    return (qn: Question) => (qn.round_id && r.get(qn.round_id)) || (qn.application_id && a.get(qn.application_id)) || "General";
  }, [rounds, apps]);

  useFocusEffect(
    useCallback(() => {
      qc.invalidateQueries({ queryKey: ["questions"] });
    }, [qc]),
  );

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Question bank</Text>
          <Pressable style={styles.addBtn} onPress={() => router.push("/question/new" as any)} testID="questions-add-btn">
            <Plus color={colors.onBrandPrimary} size={16} weight="bold" />
            <Text style={{ color: colors.onBrandPrimary, fontWeight: "700", fontSize: fontSize.sm }}>Add</Text>
          </Pressable>
        </View>
        <View style={styles.search}>
          <MagnifyingGlass color={colors.muted} size={18} />
          <TextInput
            placeholder="Search questions, answers or notes"
            placeholderTextColor={colors.muted}
            value={q}
            onChangeText={setQ}
            style={styles.searchInput}
            testID="questions-search"
          />
        </View>
      </View>
      <ChipRow options={CATEGORY_FILTER} value={category} onChange={setCategory} testID="questions-category" />
      <ChipRow options={DIFFICULTY_FILTER} value={difficulty} onChange={setDifficulty} testID="questions-difficulty" />

      {isLoading ? (
        <ActivityIndicator color={colors.brandPrimary} style={{ marginTop: spacing.xl }} />
      ) : (data?.length ?? 0) === 0 ? (
        <EmptyState
          title="No questions yet"
          subtitle="Log questions you were asked to build your personal prep bank."
          actionLabel="Add question"
          onAction={() => router.push("/question/new" as any)}
          testID="questions-empty"
        />
      ) : (
        <FlatList
          data={data!}
          keyExtractor={(i) => i.question_id}
          contentContainerStyle={{ paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing.xxxl }}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={colors.brandPrimary} />}
          renderItem={({ item }) => {
            const isOpen = !!expanded[item.question_id];
            return (
              <Pressable
                style={styles.card}
                onPress={() => setExpanded((e) => ({ ...e, [item.question_id]: !isOpen }))}
                testID={`question-${item.question_id}`}
              >
                <View style={styles.rowBetween}>
                  <Text style={styles.category}>{item.category}</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                    <StatusBadge status={item.difficulty || "Medium"} kind="difficulty" />
                    <Pressable
                      onPress={() => router.push(`/question/new?id=${item.question_id}` as any)}
                      hitSlop={8}
                      testID={`edit-question-${item.question_id}`}
                    >
                      <PencilSimple color={colors.muted} size={18} />
                    </Pressable>
                  </View>
                </View>
                <Text style={styles.question}>{item.question}</Text>
                <Text style={styles.context}>{labelFor(item)}</Text>
                {item.tags && item.tags.length > 0 ? (
                  <View style={styles.tagRow}>
                    {item.tags.map((t) => (
                      <View key={t} style={styles.tagPill}><Text style={styles.tagText}>#{t}</Text></View>
                    ))}
                  </View>
                ) : null}
                {isOpen && item.answer ? <Text style={styles.answer}>{item.answer}</Text> : null}
                {isOpen && item.notes ? <Text style={styles.notes}>Notes: {item.notes}</Text> : null}
                {item.answer || item.notes ? <Text style={styles.expand}>{isOpen ? "Hide answer" : "View answer"}</Text> : null}
              </Pressable>
            );
          }}
          ItemSeparatorComponent={() => <View style={{ height: spacing.md }} />}
        />
      )}
    </View>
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
  search: {
    flexDirection: "row", alignItems: "center", gap: spacing.sm,
    backgroundColor: c.surfaceTertiary, borderRadius: radius.pill, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
    borderWidth: 1, borderColor: c.border,
  },
  searchInput: { flex: 1, color: c.onSurface, fontSize: fontSize.base },
  card: {
    backgroundColor: c.surfaceSecondary, padding: spacing.lg, borderRadius: radius.lg,
    borderWidth: 1, borderColor: c.border, gap: spacing.sm,
  },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  category: { fontSize: fontSize.sm, color: c.brandPrimary, fontWeight: "700" },
  question: { fontSize: fontSize.base, color: c.onSurface, fontWeight: "600", lineHeight: 20 },
  context: { fontSize: fontSize.sm, color: c.muted },
  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  tagPill: { backgroundColor: c.surfaceTertiary, paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill },
  tagText: { fontSize: 11, color: c.onSurfaceSecondary, fontWeight: "600" },
  answer: { fontSize: fontSize.base, color: c.onSurfaceSecondary, lineHeight: 20 },
  notes: { fontSize: fontSize.sm, color: c.muted, lineHeight: 18 },
  expand: { fontSize: fontSize.sm, color: c.brandSecondary, fontWeight: "600" },
}));
