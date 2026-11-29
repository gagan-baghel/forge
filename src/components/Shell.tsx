import { useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useBack } from "@/hooks/useBack";
import clsx from "clsx";
import { Icon } from "./Icon";
import { SaveWarning } from "./SaveWarning";
import { CommandPalette } from "./CommandPalette";
import { useSettings } from "@/stores/settings";
import { useChannelRuntime } from "@/stores/channelRuntime";
import { isDesktop } from "@/lib/platform";
import { useUpdate } from "@/stores/update";

interface NavItem {
  label: string;
  to: string;
  icon: string;
  /** Other routes that belong to this item; it stays highlighted on them. */
  also?: string[];
}

const PRIMARY: NavItem[] = [
  { label: "Home", to: "/", icon: "home" },
  { label: "Chats", to: "/agents", icon: "message" },
  { label: "Explore", to: "/marketplace", icon: "spark" },
];
const MORE: NavItem[] = [
  { label: "Manage packs", to: "/gaps", icon: "grid", also: ["/workshop", "/architect"] },
  { label: "Knowledge", to: "/knowledge", icon: "book", also: ["/memory"] },
  { label: "Schedules", to: "/schedules", icon: "clock" },
  { label: "Activity", to: "/runs", icon: "activity", also: ["/observability"] },
  { label: "Phone access", to: "/remote", icon: "phone" },
  { label: "Terminal", to: "/terminal", icon: "terminal" },
];

function isActive(item: NavItem, path: string): boolean {
  const under = (p: string) => (p === "/" ? path === "/" : path === p || path.startsWith(`${p}/`));
  return under(item.to) || (item.also ?? []).some(under);
}

/** The Forge mark: an anvil on a plate, with one ember spark. Same silhouette
 *  as the app icon (scripts/make_icon.py). */
export function ForgeMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <rect x="1" y="1" width="22" height="22" rx="4" fill="rgb(var(--primary))" />
      <path
        d="M4.3 9.58 8.26 8.7h9.9v2.53h-3.08l-1.32 1.43v1.76l2.2 1.54v1.76H7.6v-1.76l2.2-1.54v-1.76l-1.32-1.21L4.3 10.13z"
        fill="rgb(var(--on-primary))"
      />
      <rect x="16.4" y="4.5" width="2.4" height="2.4" rx="0.3" fill="rgb(var(--accent))" />
    </svg>
  );
}

function Brand() {
  return (
    // On desktop the window's traffic lights sit over this corner.
    <div
      className={clsx("flex h-12 items-center gap-2.5", isDesktop() ? "pl-[84px] pr-4" : "px-4")}
      data-tauri-drag-region
    >
      <ForgeMark />
      <span className="text-[14.5px] font-semibold tracking-tight">Forge</span>
    </div>
  );
}

function NavRow({ item, badge }: { item: NavItem; badge?: ReactNode }) {
  const active = isActive(item, useLocation().pathname);
  return (
    <Link
      to={item.to}
      aria-current={active ? "page" : undefined}
      title={item.label}
      className={clsx(
        "group relative flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm transition-colors",
        active ? "bg-brand/10 font-semibold text-ink" : "text-ink-2 hover:text-ink",
      )}
    >
      {active && <span aria-hidden className="absolute -left-3 top-1.5 bottom-1.5 w-[2px] bg-brand" />}
      <Icon
        name={item.icon}
        size={19}
        className={clsx("shrink-0", active ? "text-brand" : "text-ink-3 group-hover:text-ink-2")}
      />
      <span className="min-w-0 flex-1 leading-snug">{item.label}</span>
      {badge}
    </Link>
  );
}

function Sidebar() {
  const approvals = useChannelRuntime((s) => s.approvals.length);
  const userName = useSettings((s) => s.userName);
  const path = useLocation().pathname;
  const [expanded, setExpanded] = useState<{ path: string; open: boolean } | null>(null);
  const showMore = expanded?.path === path ? expanded.open : MORE.some((item) => isActive(item, path));
  return (
    <aside className="flex h-full forge-sidebar w-[188px] shrink-0 flex-col border-r border-border bg-surface/40 lg:w-[216px]">
      <Brand />
      <div className="px-3 pb-5 pt-4">
        <button
          onClick={() => window.dispatchEvent(new Event("forge:command-open"))}
          className="flex h-10 w-full items-center gap-2 rounded-xl px-3 text-sm text-ink-3 hover:bg-surface-2 hover:text-ink"
        >
          <Icon name="search" size={18} />
          <span className="flex-1 text-left">Search</span>
          <kbd className="kbd">⌘K</kbd>
        </button>
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-3" aria-label="Main">
        {PRIMARY.map((item) => (
          <NavRow key={item.to} item={item} />
        ))}
        <div className="pt-5">
          <button
            onClick={() => setExpanded({ path, open: !showMore })}
            aria-expanded={showMore}
            aria-controls="more-navigation"
            className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-[15px] text-ink-2 hover:bg-surface-2"
          >
            <Icon name="grid" size={19} />
            <span className="flex-1 text-left">More</span>
            {approvals > 0 && <span className="rounded-full bg-warn/15 px-2 text-xs text-warn">{approvals}</span>}
            <Icon name="chevron" size={14} className={showMore ? "rotate-90" : ""} />
          </button>
          {showMore && (
            <div id="more-navigation" className="mt-2 space-y-1 border-l border-border pl-2">
              {MORE.map((item) => (
                <NavRow key={item.to} item={item} />
              ))}
            </div>
          )}
        </div>
      </nav>
      <div className="space-y-2 p-3">
        {approvals > 0 && (
          <NavRow
            item={{ label: "Needs your OK", to: "/remote", icon: "shield" }}
            badge={<span className="text-warn">{approvals}</span>}
          />
        )}
        <UpdateButton />
        <NavRow item={{ label: "Settings", to: "/settings", icon: "settings" }} />
        <div className="flex items-center gap-2 border-t border-border px-3 pt-4 pb-2 text-xs text-ink-3">
          <Icon name="lock" size={13} />
          <span>{userName || "Your workspace"} · on this device</span>
        </div>
      </div>
    </aside>
  );
}

/** Shown only when a newer release is out: one click updates and restarts. */
function UpdateButton() {
  const { status, version, progress, error, install } = useUpdate();
  if (status !== "available" && status !== "downloading") return null;
  const busy = status === "downloading";
  return (
    <div className="anim-rise mt-1">
      <button
        onClick={() => void install()}
        disabled={busy}
        className="btn-primary h-auto w-full justify-start gap-2 px-2.5 py-2 text-left text-[13px]"
      >
        <Icon name="download" size={14} />
        <span className="flex-1 truncate">
          {busy ? `Updating… ${progress !== undefined ? `${progress}%` : ""}` : `Update to v${version}`}
        </span>
        {!busy && <span className="font-mono text-[10px] opacity-80">restart</span>}
      </button>
      {busy && (
        <div
          className="mt-1 h-[3px] overflow-hidden rounded-sm bg-surface-3"
          role="progressbar"
          aria-valuenow={progress ?? 0}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="h-full bg-brand transition-[width] duration-200" style={{ width: `${progress ?? 0}%` }} />
        </div>
      )}
      {error && <p className="mt-1 px-1 text-[11px] text-danger">{error}</p>}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-bg text-ink">
      <Sidebar />
      <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
      <CommandPalette />
      <SaveWarning />
    </div>
  );
}

/** Standard page header used across views. */
export function PageHeader({
  title,
  subtitle,
  actions,
  tabs,
  back,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  /** Sibling pages, from `TABS`; rendered as a tab row under the title. */
  tabs?: { label: string; to: string }[];
  /** Back to the previous screen; `to` and `label` are the parent, used only
   *  when the page was opened fresh and there is nothing to go back to. */
  back?: { to: string; label: string };
}) {
  return (
    <div className="sticky top-0 z-10 border-b border-border bg-bg" data-tauri-drag-region>
      <div className="mx-auto max-w-6xl px-5 lg:px-8">
        <div
          className={clsx(
            "flex min-h-[76px] flex-wrap items-center justify-between gap-x-4 gap-y-3",
            tabs ? "pb-2 pt-4" : "py-4",
          )}
        >
          <div className="min-w-0 flex-1 basis-56">
            {back && <BackLink {...back} />}
            <h1 className="break-words text-xl font-semibold leading-tight tracking-tight">{title}</h1>
            {subtitle && <p className="mt-1 max-w-xl break-words text-sm leading-snug text-ink-3">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {tabs && (
          <nav className="-mb-px mt-1 flex flex-wrap gap-x-5 gap-y-1" aria-label={`${title} sections`}>
            {tabs.map((t) => (
              <NavLink
                key={t.to}
                to={t.to}
                end
                className={({ isActive }) =>
                  clsx(
                    "border-b-2 pb-2.5 text-[13px] transition-colors",
                    isActive ? "border-brand font-medium text-ink" : "border-transparent text-ink-3 hover:text-ink-2",
                  )
                }
              >
                {t.label}
              </NavLink>
            ))}
          </nav>
        )}
      </div>
    </div>
  );
}

/** "← Back": the previous screen, or "← Packs" (the parent) when there isn't one. */
export function BackLink({ to, label }: { to: string; label: string }) {
  const { back, hasHistory } = useBack(to);
  return (
    <button onClick={back} className="group mb-0.5 inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink">
      <Icon name="chevron" size={12} className="rotate-180 transition-transform group-hover:-translate-x-0.5" />
      {hasHistory ? "Back" : label}
    </button>
  );
}

/** The icon-only back arrow in full-height page headers (agent, pack chat). */
export function BackButton({ fallback, label }: { fallback: string; label: string }) {
  const { back, hasHistory } = useBack(fallback);
  return (
    <button
      onClick={back}
      className="btn-ghost h-7 w-7 px-0"
      aria-label={hasHistory ? "Back" : `Back to ${label}`}
      title={hasHistory ? "Back" : label}
    >
      <Icon name="chevron" size={16} className="rotate-180" />
    </button>
  );
}

/** Standard page body width and padding. */
export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("anim-rise mx-auto w-full max-w-6xl px-5 py-7 lg:px-8", className)}>{children}</div>;
}
