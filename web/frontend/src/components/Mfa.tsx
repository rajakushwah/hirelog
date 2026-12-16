import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "@phosphor-icons/react";
import { api } from "../api";
import { ErrorNote, Field, Spinner } from "./ui";

type MfaState = { required: boolean; enabled: boolean; verified: boolean };
type MfaSetup = { secret: string; uri: string; qr: string };

export const MFA_REAUTH = "mfa_reauth_required";

export function useMfaState(enabled = true) {
  return useQuery({ queryKey: ["mfa"], queryFn: () => api<MfaState>("/auth/mfa"), staleTime: 60_000, enabled });
}

/** Sends a fresh authenticator code, for admin actions that need one entered in the last few minutes. */
export async function verifyMfaCode(code: string): Promise<void> {
  await api("/auth/mfa/verify", { json: { code } });
}

export function CodeField({
  value,
  onChange,
  label = "6-digit code from your authenticator app",
  autoFocus = true,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  autoFocus?: boolean;
}) {
  return (
    <Field
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      placeholder="123456"
      autoFocus={autoFocus}
    />
  );
}

/** Admin pages only render after the authenticator app has been set up and checked in this session. */
export function MfaGate({ children }: { children: ReactNode }) {
  const { data, isLoading, error } = useMfaState();
  if (isLoading) return <Spinner />;
  if (error || !data) return <div className="page narrow"><ErrorNote error={error} /></div>;
  if (!data.enabled) return <MfaSetupCard />;
  if (!data.verified) return <MfaVerifyCard />;
  return <>{children}</>;
}

function GateShell({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="page narrow">
      <div className="card mfa-card">
        <span className="mfa-icon"><ShieldCheck size={28} weight="fill" /></span>
        <h1 className="page-title">{title}</h1>
        <p className="sub">{sub}</p>
        {children}
      </div>
    </div>
  );
}

function useMfaAction(path: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => api<MfaState>(path, { json: { code } }),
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

function MfaSetupCard() {
  const [code, setCode] = useState("");
  const setup = useMutation({ mutationFn: () => api<MfaSetup>("/auth/mfa/setup", { method: "POST" }) });
  const enable = useMfaAction("/auth/mfa/enable");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.length === 6) enable.mutate(code);
  };

  return (
    <GateShell
      title="Set up two-step sign-in"
      sub="Admin accounts need an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…). You'll enter a code from it each time you open the admin portal."
    >
      {!setup.data ? (
        <>
          <ErrorNote error={setup.error} />
          <button className="btn btn-primary lg block" onClick={() => setup.mutate()} disabled={setup.isPending}>
            Set up authenticator app
          </button>
        </>
      ) : (
        <form className="stack" onSubmit={submit}>
          <img className="mfa-qr" src={setup.data.qr} alt="QR code for your authenticator app" width={220} height={220} />
          <p className="small">
            Scan the code, or on this phone <a className="link" href={setup.data.uri}>open it in your authenticator app</a>. You can also type this key:
          </p>
          <code className="mfa-secret">{setup.data.secret.match(/.{1,4}/g)?.join(" ")}</code>
          <CodeField value={code} onChange={setCode} />
          <ErrorNote error={enable.error} />
          <button className="btn btn-primary lg block" type="submit" disabled={code.length !== 6 || enable.isPending}>
            Turn on and continue
          </button>
          <p className="small">Turning it on signs this account out on other devices.</p>
        </form>
      )}
    </GateShell>
  );
}

function MfaVerifyCard() {
  const [code, setCode] = useState("");
  const verify = useMfaVerify();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.length === 6) verify.mutate(code);
  };
  return (
    <GateShell title="Enter your sign-in code" sub="Open your authenticator app and enter the 6-digit code for HireLog.">
      <form className="stack" onSubmit={submit}>
        <CodeField value={code} onChange={setCode} />
        <ErrorNote error={verify.error} />
        <button className="btn btn-primary lg block" type="submit" disabled={code.length !== 6 || verify.isPending}>
          Continue
        </button>
        <p className="small">Lost your phone? It can be reset on the server with <code>python -m app.cli reset-mfa your@email</code>.</p>
      </form>
    </GateShell>
  );
}
