import { createContext, useContext } from 'react';
import type { ThemeMode } from './theme-mode';

export type { ThemeMode };

/**
 * v0.4.1 §B — the theme API other lanes code against.
 *
 * `ThemeMode` is `'light' | 'dark'` again (the third mode is retired), so every
 * existing `theme === 'dark'` read keeps its meaning and reads as "is dark in
 * force". `toggleTheme` is what the single-click header control calls: it flips
 * light ⇄ dark, claims the choice as manual, and persists it through the
 * provider's write effect. `setTheme` stays for programmatic callers/tests.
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
