import { useCallback, useEffect, useState } from "react";

export const THEME_STORAGE_KEY = "todopwa:theme";
export type ThemePreference = "light" | "dark" | "system";

const isThemePreference = (value: unknown): value is ThemePreference =>
  value === "light" || value === "dark" || value === "system";

export const readThemePreference = (storage: Storage = window.localStorage): ThemePreference => {
  try {
    const stored = storage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : "system";
  } catch {
    return "system";
  }
};

const systemIsDark = (): boolean =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;

export const resolveTheme = (preference: ThemePreference): "light" | "dark" =>
  preference === "system" ? (systemIsDark() ? "dark" : "light") : preference;

export const applyTheme = (preference: ThemePreference): void => {
  document.documentElement.dataset.theme = resolveTheme(preference);
  document.documentElement.style.colorScheme = resolveTheme(preference);
};

export const useTheme = (): [ThemePreference, (preference: ThemePreference) => void] => {
  const [preference, setPreference] = useState<ThemePreference>(readThemePreference);

  useEffect(() => {
    applyTheme(preference);
    if (preference !== "system" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (): void => applyTheme("system");
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [preference]);

  const updatePreference = useCallback((next: ThemePreference): void => {
    setPreference(next);
    try { window.localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* Theme persistence is optional. */ }
  }, []);

  return [preference, updatePreference];
};
