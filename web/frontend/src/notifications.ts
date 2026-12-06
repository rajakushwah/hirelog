import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export const NOTIFICATIONS_PATH = "/notifications";

export type Notification = {
  notification_id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  count: number;
  created_at: string;
  read_at: string | null;
};

export type NotificationPref = { kind: string; label: string; description: string; in_app: boolean; locked: boolean };

type Page = { items: Notification[]; has_more: boolean };

const KEY = ["notifications"] as const;

export function useUnreadCount() {
  return useQuery({
    queryKey: [...KEY, "unread"],
    queryFn: () => api<{ count: number }>("/notifications/unread-count"),
    refetchInterval: 60_000,
    staleTime: 30_000,
    select: (d) => d.count,
  });
}

export function useNotifications() {
  return useInfiniteQuery({
    queryKey: [...KEY, "list"],
    initialPageParam: "",
    queryFn: ({ pageParam }) => api<Page>(`/notifications${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => (last.has_more ? last.items[last.items.length - 1]?.created_at : undefined),
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string | "all") => api(id === "all" ? "/notifications/read-all" : `/notifications/${encodeURIComponent(id)}/read`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useNotificationPrefs() {
  return useQuery({ queryKey: [...KEY, "prefs"], queryFn: () => api<NotificationPref[]>("/notifications/prefs") });
}

export function useSavePref() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { kind: string; in_app: boolean }) => api<NotificationPref[]>("/notifications/prefs", { method: "PUT", json: { prefs: [p] } }),
    onSuccess: (prefs) => qc.setQueryData([...KEY, "prefs"], prefs),
  });
}

/** Only same-site paths; the server enforces this too. */
export function safeLink(link: string): string | null {
  return link.startsWith("/") && !link.startsWith("//") && !link.startsWith("/\\") ? link : null;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "Just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: d > 300 ? "numeric" : undefined });
}
