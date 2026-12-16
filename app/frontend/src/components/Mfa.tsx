import React, { useState } from "react";
import { View, Text, Pressable, ActivityIndicator, Linking } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Svg, { Rect } from "react-native-svg";
import { ShieldCheck } from "phosphor-react-native";
import { apiFetch } from "../api";
import type { MfaSetup, MfaState } from "../types";
import { Field } from "./Field";
import { makeStyles, spacing, radius, fontSize, useTheme } from "../theme";

export const MFA_REAUTH = "mfa_reauth_required";

export function useMfaState(enabled = true) {
  return useQuery<MfaState>({
    queryKey: ["mfa"],
    queryFn: () => apiFetch<MfaState>("/auth/mfa"),
    staleTime: 60_000,
    enabled,
  });
}

export async function verifyMfaCode(code: string): Promise<void> {
  await apiFetch("/auth/mfa/verify", { method: "POST", body: JSON.stringify({ code }) });
}

function useMfaAction(path: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => apiFetch<MfaState>(path, { method: "POST", body: JSON.stringify({ code }) }),
    onSuccess: (state) => {
      qc.setQueryData(["mfa"], state);
      qc.invalidateQueries({ queryKey: ["admin"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useMfaVerify() {
  return useMfaAction("/auth/mfa/verify");
}

export function CodeField({
  value,
  onChange,
  label = "6-digit code from your authenticator app",
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
}) {
  return (
    <Field
      label={label}
      value={value}
      onChangeText={(v) => onChange(v.replace(/\D/g, "").slice(0, 6))}
      keyboardType="number-pad"
      maxLength={6}
      placeholder="123456"
      testID="mfa-code-input"
    />
  );
}

function QrMatrix({ matrix }: { matrix: string[] }) {
  if (!matrix.length) return null;
  const size = matrix.length;
  const px = 196;
  const cell = px / size;
  return (
    <View style={{ alignSelf: "center", backgroundColor: "#ffffff", padding: spacing.sm, borderRadius: radius.md }}>
      <Svg width={px} height={px} viewBox={`0 0 ${px} ${px}`}>
        {matrix.map((row, r) =>
          row.split("").map((ch, c) =>
            ch === "1" ? (
              <Rect key={`${r}-${c}`} x={c * cell} y={r * cell} width={cell + 0.3} height={cell + 0.3} fill="#1f2937" />
            ) : null,
          ),
        )}
      </Svg>
    </View>
  );
}

export function MfaGate({ children }: { children: React.ReactNode }) {
  const { data, isLoading, error } = useMfaState();
  const { colors } = useTheme();
  const styles = useStyles();

  if (isLoading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.brandPrimary} />
      </View>
    );
  }
  if (error || !data) {
    return (
      <View style={styles.card}>
        <Text style={styles.err}>{(error as Error)?.message || "Could not verify two-step sign-in state."}</Text>
      </View>
    );
  }
  if (!data.enabled) return <MfaSetupCard />;
  if (!data.verified) return <MfaVerifyCard />;
  return <>{children}</>;
}

function MfaSetupCard() {
  const styles = useStyles();
  const { colors } = useTheme();
  const [code, setCode] = useState("");
  const setup = useMutation({
    mutationFn: () => apiFetch<MfaSetup>("/auth/mfa/setup", { method: "POST" }),
  });
  const enable = useMfaAction("/auth/mfa/enable");

  return (
    <View style={styles.card} testID="mfa-setup-card">
      <View style={styles.iconWrap}>
        <ShieldCheck color={colors.onBrandTertiary} size={28} weight="fill" />
      </View>
      <Text style={styles.title}>Set up two-step sign-in</Text>
      <Text style={styles.sub}>
        Admin accounts need an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…). You will enter a code each time you open the admin portal.
      </Text>

      {!setup.data ? (
        <>
          {setup.error ? <Text style={styles.err}>{(setup.error as Error).message}</Text> : null}
          <Pressable
            style={styles.btn}
            onPress={() => setup.mutate()}
            disabled={setup.isPending}
            testID="mfa-start-setup"
          >
            {setup.isPending ? (
              <ActivityIndicator color={colors.onBrandPrimary} />
            ) : (
              <Text style={styles.btnText}>Set up authenticator app</Text>
            )}
          </Pressable>
        </>
      ) : (
        <View style={{ gap: spacing.md }}>
          <QrMatrix matrix={setup.data.matrix} />
          <Pressable onPress={() => Linking.openURL(setup.data!.uri)} testID="mfa-open-app">
            <Text style={styles.link}>Open in authenticator app</Text>
          </Pressable>
          <Text style={styles.sub}>Or type this key manually:</Text>
          <View style={styles.secretBox}>
            <Text selectable style={styles.secretText}>
              {setup.data.secret.match(/.{1,4}/g)?.join(" ") ?? setup.data.secret}
            </Text>
          </View>
          <CodeField value={code} onChange={setCode} />
          {enable.error ? <Text style={styles.err}>{(enable.error as Error).message}</Text> : null}
          <Pressable
            style={[styles.btn, (code.length !== 6 || enable.isPending) && { opacity: 0.5 }]}
            disabled={code.length !== 6 || enable.isPending}
            onPress={() => enable.mutate(code)}
            testID="mfa-enable-submit"
          >
            {enable.isPending ? (
              <ActivityIndicator color={colors.onBrandPrimary} />
            ) : (
              <Text style={styles.btnText}>Turn on and continue</Text>
            )}
          </Pressable>
          <Text style={styles.note}>Turning it on signs this account out on other devices.</Text>
        </View>
      )}
    </View>
  );
}

function MfaVerifyCard() {
  const styles = useStyles();
  const { colors } = useTheme();
  const [code, setCode] = useState("");
  const verify = useMfaVerify();

  return (
    <View style={styles.card} testID="mfa-verify-card">
      <View style={styles.iconWrap}>
        <ShieldCheck color={colors.onBrandTertiary} size={28} weight="fill" />
      </View>
      <Text style={styles.title}>Enter your sign-in code</Text>
      <Text style={styles.sub}>Open your authenticator app and enter the 6-digit code for HireLog.</Text>
      <CodeField value={code} onChange={setCode} />
      {verify.error ? <Text style={styles.err}>{(verify.error as Error).message}</Text> : null}
      <Pressable
        style={[styles.btn, (code.length !== 6 || verify.isPending) && { opacity: 0.5 }]}
        disabled={code.length !== 6 || verify.isPending}
        onPress={() => verify.mutate(code)}
        testID="mfa-verify-submit"
      >
        {verify.isPending ? (
          <ActivityIndicator color={colors.onBrandPrimary} />
        ) : (
          <Text style={styles.btnText}>Continue</Text>
        )}
      </Pressable>
      <Text style={styles.note}>Lost your phone? Reset it on the server with python -m cli reset-mfa your@email.</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  center: { paddingVertical: spacing.xxl, alignItems: "center", justifyContent: "center" },
  card: {
    margin: spacing.xl,
    backgroundColor: c.surfaceSecondary,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: c.border,
    padding: spacing.xl,
    gap: spacing.md,
  },
  iconWrap: {
    width: 52,
    height: 52,
    borderRadius: radius.md,
    backgroundColor: c.brandTertiary,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: fontSize.xl, fontWeight: "800", color: c.onSurface },
  sub: { fontSize: fontSize.base, color: c.muted, lineHeight: 20 },
  link: { fontSize: fontSize.base, color: c.brandPrimary, fontWeight: "700", textAlign: "center" },
  secretBox: {
    alignSelf: "center",
    backgroundColor: c.brandTertiary,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
  },
  secretText: { fontSize: fontSize.lg, fontWeight: "700", color: c.onBrandTertiary, letterSpacing: 1.5 },
  btn: {
    backgroundColor: c.brandPrimary,
    borderRadius: radius.pill,
    paddingVertical: spacing.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  btnText: { color: c.onBrandPrimary, fontWeight: "700", fontSize: fontSize.lg },
  err: { color: c.error, fontSize: fontSize.sm, fontWeight: "600" },
  note: { color: c.muted, fontSize: fontSize.sm, textAlign: "center" },
}));
