import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

const BACKEND_URL = process.env.EXPO_PUBLIC_BACKEND_URL as string;
export const API_URL = `${BACKEND_URL}/api`;

const TOKEN_KEY = "session_token_v1";
let inMemoryToken: string | null = null;
const authExpiredListeners = new Set<() => void>();

export function onAuthExpired(cb: () => void): () => void {
  authExpiredListeners.add(cb);
  return () => authExpiredListeners.delete(cb);
}

function emitAuthExpired() {
  for (const cb of authExpiredListeners) {
    try {
      cb();
    } catch {}
  }
}

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(friendlyMessage(status, detail));
    this.status = status;
    this.detail = detail;
  }
}

const MESSAGES: Record<string, string> = {
  too_many_requests: "Too many attempts. Please wait a few minutes and try again.",
  file_too_large: "That file is too large.",
  payload_too_large: "That file is too large.",
  unsupported_file_type: "This file type isn't supported. Use images, videos, PDFs, Office documents or text files.",
  empty_file: "That file is empty.",
  not_found: "Not found. It may have been deleted.",
  application_not_found: "That application no longer exists.",
  round_not_found: "That interview round no longer exists.",
  app_access_required: "Your request to download the app hasn't been approved yet.",
  account_disabled: "This account has been disabled. Contact support if you think this is a mistake.",
  cannot_target_self: "You can't do that to your own account.",
  remove_admin_first: "Remove admin access before doing this.",
  user_disabled: "Enable this account first.",
  confirmation_mismatch: "The email you typed doesn't match this account.",
  pro_required: "This is a Pro feature. Upgrade to Pro to use it.",
  application_limit: "The Free plan includes up to 5 applications. Upgrade to Pro for unlimited applications.",
  plan_file_limit: "Files on the Free plan can be up to 5 MB. Upgrade to Pro for files up to 25 MB.",
  storage_limit: "You've used all the attachment storage on your plan. Delete some files or upgrade to Pro.",
  billing_unavailable: "Payments aren't set up on this server yet.",
  already_subscribed: "You already have an active Pro subscription.",
  already_pro: "Your account already has Pro.",
  no_active_subscription: "There's no active subscription to cancel.",
  invalid_signature: "We couldn't confirm that payment. If you were charged, it will apply shortly.",
  payment_provider_error: "The payment service didn't respond. Please try again.",
  invalid_code: "That code didn't work. Check your authenticator app and try the newest code.",
  mfa_required: "Enter the code from your authenticator app to continue.",
  mfa_setup_required: "Set up two-step sign-in to use the admin portal.",
  mfa_reauth_required: "For this action, confirm with a fresh code from your authenticator app.",
  mfa_already_enabled: "Two-step sign-in is already on for this account.",
  mfa_setup_first: "Start the setup again to get a new QR code.",
};

export function friendlyMessage(status: number, detail: string): string {
  if (MESSAGES[detail]) return MESSAGES[detail];
  if (status === 0) return "Can't reach the server. Check your connection and try again.";
  return detail && !detail.startsWith("http_") ? detail : `Request failed (${status}).`;
}

export async function getToken(): Promise<string | null> {
  if (inMemoryToken) return inMemoryToken;
  try {
    if (Platform.OS === "web") {
      const t = typeof window !== "undefined" ? window.localStorage.getItem(TOKEN_KEY) : null;
      inMemoryToken = t;
      return t;
    }
    const t = await SecureStore.getItemAsync(TOKEN_KEY);
    inMemoryToken = t;
    return t;
  } catch {
    return null;
  }
}

export async function setToken(token: string | null) {
  inMemoryToken = token;
  try {
    if (Platform.OS === "web") {
      if (token) window.localStorage.setItem(TOKEN_KEY, token);
      else window.localStorage.removeItem(TOKEN_KEY);
      return;
    }
    if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
    else await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {}
}

export async function apiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((init.headers as any) || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, "network_error");
  }

  if (res.status === 401) {
    await setToken(null);
    emitAuthExpired();
    throw new ApiError(401, "unauthorized");
  }
  if (!res.ok) {
    const text = await res.text();
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed?.detail === "string") detail = parsed.detail;
    } catch {}
    throw new ApiError(res.status, detail || `http_${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export function fileUrl(attachmentId: string, token: string | null): string {
  const q = token ? `?token=${encodeURIComponent(token)}` : "";
  return `${API_URL}/attachments/${attachmentId}/file${q}`;
}

export function calendarIcsUrl(roundId: string, token: string | null): string {
  const q = token ? `?token=${encodeURIComponent(token)}` : "";
  return `${API_URL}/rounds/${encodeURIComponent(roundId)}/calendar.ics${q}`;
}
