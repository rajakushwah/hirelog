import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./api";
import type { NotificationPage, NotificationPref } from "./types";

export const NOTIFICATIONS_PATH = "/notifications";
const KEY = ["notifications"] as const;

function tzQuery(): string {
  return `tz_offset_min=${encodeURIComponent(String(new Date().getTimezoneOffset()))}`;
}

export function useUnreadCount(enabled = true) {
  return useQuery<number>({
    queryKey: [...KEY, "unread"],
    queryFn: async () => {
      const d = await apiFetch<{ count: number }>(`/notifications/unread-count?${tzQuery()}`);
      return d.count;
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
}

export function useNotifications() {
  return useInfiniteQuery<NotificationPage>({
    queryKey: [...KEY, "list"],
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const q = pageParam ? `${tzQuery()}&before=${encodeURIComponent(String(pageParam))}` : tzQuery();
      return apiFetch<NotificationPage>(`/notifications?${q}`);
    },
    getNextPageParam: (last) => (last.has_more ? last.items[last.items.length - 1]?.created_at : undefined),
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string | "all") =>
      apiFetch(id === "all" ? "/notifications/read-all" : `/notifications/${encodeURIComponent(id)}/read`, {
        method: "POST",
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useDeleteNotification() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/notifications/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useNotificationPrefs() {
  return useQuery<NotificationPref[]>({
    queryKey: [...KEY, "prefs"],
    queryFn: () => apiFetch<NotificationPref[]>("/notifications/prefs"),
  });
}

export function useSavePref() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { kind: string; in_app: boolean }) =>
      apiFetch<NotificationPref[]>("/notifications/prefs", {
        method: "PUT",
        body: JSON.stringify({ prefs: [p] }),
      }),
    onSuccess: (prefs) => qc.setQueryData([...KEY, "prefs"], prefs),
  });
}

/** Map web-style notification links to expo-router paths safely. */
export function resolveNotificationRoute(link: string): string | null {
  if (!link || !link.startsWith("/") || link.startsWith("//") || link.startsWith("/\\")) return null;
  if (link === "/admin/audit" || link === "/admin/app-access" || link === "/admin/messages") return "/admin";
  if (link.startsWith("/admin/users/")) return `/admin/user/${encodeURIComponent(link.slice("/admin/users/".length))}`;
  if (link === "/get-app") return "/(tabs)/profile";
  return link;
}
