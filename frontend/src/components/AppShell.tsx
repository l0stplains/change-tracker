import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, NavLink } from "react-router-dom";
import {
  Bell,
  ChevronDown,
  Eye,
  FlaskConical,
  LogOut,
  Plus,
  Settings,
  User,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { ContextProfile, Monitor } from "../lib/types";
import { MonitorModal } from "./MonitorModal";
import { useToast } from "./Toast";

interface AppShellProps {
  children: ReactNode;
}

type MonitorSavedListener = (monitor: Monitor, isNew: boolean) => void;

interface WatchModalContextValue {
  openWatchModal: (monitor?: Monitor | null) => void;
  setHideTopBarCta: (hidden: boolean) => void;
  subscribeMonitorSaved: (listener: MonitorSavedListener) => () => void;
}

const WatchModalContext = createContext<WatchModalContextValue | null>(null);

export function useWatchModal(): WatchModalContextValue {
  const ctx = useContext(WatchModalContext);
  if (!ctx) {
    throw new Error("useWatchModal must be used inside AppShell");
  }
  return ctx;
}

const NAV_ITEMS = [
  { to: "/updates", label: "Updates", icon: Bell },
  { to: "/monitors", label: "Watching", icon: Eye },
  { to: "/profiles", label: "My Profile", icon: User },
];

export function ProductWordmark() {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap text-[15px] font-bold tracking-[-0.02em] text-[#111318]">
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect x="2" y="2" width="20" height="20" rx="6" fill="#0055FF" />
        <path
          d="M7 9h10M7 13h7M7 17h4"
          stroke="#FFFFFF"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      </svg>
      <span>Change Tracker</span>
    </span>
  );
}

export function AppShell({ children }: AppShellProps) {
  const { user, unreadPriorityCount, hasMoreUnread, logout } = useAuth();
  const { notify } = useToast();

  const [menuOpen, setMenuOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<Monitor | null>(null);
  const [profiles, setProfiles] = useState<ContextProfile[]>([]);
  const [hideTopBarCta, setHideTopBarCta] = useState(false);

  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const listenersRef = useRef<Set<MonitorSavedListener>>(new Set());

  const unreadLabel = hasMoreUnread ? `${unreadPriorityCount}+` : String(unreadPriorityCount);

  // Close user dropdown on Escape or outside click
  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        e.target instanceof Node &&
        !menuContainerRef.current.contains(e.target)
      ) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const openWatchModal = useCallback((monitor?: Monitor | null) => {
    setEditingMonitor(monitor ?? null);
    setModalOpen(true);
    api.profiles
      .list()
      .then((res) => setProfiles(res.items))
      .catch(() => {});
  }, []);

  const subscribeMonitorSaved = useCallback((listener: MonitorSavedListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const handleSaved = useCallback(
    (saved: Monitor, isNew: boolean) => {
      notify(
        isNew ? `Now watching ${saved.display_name}.` : `Updated ${saved.display_name}.`,
        "success"
      );
      listenersRef.current.forEach((listener) => listener(saved, isNew));
    },
    [notify]
  );

  const contextValue = useMemo<WatchModalContextValue>(
    () => ({
      openWatchModal,
      setHideTopBarCta,
      subscribeMonitorSaved,
    }),
    [openWatchModal, subscribeMonitorSaved]
  );

  const userInitial = (user?.email?.trim()[0] || "U").toUpperCase();

  return (
    <WatchModalContext.Provider value={contextValue}>
      <div className="min-h-screen overflow-x-clip bg-white">
        {/* Sticky Consumer Top Navigation Bar (60px) */}
        <header className="sticky top-0 z-30 h-[60px] border-b border-[#E6E8EC] bg-white/95 backdrop-blur">
          <div className="mx-auto flex h-full max-w-[960px] items-center justify-between gap-2 px-4 sm:gap-3 sm:px-5">
            {/* Left: Brand */}
            <Link
              to="/updates"
              className="inline-flex min-h-[40px] shrink-0 items-center rounded-lg py-1 focus-visible:outline-2 sm:min-h-0"
            >
              <ProductWordmark />
            </Link>

            {/* Center (Desktop md+): Clean 3-item navigation */}
            <nav
              aria-label="Primary navigation"
              className="hidden items-center gap-1 md:flex"
            >
              {NAV_ITEMS.map(({ to, label }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    `inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[14px] transition-colors ${
                      isActive
                        ? "bg-[#F6F7F9] font-semibold text-[#111318]"
                        : "font-medium text-[#525866] hover:bg-[#F6F7F9]/70 hover:text-[#111318]"
                    }`
                  }
                >
                  <span>{label}</span>
                  {to === "/updates" && unreadPriorityCount > 0 && (
                    <span
                      className="inline-flex min-w-[19px] items-center justify-center rounded-full bg-[#008A52] px-1.5 py-[1px] text-[11px] font-semibold leading-[1.35] text-white tabular-nums"
                      aria-label={`${unreadLabel} unread priority updates`}
                    >
                      {unreadLabel}
                    </span>
                  )}
                </NavLink>
              ))}
            </nav>

            {/* Right: Quiet Settings icon (desktop) + Account Menu + ONE Cobalt pill CTA */}
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <NavLink
                to="/settings"
                aria-label="Settings"
                title="Settings"
                className={({ isActive }) =>
                  `hidden h-9 w-9 items-center justify-center rounded-full transition-colors md:inline-flex ${
                    isActive
                      ? "bg-[#F6F7F9] text-[#111318]"
                      : "text-[#525866] hover:bg-[#F6F7F9] hover:text-[#111318]"
                  }`
                }
              >
                <Settings className="h-[18px] w-[18px]" strokeWidth={1.9} aria-hidden="true" />
              </NavLink>

              <div className="relative" ref={menuContainerRef}>
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-label="Account and app menu"
                  className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[#E6E8EC] bg-white px-2.5 text-[13px] font-semibold text-[#525866] transition-colors hover:border-[#CFD4DC] hover:bg-[#F6F7F9] hover:text-[#111318] sm:h-9"
                >
                  <span
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#F6F7F9] text-[11.5px] font-bold text-[#111318]"
                    aria-hidden="true"
                  >
                    {userInitial}
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform duration-150 ${
                      menuOpen ? "rotate-180" : ""
                    }`}
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </button>

                {menuOpen && (
                  <div
                    role="menu"
                    aria-label="Account menu"
                    className="animate-menu absolute right-0 z-40 mt-2 w-56 rounded-2xl border border-[#E6E8EC] bg-white py-1.5"
                    style={{ boxShadow: "var(--shadow-overlay)" }}
                  >
                    {user?.email && (
                      <div className="border-b border-[#E6E8EC] px-3.5 py-2.5">
                        <div className="text-[11.5px] font-medium text-[#717A8C]">
                          Signed in as
                        </div>
                        <div
                          className="mt-0.5 truncate text-[13px] font-semibold text-[#111318]"
                          title={user.email}
                        >
                          {user.email}
                        </div>
                      </div>
                    )}

                    <div className="py-1">
                      <Link
                        to="/settings"
                        role="menuitem"
                        onClick={() => setMenuOpen(false)}
                        className="flex min-h-[40px] items-center gap-2.5 px-3.5 py-2 text-[13.5px] font-medium text-[#111318] transition-colors hover:bg-[#F6F7F9] sm:min-h-0"
                      >
                        <Settings
                          className="h-4 w-4 text-[#717A8C]"
                          strokeWidth={1.85}
                          aria-hidden="true"
                        />
                        <span>Settings</span>
                      </Link>
                      <Link
                        to="/demo-lab"
                        role="menuitem"
                        onClick={() => setMenuOpen(false)}
                        className="flex min-h-[40px] items-center gap-2.5 px-3.5 py-2 text-[13.5px] font-medium text-[#111318] transition-colors hover:bg-[#F6F7F9] sm:min-h-0"
                      >
                        <FlaskConical
                          className="h-4 w-4 text-[#717A8C]"
                          strokeWidth={1.85}
                          aria-hidden="true"
                        />
                        <span>Demo Lab</span>
                      </Link>
                    </div>

                    <div className="border-t border-[#E6E8EC] pt-1">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          logout();
                        }}
                        className="flex min-h-[40px] w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] font-medium text-[#525866] transition-colors hover:bg-[#F6F7F9] hover:text-[#111318] sm:min-h-0"
                      >
                        <LogOut
                          className="h-4 w-4 text-[#717A8C]"
                          strokeWidth={1.85}
                          aria-hidden="true"
                        />
                        <span>Sign out</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {!hideTopBarCta && (
                <button
                  type="button"
                  onClick={() => openWatchModal(null)}
                  className="btn-primary h-10 min-h-[40px] px-3.5 text-[13px] sm:h-9 sm:min-h-[36px] sm:px-4"
                >
                  <Plus className="h-4 w-4" strokeWidth={2.3} aria-hidden="true" />
                  <span className="hidden sm:inline">Watch a page</span>
                  <span className="sm:hidden">Watch</span>
                </button>
              )}
            </div>
          </div>
        </header>

        {/* Centered Reading Stage */}
        <main className="min-h-[calc(100vh-60px)] pb-24 md:pb-12">{children}</main>

        {/* Mobile 3-Tab Bottom Bar (<768px) */}
        <nav
          aria-label="Mobile navigation"
          className="fixed inset-x-0 bottom-0 z-30 flex h-[60px] items-center justify-around border-t border-[#E6E8EC] bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `relative flex min-h-[48px] flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11.5px] transition-colors ${
                  isActive
                    ? "font-semibold text-[#0055FF]"
                    : "font-medium text-[#717A8C]"
                }`
              }
            >
              <span className="relative inline-flex items-center justify-center">
                <Icon className="h-[19px] w-[19px]" strokeWidth={1.9} aria-hidden="true" />
                {to === "/updates" && unreadPriorityCount > 0 && (
                  <span
                    className="absolute -top-1.5 -right-3 inline-flex min-w-[16px] items-center justify-center rounded-full bg-[#008A52] px-1 text-[10px] font-bold leading-[1.35] text-white tabular-nums"
                    aria-label={`${unreadLabel} unread priority updates`}
                  >
                    {unreadLabel}
                  </span>
                )}
              </span>
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <MonitorModal
          open={modalOpen}
          monitor={editingMonitor}
          profiles={profiles}
          onClose={() => {
            setModalOpen(false);
            setEditingMonitor(null);
          }}
          onSaved={handleSaved}
        />
      </div>
    </WatchModalContext.Provider>
  );
}
