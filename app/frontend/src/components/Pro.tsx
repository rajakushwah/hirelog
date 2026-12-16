import React from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { Crown, LockSimple, X } from "phosphor-react-native";
import { PRO_PATH, useBilling } from "../billing";
import { makeStyles, spacing, radius, fontSize, useTheme } from "../theme";

export function ProBadge({ small }: { small?: boolean }) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, small && styles.badgeSm]} testID="pro-badge">
      <Crown color={colors.onBrandSecondary} size={small ? 10 : 12} weight="fill" />
      <Text style={[styles.badgeText, small && styles.badgeTextSm]}>Pro</Text>
    </View>
  );
}

export function UpgradeCard({
  title,
  text,
  compact,
  onPress,
}: {
  title: string;
  text: string;
  compact?: boolean;
  onPress?: () => void;
}) {
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();
  const { data } = useBilling();

  const go = () => {
    if (onPress) onPress();
    else router.push(PRO_PATH as any);
  };

  return (
    <View style={[styles.card, compact && styles.cardCompact]} testID="upgrade-card">
      <View style={styles.row}>
        <View style={[styles.iconBox, compact && styles.iconBoxCompact]}>
          <LockSimple color={colors.brandPrimary} size={compact ? 18 : 22} weight="bold" />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.sub}>{text}</Text>
        </View>
      </View>
      <Pressable style={styles.btn} onPress={go} testID="upgrade-card-cta">
        <Crown color={colors.onBrandPrimary} size={16} weight="fill" />
        <Text style={styles.btnText}>Upgrade{data ? ` · ₹${data.price_inr}/mo` : ""}</Text>
      </Pressable>
    </View>
  );
}

export function ApplicationLimitBanner({
  used,
  cap,
  priceInr,
  onDismiss,
  topInset = 0,
}: {
  used: number;
  cap: number;
  priceInr?: number;
  onDismiss: () => void;
  topInset?: number;
}) {
  const router = useRouter();
  const styles = useStyles();
  const { colors } = useTheme();

  return (
    <View
      style={[styles.limitWrap, { paddingTop: topInset + spacing.xs }]}
      testID="application-limit-banner"
    >
      <View style={styles.limitBanner}>
        <View style={styles.limitIcon}>
          <Crown color={colors.onBrandSecondary} size={14} weight="fill" />
        </View>
        <Pressable style={{ flex: 1 }} onPress={() => router.push(PRO_PATH as any)}>
          <Text style={styles.limitTitle} numberOfLines={1}>
            Free plan limit reached ({used}/{cap} apps)
          </Text>
          <Text style={styles.limitSub} numberOfLines={1}>
            Upgrade to Pro{priceInr ? ` · ₹${priceInr}/mo` : ""} for unlimited apps
          </Text>
        </Pressable>
        <Pressable
          style={styles.limitUpgradeBtn}
          onPress={() => router.push(PRO_PATH as any)}
          testID="limit-banner-upgrade"
        >
          <Text style={styles.limitUpgradeText}>Upgrade</Text>
        </Pressable>
        <Pressable
          onPress={onDismiss}
          style={styles.limitCloseBtn}
          hitSlop={8}
          accessibilityLabel="Dismiss temporarily"
          testID="limit-banner-dismiss"
        >
          <X color={colors.muted} size={16} weight="bold" />
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: c.brandSecondary,
  },
  badgeSm: {
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  badgeText: {
    color: c.onBrandSecondary,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  badgeTextSm: {
    fontSize: 10,
  },
  card: {
    backgroundColor: c.surfaceSecondary,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: c.borderStrong,
    padding: spacing.lg,
    gap: spacing.md,
  },
  cardCompact: {
    padding: spacing.md,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: c.surfaceTertiary,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBoxCompact: {
    width: 32,
    height: 32,
    borderRadius: 16,
  },
  title: {
    fontSize: fontSize.base,
    fontWeight: "700",
    color: c.onSurface,
  },
  sub: {
    fontSize: fontSize.sm,
    color: c.muted,
    lineHeight: 18,
  },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    backgroundColor: c.brandPrimary,
    paddingVertical: spacing.md,
    borderRadius: radius.pill,
  },
  btnText: {
    color: c.onBrandPrimary,
    fontWeight: "700",
    fontSize: fontSize.base,
  },
  limitWrap: {
    backgroundColor: c.surface,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  limitBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: c.surfaceSecondary,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: c.warning,
  },
  limitIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: c.brandSecondary,
    alignItems: "center",
    justifyContent: "center",
  },
  limitTitle: {
    fontSize: fontSize.sm,
    fontWeight: "800",
    color: c.onSurface,
  },
  limitSub: {
    fontSize: 11,
    color: c.muted,
    marginTop: 1,
  },
  limitUpgradeBtn: {
    backgroundColor: c.brandPrimary,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  limitUpgradeText: {
    color: c.onBrandPrimary,
    fontSize: 12,
    fontWeight: "700",
  },
  limitCloseBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
}));
