import { Suspense } from "react";
import { Spinner } from "./ui";
import type { ComponentType } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { Bell, Briefcase, CalendarBlank, Crown, DeviceMobile, House, MagnifyingGlass, Question, ShieldCheck, User, type IconProps } from "@phosphor-icons/react";
import { useAuth } from "../auth";
import { PRO_PATH, useBilling } from "../billing";
import { ProBadge } from "./Pro";
import { NOTIFICATIONS_PATH, useUnreadCount } from "../notifications";
import { useInterviewReminders } from "../reminders";
import { Logo } from "./Logo";

type Tab = { to: string; label: string; short: string; Icon: ComponentType<IconProps>; end?: boolean };

const TABS: Tab[] = [
  { to: "/", label: "Dashboard", short: "Dashboard", Icon: House, end: true },
  { to: "/applications", label: "Applications", short: "Apps", Icon: Briefcase },
  { to: "/interviews", label: "Interviews", short: "Interviews", Icon: CalendarBlank },
  { to: "/questions", label: "Questions", short: "Questions", Icon: Question },
  { to: "/profile", label: "Profile", short: "Profile", Icon: User },
];

function UnreadBadge({ count }: { count: number }) {
  if (!count) return null;
  return <span className="nav-count" aria-label={`${count} unread`}>{count > 99 ? "99+" : count}</span>;
}

export function Layout() {
  const { user } = useAuth();
  const { data: billing } = useBilling();
  const isPro = billing?.plan === "pro";
  useInterviewReminders();
  const { data: unread = 0 } = useUnreadCount();
  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Main navigation">
        <div className="brand">
          <Logo size={36} />
          HireLog
        </div>
        {TABS.map(({ to, label, Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `nav-item${isActive ? " active" : ""}`}>
            {({ isActive }) => (
              <>
                <Icon size={22} weight={isActive ? "fill" : "regular"} />
                {label}
              </>
            )}
          </NavLink>
        ))}
        <NavLink to="/search" className={({ isActive }) => `nav-item${isActive ? " active" : ""}`}>
          {({ isActive }) => (
            <>
              <MagnifyingGlass size={22} weight={isActive ? "bold" : "regular"} />
              Search
            </>
          )}
        </NavLink>
        <NavLink to={NOTIFICATIONS_PATH} className={({ isActive }) => `nav-item${isActive ? " active" : ""}`}>
          {({ isActive }) => (
            <>
              <Bell size={22} weight={isActive ? "fill" : "regular"} />
              <span className="grow">Notifications</span>
              <UnreadBadge count={unread} />
            </>
          )}
        </NavLink>
        <NavLink to="/get-app" className={({ isActive }) => `nav-item${isActive ? " active" : ""}`}>
          {({ isActive }) => (
            <>
              <DeviceMobile size={22} weight={isActive ? "fill" : "regular"} />
              Get the app
            </>
          )}
        </NavLink>
        <NavLink to={PRO_PATH} className={({ isActive }) => `nav-item${isActive ? " active" : ""}${billing && !isPro ? " nav-upgrade" : ""}`}>
          {({ isActive }) => (
            <>
              <Crown size={22} weight={isActive || (billing && !isPro) ? "fill" : "regular"} />
              {billing && !isPro ? "Upgrade to Pro" : "Your plan"}
            </>
          )}
        </NavLink>
        {user?.is_admin ? (
          <NavLink to="/admin" className={({ isActive }) => `nav-item${isActive ? " active" : ""}`}>
            {({ isActive }) => (
              <>
                <ShieldCheck size={22} weight={isActive ? "fill" : "regular"} />
                Admin
              </>
            )}
          </NavLink>
        ) : null}
        <div className="sidebar-footer">
          <NavLink to="/profile" className="nav-item">
            {user?.profile_image ? (
              <img className="avatar sm" src={user.profile_image} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span className="avatar sm">{user?.name?.[0]?.toUpperCase() ?? "U"}</span>
            )}
            <span className="grow">
              <span className="row" style={{ gap: 6, minWidth: 0 }}>
                <span className="truncate" style={{ color: "var(--on-surface)" }}>{user?.name}</span>
                {isPro ? <ProBadge small /> : null}
              </span>
              <span className="small truncate">{user?.email}</span>
            </span>
          </NavLink>
        </div>
      </aside>
      <main className="main">
        <Suspense fallback={<Spinner />}>
          <Outlet />
        </Suspense>
      </main>
      <nav className="tabbar" aria-label="Main navigation">
        {TABS.map(({ to, short, Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
            {({ isActive }) => (
              <>
                <Icon size={22} weight={isActive ? "fill" : "regular"} />
                {short}
              </>
            )}
          </NavLink>
        ))}
        <NavLink to={NOTIFICATIONS_PATH} className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
          {({ isActive }) => (
            <>
              <span className="tab-icon">
                <Bell size={22} weight={isActive ? "fill" : "regular"} />
                <UnreadBadge count={unread} />
              </span>
              Alerts
            </>
          )}
        </NavLink>
      </nav>
    </div>
  );
}
