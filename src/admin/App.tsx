import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Blocks,
  Bot,
  ExternalLink,
  FileText,
  FolderOpen,
  Images,
  LayoutDashboard,
  LogOut,
  Menu,
  Newspaper,
  Palette,
  Puzzle,
  Settings as SettingsIcon,
  Sparkles,
  Tags,
  X,
} from "lucide-react";
import { api, errorMessage, setCsrfToken } from "./api";
import type { SessionInfo } from "./types";
import { RouterProvider, adminSegments, useRouter } from "./router";
import { Badge, Spinner, useToast } from "./ui";
import { AuthBrand, LoginScreen, SetupScreen } from "./screens/Auth";
import { DashboardScreen } from "./screens/Dashboard";
import { PagesScreen } from "./screens/Pages";
import { ComponentsScreen } from "./screens/Components";
import { BlogsScreen } from "./screens/Blogs";
import { GalleryScreen } from "./screens/Gallery";
import { MediaScreen } from "./screens/Media";
import { PluginsScreen } from "./screens/Plugins";
import { AppearanceScreen } from "./screens/Appearance";
import { SettingsScreen } from "./screens/Settings";
import { AiBuilderScreen } from "./screens/AiBuilder";
import { TagsScreen } from "./screens/Tags";
import { PluginAdminScreen } from "./screens/PluginAdmin";

const ICONS: Record<string, React.ComponentType<{ size?: number }>> = {
  "layout-dashboard": LayoutDashboard,
  file: FileText,
  blocks: Blocks,
  component: Blocks,
  newspaper: Newspaper,
  images: Images,
  folder: FolderOpen,
  puzzle: Puzzle,
  palette: Palette,
  settings: SettingsIcon,
  bot: Bot,
  sparkles: Sparkles,
  tags: Tags,
};

function iconFor(name: string) {
  return ICONS[name] ?? Puzzle;
}

/** Treat `/admin/plugins/cn-form` and `/admin/plugins/cn-form/` as the same route. */
function normalizePath(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

interface NavItem {
  label: string;
  path: string;
  icon: string;
}

export default function App() {
  return (
    <RouterProvider>
      <Root />
    </RouterProvider>
  );
}

function Root() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);

  const loadSession = useCallback(async () => {
    try {
      const info = await api<SessionInfo>("/api/auth/session");
      setCsrfToken(info.csrf);
      setSession(info);
      setFatal(null);
    } catch (cause) {
      setFatal(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    const handler = () => {
      setCsrfToken(null);
      setSession((current) =>
        current ? { ...current, authenticated: false, user: null, csrf: null } : current,
      );
    };
    window.addEventListener("cfpress:unauthorized", handler);
    return () => window.removeEventListener("cfpress:unauthorized", handler);
  }, []);

  if (loading) {
    return (
      <div className="auth-page">
        <Spinner label="Loading CFPress" />
      </div>
    );
  }

  if (fatal && !session) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <AuthBrand />
          <div className="callout callout-danger">{fatal}</div>
          <button className="btn btn-primary btn-md" onClick={() => void loadSession()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!session?.setupComplete) {
    return <SetupScreen onDone={() => void loadSession()} />;
  }

  if (!session.authenticated || !session.user) {
    return <LoginScreen siteName={session.siteName} onDone={() => void loadSession()} />;
  }

  return <Shell session={session} onSessionChange={loadSession} />;
}

function Shell({ session, onSessionChange }: { session: SessionInfo; onSessionChange: () => void }) {
  const { path, navigate } = useRouter();
  const { notify } = useToast();
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 900);
  const segments = adminSegments(path);
  const section = segments[0] ?? "dashboard";

  useEffect(() => {
    // On compact screens the sidebar is an overlay, so close it after navigating.
    if (window.innerWidth <= 900) setSidebarOpen(false);
  }, [path]);

  useEffect(() => {
    const compact = window.matchMedia("(max-width: 900px)");
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setSidebarOpen(false);
    };
    compact.addEventListener("change", onChange);
    return () => compact.removeEventListener("change", onChange);
  }, []);

  const nav: NavItem[] = [
    { label: "Dashboard", path: "/admin/", icon: "layout-dashboard" },
    { label: "Pages", path: "/admin/pages", icon: "file" },
    { label: "Components", path: "/admin/components", icon: "blocks" },
    { label: "Blogs", path: "/admin/blogs", icon: "newspaper" },
    { label: "Gallery", path: "/admin/gallery", icon: "images" },
    { label: "Media", path: "/admin/media", icon: "folder" },
    { label: "Tags", path: "/admin/tags", icon: "tags" },
    { label: "AI Builder", path: "/admin/ai", icon: "sparkles" },
  ];

  const systemNav: NavItem[] = [
    { label: "Plugins", path: "/admin/plugins", icon: "puzzle" },
    { label: "Appearance", path: "/admin/appearance", icon: "palette" },
    { label: "Settings", path: "/admin/settings", icon: "settings" },
  ];

  const pluginNav: NavItem[] = (session.pluginNav ?? []).map((item) => ({
    label: item.label,
    path: `/admin/plugins/${item.slug}`,
    icon: item.icon,
  }));

  async function logout() {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
    setCsrfToken(null);
    onSessionChange();
  }

  const title = useMemo(() => {
    const all = [...nav, ...systemNav, ...pluginNav];
    const current = normalizePath(path);
    return all.find((item) => {
      const target = normalizePath(item.path);
      // `/admin` is a prefix of every admin route, so match it exactly.
      if (target === "/admin") return current === "/admin";
      return current === target || current.startsWith(`${target}/`);
    })?.label ?? "CFPress";
  }, [path, nav, systemNav, pluginNav]);

  function isActive(item: NavItem): boolean {
    const current = normalizePath(path);
    const target = normalizePath(item.path);
    if (target === "/admin") return current === "/admin";
    return current === target || current.startsWith(`${target}/`);
  }

  return (
    <div className={`app-shell ${sidebarOpen ? "" : "is-sidebar-collapsed"}`}>
      <aside className={`sidebar ${sidebarOpen ? "is-open" : ""}`}>
        <div className="sidebar-brand">
          <svg className="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
            <rect width="40" height="40" rx="10" fill="#4F46E5" />
            <path d="M13 12h11a5 5 0 0 1 0 10h-6l-5 5V12Z" fill="#fff" />
            <circle cx="27" cy="27" r="3" fill="#A5B4FC" />
          </svg>
          <span>CFPress</span>
        </div>

        <nav aria-label="Main">
          {nav.map((item) => {
            const Icon = iconFor(item.icon);
            return (
              <button
                key={item.path}
                className={`nav-link ${isActive(item) ? "is-active" : ""}`}
                onClick={() => navigate(item.path)}
              >
                <Icon size={17} />
                {item.label}
              </button>
            );
          })}

          {pluginNav.length > 0 ? <div className="nav-section-label">Plugins</div> : null}
          {pluginNav.map((item) => {
            const Icon = iconFor(item.icon);
            return (
              <button
                key={`${item.path}-${item.label}`}
                className={`nav-link ${isActive(item) ? "is-active" : ""}`}
                onClick={() => navigate(item.path)}
              >
                <Icon size={17} />
                {item.label}
              </button>
            );
          })}

          <div className="nav-section-label">System</div>
          {systemNav.map((item) => {
            const Icon = iconFor(item.icon);
            return (
              <button
                key={item.path}
                className={`nav-link ${isActive(item) ? "is-active" : ""}`}
                onClick={() => navigate(item.path)}
              >
                <Icon size={17} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-spacer" />
        <div className="sidebar-user">
          <div className="sidebar-user-email" title={session.user?.email ?? ""}>
            {session.user?.email ?? ""}
          </div>
          <button className="nav-link" onClick={() => void logout()}>
            <LogOut size={17} />
            Sign out
          </button>
        </div>
      </aside>

      <div className="main-column">
        <div className="mobile-bar topbar">
          <button
            className="icon-btn"
            aria-label={sidebarOpen ? "Close menu" : "Open menu"}
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen((value) => !value)}
          >
            {sidebarOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          <strong>CFPress</strong>
          <span />
        </div>
        <header className="topbar">
          <div className="topbar-head">
            <button
              className="icon-btn topbar-menu-btn"
              aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
              aria-expanded={sidebarOpen}
              onClick={() => setSidebarOpen((value) => !value)}
            >
              {sidebarOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
            <div className="topbar-title">
              {session.siteName} · <strong style={{ color: "var(--slate)" }}>{title}</strong>
            </div>
          </div>
          <div className="topbar-actions">
            {session.devAutoLogin ? <Badge tone="warning">Dev auto-login</Badge> : null}
            <a className="btn btn-sm btn-secondary" href="/" target="_blank" rel="noreferrer">
              <ExternalLink size={14} /> View site
            </a>
          </div>
        </header>

        <main className="content">
          <RouteView segments={segments} section={section} onSessionChange={onSessionChange} />
        </main>
      </div>
    </div>
  );
}

function RouteView({
  segments,
  section,
  onSessionChange,
}: {
  segments: string[];
  section: string;
  onSessionChange: () => void;
}) {
  const second = segments[1];
  switch (section) {
    case "dashboard":
      return <DashboardScreen />;
    case "pages":
      return second ? <PagesScreen id={second} /> : <PagesScreen />;
    case "components":
      return second ? <ComponentsScreen id={second} /> : <ComponentsScreen />;
    case "blogs":
      return second ? <BlogsScreen id={second} /> : <BlogsScreen />;
    case "gallery":
      return second ? <GalleryScreen id={second} /> : <GalleryScreen />;
    case "media":
      return <MediaScreen />;
    case "tags":
      return <TagsScreen />;
    case "plugins":
      return second
        ? <PluginAdminScreen slug={second} subPath={segments.slice(2).join("/")} />
        : <PluginsScreen />;
    case "appearance":
      return <AppearanceScreen />;
    case "settings":
      return second ? (
        <SettingsScreen tab={second} onSessionChange={onSessionChange} />
      ) : (
        <SettingsScreen onSessionChange={onSessionChange} />
      );
    case "ai":
      return <AiBuilderScreen id={second} />;
    default:
      return <DashboardScreen />;
  }
}
