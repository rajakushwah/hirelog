import type { Round } from "./types";

export function todayLocal(): string {
  return toIsoDate(new Date());
}

export function toIsoDate(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function parseIsoDate(s?: string | null): Date | null {
  if (!s) return null;
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function monthLabel(yyyyMm: string): string {
  return MONTHS[Number(yyyyMm.slice(5, 7)) - 1] ?? yyyyMm;
}

export function formatDate(s?: string | null): string {
  const d = parseIsoDate(s);
  if (!d) return s || "—";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function dateTime(s?: string | null): string {
  if (!s) return "Never";
  return new Date(s).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function timeAgo(iso?: string | null, now = Date.now()): string {
  if (!iso) return "Never";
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

export function parseTime(t?: string | null): [number, number] | null {
  const m = (t ?? "").trim().toUpperCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3] === "PM" && h < 12) h += 12;
  if (m[3] === "AM" && h === 12) h = 0;
  return h < 24 && min < 60 ? [h, min] : null;
}

export function roundStart(date?: string | null, time?: string | null): Date | null {
  const d = parseIsoDate(date);
  if (!d) return null;
  const t = parseTime(time);
  if (!t) return null;
  d.setHours(t[0], t[1], 0, 0);
  return d;
}

export function parseMinutes(d?: string | null): number {
  const s = (d ?? "").toLowerCase();
  const h = s.match(/(\d+(?:\.\d+)?)\s*h/);
  const m = s.match(/(\d+)\s*m/);
  let total = (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
  if (!total && /^\d+$/.test(s.trim())) total = Number(s.trim());
  return total > 0 && total <= 1440 ? total : 60;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function inr(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function safeLink(link: string): string | null {
  return link.startsWith("/") && !link.startsWith("//") && !link.startsWith("/\\") ? link : null;
}

export function safeHref(url?: string | null): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function googleCalendarUrl(r: Pick<Round, "company_name" | "job_role" | "round_number" | "round_name" | "interview_date" | "interview_time" | "duration" | "interview_type" | "meeting_link">): string | null {
  const start = roundStart(r.interview_date, r.interview_time);
  const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  let dates: string;
  if (start) {
    const end = new Date(start.getTime() + parseMinutes(r.duration) * 60_000);
    dates = `${fmt(start)}/${fmt(end)}`;
  } else {
    const d = parseIsoDate(r.interview_date);
    if (!d) return null;
    const next = new Date(d);
    next.setDate(d.getDate() + 1);
    dates = `${toIsoDate(d).replace(/-/g, "")}/${toIsoDate(next).replace(/-/g, "")}`;
  }
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `${r.company_name}: R${r.round_number} ${r.round_name}`,
    dates,
    details: [
      `${r.company_name}${r.job_role ? ` - ${r.job_role}` : ""}`,
      `Type: ${r.interview_type}`,
      r.meeting_link ? `Link: ${r.meeting_link}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
