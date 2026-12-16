import { useCallback, useEffect, useState } from "react";
import { Alert, Platform } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./api";
import type { Round } from "./types";
import { storage } from "./utils/storage";
import { roundStart, todayLocal } from "./util";

const ENABLED_KEY = "reminders_enabled_v1";
const SENT_KEY = "reminders_sent_v1";
const HOUR = 3_600_000;

const LEADS = [
  { ms: 24 * HOUR, label: "tomorrow", window: 6 * HOUR },
  { ms: HOUR, label: "in 1 hour", window: 45 * 60_000 },
];

const listeners = new Set<(v: boolean) => void>();

export function remindersSupported(): boolean {
  if (Platform.OS !== "web") return true;
  return typeof window !== "undefined" && "Notification" in window;
}

async function readSent(): Promise<Record<string, number>> {
  const raw = await storage.getItem<string>(SENT_KEY, "{}");
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

async function writeSent(sent: Record<string, number>): Promise<void> {
  await storage.setItem(SENT_KEY, JSON.stringify(sent));
}

export function useReminderSetting(): [boolean, (on: boolean) => Promise<string | null>] {
  const [on, setOn] = useState(false);

  useEffect(() => {
    let active = true;
    storage.getItem<string>(ENABLED_KEY, "0").then((v) => {
      if (!active) return;
      if (Platform.OS === "web") {
        const granted = typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted";
        setOn(v === "1" && granted);
      } else {
        setOn(v === "1");
      }
    });
    const listener = (val: boolean) => setOn(val);
    listeners.add(listener);
    return () => {
      active = false;
      listeners.delete(listener);
    };
  }, []);

  const set = useCallback(async (next: boolean): Promise<string | null> => {
    if (!next) {
      await storage.removeItem(ENABLED_KEY);
      for (const l of listeners) l(false);
      return null;
    }
    if (Platform.OS === "web") {
      if (!remindersSupported()) return "This browser doesn't support notifications.";
      const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (perm !== "granted") return "Notifications are blocked. Allow them for this site in your browser settings.";
    }
    await storage.setItem(ENABLED_KEY, "1");
    for (const l of listeners) l(true);
    return null;
  }, []);

  return [on, set];
}

/** Checks upcoming rounds every minute when signed in and fires reminders (plus keeps server alerts synced). */
export function useInterviewReminders(signedIn: boolean) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    storage.getItem<string>(ENABLED_KEY, "0").then((v) => setEnabled(v === "1"));
    const listener = (val: boolean) => setEnabled(val);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const { data } = useQuery<Round[]>({
    queryKey: ["rounds", "reminders"],
    queryFn: () => apiFetch<Round[]>(`/rounds?upcoming=true&today=${todayLocal()}`),
    enabled: signedIn && enabled,
    refetchInterval: 15 * 60_000,
  });

  useEffect(() => {
    if (!signedIn || !enabled || !data) return;
    let checking = false;

    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const now = Date.now();
        const sent = await readSent();
        let changed = false;

        for (const r of data) {
          const start = roundStart(r.interview_date, r.interview_time);
          if (!start) continue;
          for (const lead of LEADS) {
            const key = `${r.round_id}:${lead.ms}:${start.getTime()}`;
            const until = start.getTime() - now;
            if (!sent[key] && until <= lead.ms && until > lead.ms - lead.window) {
              const title = `${r.company_name} interview ${lead.label}`;
              const body = `R${r.round_number} · ${r.round_name}${r.interview_time ? ` at ${r.interview_time}` : ""}`;
              if (Platform.OS === "web" && typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
                try {
                  new Notification(title, { body, tag: key });
                  sent[key] = now;
                  changed = true;
                } catch {}
              } else if (Platform.OS !== "web") {
                Alert.alert(title, body);
                sent[key] = now;
                changed = true;
              }
            }
          }
        }

        for (const [k, t] of Object.entries(sent)) {
          if (now - t > 3 * 24 * HOUR) {
            delete sent[k];
            changed = true;
          }
        }
        if (changed) {
          await writeSent(sent);
          qc.invalidateQueries({ queryKey: ["notifications"] });
        }
      } finally {
        checking = false;
      }
    };

    check();
    const id = setInterval(check, 60_000);
    return () => clearInterval(id);
  }, [signedIn, enabled, data, qc]);
}
