import React from "react";
import { Modal, View, Text, Pressable, ActivityIndicator } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { makeStyles, spacing, radius, fontSize, useTheme } from "../theme";

export function ConfirmSheet({
  visible,
  title,
  message,
  confirmLabel = "Delete",
  busy = false,
  confirmDisabled = false,
  tone = "danger",
  onConfirm,
  onCancel,
  children,
}: {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  busy?: boolean;
  confirmDisabled?: boolean;
  tone?: "danger" | "primary";
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const disabled = busy || confirmDisabled;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => !busy && onCancel()}>
      <Pressable style={styles.backdrop} onPress={() => !busy && onCancel()} testID="confirm-backdrop">
        <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg }]} onPress={() => {}}>
          <Text style={styles.title}>{title}</Text>
          {message ? <Text style={styles.msg}>{message}</Text> : null}
          {children}
          <Pressable
            style={[
              styles.confirmBtn,
              { backgroundColor: tone === "primary" ? colors.brandPrimary : colors.error },
              disabled && { opacity: 0.5 },
            ]}
            disabled={disabled}
            onPress={onConfirm}
            testID="confirm-delete-button"
          >
            {busy ? (
              <ActivityIndicator color={tone === "primary" ? colors.onBrandPrimary : colors.onError} />
            ) : (
              <Text style={[styles.confirmText, { color: tone === "primary" ? colors.onBrandPrimary : colors.onError }]}>
                {confirmLabel}
              </Text>
            )}
          </Pressable>
          <Pressable
            style={styles.cancel}
            disabled={busy}
            onPress={onCancel}
            testID="confirm-cancel-button"
          >
            <Text style={styles.cancelText}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const useStyles = makeStyles((c) => ({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet: { backgroundColor: c.surfaceSecondary, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: spacing.xl, gap: spacing.md },
  title: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface },
  msg: { fontSize: fontSize.base, color: c.muted },
  confirmBtn: { paddingVertical: spacing.lg, borderRadius: radius.pill, alignItems: "center", marginTop: spacing.sm },
  confirmText: { fontWeight: "700", fontSize: fontSize.lg },
  cancel: { paddingVertical: spacing.lg, borderRadius: radius.pill, alignItems: "center", backgroundColor: c.surfaceTertiary },
  cancelText: { color: c.onSurface, fontWeight: "700", fontSize: fontSize.lg },
}));
