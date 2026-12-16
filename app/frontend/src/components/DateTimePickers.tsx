import React, { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CalendarBlank, CaretLeft, CaretRight, Clock, Minus, Plus, X } from "phosphor-react-native";
import { formatDate, parseIsoDate, parseTime, toIsoDate, todayLocal } from "../util";
import { fontSize, makeStyles, radius, spacing, useTheme } from "../theme";

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HOURS_12 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const MINUTES_5 = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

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

export function DatePickerField({
  label,
  value,
  onChange,
  placeholder = "Select date",
  allowClear = false,
  testID,
}: {
  label: string;
  value?: string | null;
  onChange: (isoDate: string) => void;
  placeholder?: string;
  allowClear?: boolean;
  testID?: string;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<Date>(() => parseIsoDate(value) ?? new Date());
  const [draft, setDraft] = useState<string>(() => (value ? value.slice(0, 10) : todayLocal()));

  useEffect(() => {
    if (open) {
      const parsed = parseIsoDate(value);
      const base = parsed ?? new Date();
      setCursor(new Date(base.getFullYear(), base.getMonth(), 1));
      setDraft(parsed ? toIsoDate(parsed) : todayLocal());
    }
  }, [open, value]);

  const days = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const start = startOfWeek(first);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [cursor]);

  const today = todayLocal();
  const monthTitle = cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" });

  const moveMonth = (dir: number) => {
    setCursor((c) => new Date(c.getFullYear(), c.getMonth() + dir, 1));
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <Pressable style={styles.inputRow} onPress={() => setOpen(true)} testID={testID}>
        <Text style={[styles.inputText, !value && { color: colors.muted }]} numberOfLines={1}>
          {value ? `${formatDate(value)} (${value.slice(0, 10)})` : placeholder}
        </Text>
        <View style={styles.inputActions}>
          {allowClear && value ? (
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                onChange("");
              }}
              hitSlop={8}
              style={styles.clearInline}
              testID={testID ? `${testID}-clear` : undefined}
            >
              <X color={colors.muted} size={16} />
            </Pressable>
          ) : null}
          <CalendarBlank color={colors.brandPrimary} size={18} weight="bold" />
        </View>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg }]} onPress={() => {}}>
            <View style={styles.sheetTop}>
              <Text style={styles.sheetTitle}>{label}</Text>
              <Pressable
                style={styles.todayChip}
                onPress={() => {
                  const now = new Date();
                  setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
                  setDraft(todayLocal());
                }}
              >
                <Text style={{ color: colors.onBrandTertiary, fontWeight: "700", fontSize: fontSize.sm }}>Today</Text>
              </Pressable>
            </View>

            <View style={styles.calHead}>
              <Pressable onPress={() => moveMonth(-1)} style={styles.calNavBtn}>
                <CaretLeft color={colors.onSurface} size={18} />
              </Pressable>
              <Text style={styles.calTitle}>{monthTitle}</Text>
              <Pressable onPress={() => moveMonth(1)} style={styles.calNavBtn}>
                <CaretRight color={colors.onSurface} size={18} />
              </Pressable>
            </View>

            <View style={styles.calGrid}>
              {DOW.map((d) => (
                <View key={d} style={styles.calDow}>
                  <Text style={styles.calDowText}>{d}</Text>
                </View>
              ))}
              {days.map((d) => {
                const iso = toIsoDate(d);
                const isOther = d.getMonth() !== cursor.getMonth();
                const isToday = iso === today;
                const isSelected = iso === draft;
                return (
                  <Pressable
                    key={iso}
                    onPress={() => setDraft(iso)}
                    style={[
                      styles.calCell,
                      isToday && !isSelected && { borderColor: colors.brandPrimary, borderWidth: 1 },
                      isSelected && { backgroundColor: colors.brandPrimary },
                      isOther && !isSelected && { opacity: 0.4 },
                    ]}
                  >
                    <Text style={[styles.calNum, isSelected && { color: colors.onBrandPrimary, fontWeight: "800" }]}>
                      {d.getDate()}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.btnRow}>
              {allowClear ? (
                <Pressable
                  style={styles.secondaryBtn}
                  onPress={() => {
                    onChange("");
                    setOpen(false);
                  }}
                >
                  <Text style={styles.secondaryText}>Clear</Text>
                </Pressable>
              ) : null}
              <Pressable style={styles.secondaryBtn} onPress={() => setOpen(false)}>
                <Text style={styles.secondaryText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={styles.primaryBtn}
                onPress={() => {
                  onChange(draft);
                  setOpen(false);
                }}
              >
                <Text style={styles.primaryText}>Confirm</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function initialTimeParts(value?: string | null): { hour12: number; minute: number; period: "AM" | "PM" } {
  const parsed = parseTime(value);
  if (parsed) {
    const [h24, m] = parsed;
    const period: "AM" | "PM" = h24 >= 12 ? "PM" : "AM";
    const hour12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return { hour12, minute: m, period };
  }
  const now = new Date();
  const h24 = now.getHours();
  const period: "AM" | "PM" = h24 >= 12 ? "PM" : "AM";
  const hour12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const roundedMin = Math.floor(now.getMinutes() / 5) * 5;
  return { hour12, minute: roundedMin, period };
}

export function TimePickerField({
  label,
  value,
  onChange,
  placeholder = "Select time",
  allowClear = true,
  testID,
}: {
  label: string;
  value?: string | null;
  onChange: (timeStr: string) => void;
  placeholder?: string;
  allowClear?: boolean;
  testID?: string;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [hour12, setHour12] = useState(10);
  const [minute, setMinute] = useState(0);
  const [period, setPeriod] = useState<"AM" | "PM">("AM");

  useEffect(() => {
    if (open) {
      const p = initialTimeParts(value);
      setHour12(p.hour12);
      setMinute(p.minute);
      setPeriod(p.period);
    }
  }, [open, value]);

  const formattedDraft = `${hour12}:${String(minute).padStart(2, "0")} ${period}`;

  const stepMinute = (delta: number) => {
    setMinute((m) => (m + delta + 60) % 60);
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <Pressable style={styles.inputRow} onPress={() => setOpen(true)} testID={testID}>
        <Text style={[styles.inputText, !value && { color: colors.muted }]} numberOfLines={1}>
          {value || placeholder}
        </Text>
        <View style={styles.inputActions}>
          {allowClear && value ? (
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                onChange("");
              }}
              hitSlop={8}
              style={styles.clearInline}
              testID={testID ? `${testID}-clear` : undefined}
            >
              <X color={colors.muted} size={16} />
            </Pressable>
          ) : null}
          <Clock color={colors.brandPrimary} size={18} weight="bold" />
        </View>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg }]} onPress={() => {}}>
            <ScrollView bounces={false} contentContainerStyle={{ gap: spacing.md }}>
              <View style={styles.sheetTop}>
                <Text style={styles.sheetTitle}>{label}</Text>
                <View style={styles.previewPill}>
                  <Text style={styles.previewText}>{formattedDraft}</Text>
                </View>
              </View>

              <View style={styles.periodSeg}>
                {(["AM", "PM"] as const).map((p) => {
                  const active = period === p;
                  return (
                    <Pressable
                      key={p}
                      onPress={() => setPeriod(p)}
                      style={[styles.periodBtn, active && { backgroundColor: colors.brandPrimary }]}
                    >
                      <Text style={{ color: active ? colors.onBrandPrimary : colors.onSurface, fontWeight: "700", fontSize: fontSize.base }}>
                        {p}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={{ gap: spacing.xs }}>
                <Text style={styles.subLabel}>Hour</Text>
                <View style={styles.grid6}>
                  {HOURS_12.map((h) => {
                    const active = hour12 === h;
                    return (
                      <Pressable
                        key={h}
                        onPress={() => setHour12(h)}
                        style={[styles.gridCell, active && { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary }]}
                      >
                        <Text style={[styles.gridCellText, active && { color: colors.onBrandPrimary }]}>{h}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={{ gap: spacing.xs }}>
                <View style={styles.minuteHead}>
                  <Text style={styles.subLabel}>Minute ({String(minute).padStart(2, "0")})</Text>
                  <View style={styles.stepperRow}>
                    <Pressable onPress={() => stepMinute(-1)} style={styles.stepBtn} hitSlop={6}>
                      <Minus color={colors.onSurface} size={14} weight="bold" />
                    </Pressable>
                    <Pressable onPress={() => stepMinute(1)} style={styles.stepBtn} hitSlop={6}>
                      <Plus color={colors.onSurface} size={14} weight="bold" />
                    </Pressable>
                  </View>
                </View>
                <View style={styles.grid6}>
                  {MINUTES_5.map((m) => {
                    const active = minute === m;
                    return (
                      <Pressable
                        key={m}
                        onPress={() => setMinute(m)}
                        style={[styles.gridCell, active && { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary }]}
                      >
                        <Text style={[styles.gridCellText, active && { color: colors.onBrandPrimary }]}>
                          {String(m).padStart(2, "0")}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.btnRow}>
                {allowClear ? (
                  <Pressable
                    style={styles.secondaryBtn}
                    onPress={() => {
                      onChange("");
                      setOpen(false);
                    }}
                  >
                    <Text style={styles.secondaryText}>Clear</Text>
                  </Pressable>
                ) : null}
                <Pressable style={styles.secondaryBtn} onPress={() => setOpen(false)}>
                  <Text style={styles.secondaryText}>Cancel</Text>
                </Pressable>
                <Pressable
                  style={styles.primaryBtn}
                  onPress={() => {
                    onChange(formattedDraft);
                    setOpen(false);
                  }}
                >
                  <Text style={styles.primaryText}>Confirm</Text>
                </Pressable>
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { gap: spacing.xs },
  label: { fontSize: fontSize.sm, color: c.muted, fontWeight: "600" },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: c.surfaceTertiary,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  inputText: { color: c.onSurface, fontSize: fontSize.base, flex: 1 },
  inputActions: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  clearInline: { padding: 2 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: c.surfaceSecondary,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: spacing.xl,
    gap: spacing.md,
    maxHeight: "88%",
  },
  sheetTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sheetTitle: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface },
  todayChip: { backgroundColor: c.brandTertiary, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill },
  calHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  calNavBtn: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: c.surfaceTertiary },
  calTitle: { fontSize: fontSize.lg, fontWeight: "700", color: c.onSurface },
  calGrid: { flexDirection: "row", flexWrap: "wrap" },
  calDow: { width: "14.285%", alignItems: "center", paddingVertical: spacing.xs },
  calDowText: { fontSize: 11, fontWeight: "700", color: c.muted },
  calCell: { width: "14.285%", aspectRatio: 1, alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
  calNum: { fontSize: fontSize.sm, color: c.onSurface, fontWeight: "600" },
  previewPill: { backgroundColor: c.brandTertiary, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill },
  previewText: { color: c.onBrandTertiary, fontWeight: "800", fontSize: fontSize.base },
  periodSeg: { flexDirection: "row", backgroundColor: c.surfaceTertiary, borderRadius: radius.pill, padding: 4, gap: 4 },
  periodBtn: { flex: 1, paddingVertical: spacing.sm, borderRadius: radius.pill, alignItems: "center" },
  subLabel: { fontSize: fontSize.sm, fontWeight: "700", color: c.muted },
  minuteHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  stepperRow: { flexDirection: "row", gap: spacing.xs },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: c.surfaceTertiary,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: "center",
    justifyContent: "center",
  },
  grid6: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  gridCell: {
    width: "15.2%",
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: c.surfaceTertiary,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: "center",
    justifyContent: "center",
  },
  gridCellText: { color: c.onSurface, fontWeight: "700", fontSize: fontSize.sm },
  btnRow: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs },
  primaryBtn: { flex: 1, backgroundColor: c.brandPrimary, paddingVertical: spacing.md, borderRadius: radius.pill, alignItems: "center" },
  primaryText: { color: c.onBrandPrimary, fontWeight: "700", fontSize: fontSize.base },
  secondaryBtn: { flex: 1, backgroundColor: c.surfaceTertiary, paddingVertical: spacing.md, borderRadius: radius.pill, alignItems: "center" },
  secondaryText: { color: c.onSurface, fontWeight: "700", fontSize: fontSize.base },
}));
