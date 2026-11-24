export type ThemeMode = 'auto' | 'light' | 'dark';

export const THEME_KEY = 'mrp.theme';

/** Applies the theme on <html>; "auto" follows the operating system. */
export function applyTheme(mode: ThemeMode): void {
  if (mode === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = mode;
}

export function readTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_KEY);
    const mode = raw ? (JSON.parse(raw) as unknown) : 'auto';
    return mode === 'light' || mode === 'dark' ? mode : 'auto';
  } catch {
    return 'auto';
  }
}

export const nextTheme = (mode: ThemeMode): ThemeMode => (mode === 'auto' ? 'light' : mode === 'light' ? 'dark' : 'auto');
