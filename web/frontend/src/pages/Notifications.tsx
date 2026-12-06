import type { ComponentType } from "react";
import { useNavigate } from "react-router-dom";
import {
  Bell, Checks, Crown, DeviceMobile, DownloadSimple, EnvelopeSimple, ShieldCheck, UserPlus, type IconProps,
} from "@phosphor-icons/react";
import { ErrorNote, InlineSpinner, Spinner } from "../components/ui";
import {
  safeLink, timeAgo, useMarkRead, useNotificationPrefs, useNotifications, useSavePref, useUnreadCount,
  type Notification,
} from "../notifications";

const ICONS: Record<string, ComponentType<IconProps>> = {
  signup: UserPlus,
  access_request: DeviceMobile,
  apk_download: DownloadSimple,
  contact: EnvelopeSimple,
  payment: Crown,
  security: ShieldCheck,
  access_decision: DeviceMobile,
  billing: Crown,
};

function Item({ n }: { n: Notification }) {
  const nav = useNavigate();
  const mark = useMarkRead();
  const Icon = ICONS[n.kind] ?? Bell;
  const unread = !n.read_at;
  const open = () => {
    if (unread) mark.mutate(n.notification_id);
    const to = safeLink(n.link);
    if (to) nav(to);
  };
  return (
    <button className={`list-card notification${unread ? " unread" : ""}`} onClick={open}>
      <span className="icon-box sm"><Icon size={20} weight="bold" /></span>
      <span className="grow" style={{ minWidth: 0 }}>
        <strong className="notification-title">{n.title}</strong>
        {n.body ? <span className="small notification-body">{n.body}</span> : null}
      </span>
      <span className="notification-meta">
        <span className="small">{timeAgo(n.created_at)}</span>
        {unread ? <span className="unread-dot" aria-label="Unread" /> : null}
      </span>
    </button>
  );
}

function Preferences() {
  const { data: prefs, error } = useNotificationPrefs();
  const save = useSavePref();
  if (error) return <ErrorNote error={error} />;
  if (!prefs) return <InlineSpinner />;
  return (
    <div className="settings-group">
      {prefs.map((p, i) => {
        const Icon = ICONS[p.kind] ?? Bell;
        return (
          <div key={p.kind}>
            {i > 0 ? <div className="divider" /> : null}
            <label className="settings-row">
              <span className="icon-box sm"><Icon size={20} weight="bold" /></span>
              <span className="grow">
                <strong>{p.label}</strong>
                <span className="small">{p.locked ? `${p.description} Always on.` : p.description}</span>
              </span>
              <input
                type="checkbox"
                className="toggle"
                checked={p.in_app}
                disabled={p.locked || save.isPending}
                onChange={(e) => save.mutate({ kind: p.kind, in_app: e.target.checked })}
              />
            </label>
          </div>
        );
      })}
      {save.error ? <ErrorNote error={save.error} /> : null}
    </div>
  );
}

export function Notifications() {
  const list = useNotifications();
  const { data: unread = 0 } = useUnreadCount();
  const mark = useMarkRead();
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="page narrow">
      <div className="page-head">
        <div className="grow">
          <h1 className="page-title">Notifications</h1>
          <span className="sub">{unread ? `${unread} unread` : "You're all caught up"}</span>
        </div>
        {unread ? (
          <button className="btn btn-tint sm" onClick={() => mark.mutate("all")} disabled={mark.isPending}>
            <Checks size={18} weight="bold" /> Mark all as read
          </button>
        ) : null}
      </div>

      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <ErrorNote error={list.error} />
      ) : items.length === 0 ? (
        <div className="empty">
          <div className="empty-circle"><Bell size={28} weight="fill" /></div>
          <h3>No notifications yet</h3>
          <p>Updates about your account will show up here.</p>
        </div>
      ) : (
        <div className="list">
          {items.map((n) => <Item key={n.notification_id} n={n} />)}
          {list.hasNextPage ? (
            <button className="btn btn-secondary" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
              {list.isFetchingNextPage ? "Loading…" : "Show older"}
            </button>
          ) : null}
        </div>
      )}

      <div className="section-head"><h2>What to notify me about</h2></div>
      <Preferences />
    </div>
  );
}
