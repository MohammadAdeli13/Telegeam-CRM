import { createContext, useContext } from 'react';
import type { ThemeMode } from './theme-mode';

export type { ThemeMode };

/**
 * v0.4.0 QA sweep §2.1 — the theme API other lanes code against.
 *
 * `theme` was widened from `'light' | 'dark'` to the three-mode union, so every
 * existing `theme === 'dark'` read keeps its meaning. `toggleTheme` survives as
 * the light ⇄ dark shortcut for programmatic toggles (a persisted `contrast`
 * choice toggles to `light`); the picker itself calls `setTheme`.
 */
export interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (mode: ThemeMode) => void;
  toggleTheme: () => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) {
    throw new Error('useTheme must be used inside ThemeProvider.');
  }
  return value;
}
