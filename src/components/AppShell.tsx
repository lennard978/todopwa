import { useState, type ReactElement, type ReactNode } from "react";
import type { ThemePreference } from "../theme";

export const destinations = [
  ["dashboard", "Dashboard"], ["today", "Today"], ["upcoming", "Upcoming"],
  ["calendar", "Calendar"], ["completed", "Completed"], ["projects", "Projects"],
  ["insights", "Insights"], ["settings", "Settings"],
] as const;
export type Destination = typeof destinations[number][0];

interface AppShellProps {
  active: Destination;
  title: string;
  theme: ThemePreference;
  onThemeChange: (value: ThemePreference) => void;
  children: ReactNode;
}

const glyphs: Record<Destination, string> = {
  dashboard: "⌂", today: "✓", upcoming: "→", calendar: "□",
  completed: "●", projects: "▱", insights: "↗", settings: "⚙",
};

export function AppShell({ active, title, theme, onThemeChange, children }: AppShellProps): ReactElement {
  const [moreOpen, setMoreOpen] = useState(false);
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <aside className="sidebar" aria-label="Application sidebar">
        <a className="brand" href="#/today" aria-label="TODOPWA home">
          <span className="brand-mark" aria-hidden="true">T</span>
          <span><strong>Todo</strong><small>Make space for progress</small></span>
        </a>
        <nav className="primary-nav" aria-label="Primary navigation">
          {destinations.map(([id, label], index) => (
            <a key={id} href={`#/${id}`} aria-current={active === id ? "page" : undefined} className={index > 3 ? "nav-secondary" : undefined}>
              <span aria-hidden="true">{glyphs[id]}</span><span>{label}</span>
            </a>
          ))}
          <button type="button" className="mobile-more" aria-expanded={moreOpen} aria-controls="mobile-overflow" onClick={() => setMoreOpen((open) => !open)}>
            <span aria-hidden="true">•••</span><span>More</span>
          </button>
        </nav>
        {moreOpen && (
          <nav id="mobile-overflow" className="mobile-overflow" aria-label="More navigation">
            {destinations.slice(4).map(([id, label]) => <a key={id} href={`#/${id}`} onClick={() => setMoreOpen(false)}>{label}</a>)}
          </nav>
        )}
        <div className="sidebar-note"><span aria-hidden="true">✦</span><p><strong>Local by design</strong><br />Your tasks stay on this device.</p></div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div><p className="eyebrow">My workspace</p><h1>{title}</h1></div>
          <div className="topbar-actions">
            <button type="button" className="search-placeholder" disabled aria-describedby="search-status"><span aria-hidden="true">⌕</span> Search</button>
            <span id="search-status" className="sr-only">Search is planned for a future checkpoint.</span>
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
