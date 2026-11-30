import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { ThemePreference } from "../theme";

export const destinations = [
  ["dashboard", "Dashboard"], ["today", "Today"], ["upcoming", "Upcoming"],
  ["calendar", "Calendar"], ["completed", "Completed"], ["projects", "Projects"],
  ["insights", "Insights"], ["settings", "Settings"], ["inbox", "Inbox"],
] as const;
export type Destination = typeof destinations[number][0];

interface AppShellProps {
  active: Destination;
  title: string;
  theme: ThemePreference;
  onThemeChange: (value: ThemePreference) => void;
  organization?: (onNavigate?: () => void) => ReactNode;
  onSearch?: (() => void) | undefined;
  children: ReactNode;
}

const glyphs: Record<Destination, string> = {
  dashboard: "⌂", today: "✓", upcoming: "→", calendar: "□",
  completed: "●", projects: "▱", insights: "↗", settings: "⚙", inbox: "▤",
};
const mobilePrimary = new Set<Destination>(["dashboard", "today", "inbox", "projects"]);

export function AppShell({ active, title, theme, onThemeChange, organization, onSearch, children }: AppShellProps): ReactElement {
  const [moreOpen, setMoreOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  useEffect(() => { document.title = `TODOPWA · ${title}`; }, [title]);
  useEffect(() => {
    if (!moreOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !(event.target instanceof Node) || !sidebar.current?.contains(event.target)) return;
      event.preventDefault();
      setMoreOpen(false);
      more.current?.focus();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [moreOpen]);
  const navigateFromMore = () => {
    setMoreOpen(false);
    document.getElementById("main-content")?.focus();
  };
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <aside ref={sidebar} className="sidebar" aria-label="Application sidebar">
        <a className="brand" href="#/dashboard">
          <span className="brand-mark" aria-hidden="true">T</span>
          <span><strong>Todo</strong>{" "}<small>Make space for progress</small></span>
        </a>
        <nav className="primary-nav" aria-label="Primary navigation">
          {destinations.map(([id, label]) => (
            <a key={id} href={`#/${id}`} aria-current={active === id ? "page" : undefined} className={mobilePrimary.has(id) ? undefined : "nav-secondary"}>
              <span aria-hidden="true">{glyphs[id]}</span><span>{label}</span>
            </a>
          ))}
          <button ref={more} type="button" className="mobile-more" aria-expanded={moreOpen}
            aria-controls={moreOpen ? "mobile-overflow" : undefined}
            data-current={!mobilePrimary.has(active) ? "true" : undefined} onClick={() => setMoreOpen((open) => !open)}>
            <span aria-hidden="true">•••</span><span>More</span>
          </button>
        </nav>
        {organization?.()}
        {moreOpen && (
          <nav id="mobile-overflow" className="mobile-overflow" aria-label="More navigation">
            {destinations.filter(([id]) => !mobilePrimary.has(id)).map(([id, label]) => <a key={id} href={`#/${id}`}
              aria-current={active === id ? "page" : undefined} onClick={navigateFromMore}>{label}</a>)}
            {organization?.(navigateFromMore)}
          </nav>
        )}
        <div className="sidebar-note"><span aria-hidden="true">✦</span><p><strong>Local by design</strong><br />Your tasks stay on this device.</p></div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div><p className="eyebrow">My workspace</p><h1>{title}</h1></div>
          <div className="topbar-actions">
            {onSearch && <button type="button" className="secondary-button" onClick={onSearch}>Global search</button>}
            <label className="theme-control"><span className="sr-only">Theme</span>
              <select aria-label="Theme" value={theme} onChange={(event) => onThemeChange(event.target.value as ThemePreference)}>
                <option value="system">System theme</option><option value="light">Light theme</option><option value="dark">Dark theme</option>
              </select>
            </label>
          </div>
        </header>
        <main id="main-content" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
