import React, { useEffect, useState } from "react";
import { View, Text, ScrollView, Pressable, ActivityIndicator, KeyboardAvoidingView, Platform } from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Trash } from "phosphor-react-native";

import { apiFetch } from "@/src/api";
import { goBack } from "@/src/nav";
import { Field } from "@/src/components/Field";
import { ChipRow } from "@/src/components/ChipRow";
import { ConfirmSheet } from "@/src/components/ConfirmSheet";
import { DIFFICULTY_LEVELS, QUESTION_CATEGORIES } from "@/src/constants";
import type { Question, Round } from "@/src/types";
import { makeStyles, spacing, radius, fontSize, useTheme } from "@/src/theme";

export default function QuestionForm() {
  const { id, round_id } = useLocalSearchParams<{ id?: string; round_id?: string }>();
  const isEdit = !!id;
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const [form, setForm] = useState<any>({
    round_id: round_id || null,
    application_id: null,
    question: "",
    answer: "",
    category: "Other",
    difficulty: "Medium",
    tagsText: "",
    notes: "",
  });

  const { data: existing, isLoading } = useQuery<Question>({
    queryKey: ["question", id],
    queryFn: () => apiFetch<Question>(`/questions/${id}`),
    enabled: isEdit,
  });

  const { data: rounds } = useQuery<Round[]>({
    queryKey: ["rounds", "picker"],
    queryFn: () => apiFetch<Round[]>("/rounds"),
  });

  useEffect(() => {
    if (existing) {
      setForm({
        round_id: existing.round_id ?? null,
        application_id: existing.application_id ?? null,
        question: existing.question ?? "",
        answer: existing.answer ?? "",
        category: existing.category ?? "Other",
        difficulty: existing.difficulty ?? "Medium",
        tagsText: (existing.tags ?? []).join(", "),
        notes: existing.notes ?? "",
      });
    }
  }, [existing]);

  const save = useMutation({
    mutationFn: () => {
      const tags = [
        ...new Set(
          String(form.tagsText || "")
            .split(",")
            .map((t: string) => t.trim().replace(/^#/, ""))
            .filter(Boolean),
        ),
      ];
      const payload = {
        round_id: form.round_id || null,
        application_id: form.round_id ? null : form.application_id || null,
        question: form.question,
        answer: form.answer,
        category: form.category,
        difficulty: form.difficulty,
        tags,
        notes: form.notes,
      };
      return isEdit
        ? apiFetch(`/questions/${id}`, { method: "PUT", body: JSON.stringify(payload) })
        : apiFetch("/questions", { method: "POST", body: JSON.stringify(payload) });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["questions"] });
      qc.invalidateQueries({ queryKey: ["questions-for"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      goBack(router, round_id ? `/round/${round_id}` : "/(tabs)/questions");
    },
  });

  const del = useMutation({
    mutationFn: () => apiFetch(`/questions/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["questions"] });
      qc.invalidateQueries({ queryKey: ["questions-for"] });
      goBack(router, "/(tabs)/questions");
    },
  });

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));

  if (isEdit && isLoading) {
    return (
      <View style={[styles.wrap, { paddingTop: insets.top, alignItems: "center", justifyContent: "center" }]}>
        <ActivityIndicator color={colors.brandPrimary} />
      </View>
    );
  }

  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack(router, round_id ? `/round/${round_id}` : "/(tabs)/questions")} style={styles.back} testID="question-back">
          <ArrowLeft color={colors.onSurface} size={22} />
        </Pressable>
        <Text style={[styles.title, { flex: 1 }]}>{isEdit ? "Edit question" : "New question"}</Text>
        {isEdit ? (
          <Pressable onPress={() => setConfirmOpen(true)} style={styles.back} testID="delete-question">
            <Trash color={colors.error} size={20} />
          </Pressable>
        ) : null}
      </View>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.md }}>
          {(rounds?.length ?? 0) > 0 && !round_id ? (
            <View style={{ gap: spacing.xs }}>
              <Text style={styles.label}>Interview round (optional)</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.xs }}>
                <Pressable
                  onPress={() => set("round_id", null)}
                  style={[styles.roundChip, !form.round_id && { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary }]}
                >
                  <Text style={{ color: !form.round_id ? colors.onBrandPrimary : colors.onSurfaceTertiary, fontWeight: "600", fontSize: fontSize.sm }}>
                    General
                  </Text>
                </Pressable>
                {rounds!.map((r) => {
                  const selected = form.round_id === r.round_id;
                  return (
                    <Pressable
                      key={r.round_id}
                      onPress={() => set("round_id", r.round_id)}
                      style={[styles.roundChip, selected && { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary }]}
                    >
                      <Text style={{ color: selected ? colors.onBrandPrimary : colors.onSurfaceTertiary, fontWeight: "600", fontSize: fontSize.sm }}>
                        {r.company_name} · R{r.round_number}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}

          <Field label="Question *" value={form.question} onChangeText={(v: string) => set("question", v)} multiline testID="field-question" />
          <Field label="Answer / explanation" value={form.answer} onChangeText={(v: string) => set("answer", v)} multiline />
          <Text style={styles.label}>Category</Text>
          <ChipRow options={QUESTION_CATEGORIES} value={form.category} onChange={(v) => set("category", v)} />
          <Text style={styles.label}>Difficulty</Text>
          <ChipRow options={DIFFICULTY_LEVELS} value={form.difficulty} onChange={(v) => set("difficulty", v)} />
          <Field label="Tags (comma separated)" value={form.tagsText} onChangeText={(v: string) => set("tagsText", v)} placeholder="e.g. arrays, recursion" />
          <Field label="Additional notes" value={form.notes} onChangeText={(v: string) => set("notes", v)} multiline />
          {save.error ? <Text style={{ color: colors.error }}>{(save.error as Error).message}</Text> : null}
          <Pressable
            onPress={() => save.mutate()}
            disabled={!form.question.trim() || save.isPending}
            style={[styles.saveBtn, !form.question.trim() && { opacity: 0.5 }]}
            testID="save-question"
          >
            {save.isPending ? (
              <ActivityIndicator color={colors.onBrandPrimary} />
            ) : (
              <Text style={{ color: colors.onBrandPrimary, fontWeight: "700", fontSize: fontSize.lg }}>
                {isEdit ? "Save changes" : "Save question"}
              </Text>
            )}
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
      <ConfirmSheet
        visible={confirmOpen}
        title="Delete question?"
        busy={del.isPending}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          del.mutate();
        }}
      />
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.md },
  back: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  title: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface },
  label: { fontSize: fontSize.sm, color: c.muted, fontWeight: "700", marginTop: spacing.sm },
  roundChip: {
    height: 34,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surfaceTertiary,
    alignItems: "center",
    justifyContent: "center",
  },
  saveBtn: { marginTop: spacing.lg, backgroundColor: c.brandPrimary, paddingVertical: spacing.lg, borderRadius: radius.pill, alignItems: "center" },
}));
