import { createContext, useContext } from 'react';
import type { A11yPalette } from './a11y-palette';

export type ThemeMode = 'dark' | 'light';

export interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  /** v0.6.0 §2 — the opt-in colorblind-safe palette (a client-only preference). */
  a11yPalette: A11yPalette;
  setA11yPalette: (next: A11yPalette) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) {
    throw new Error('useTheme must be used inside ThemeProvider.');
  }
  return value;
}
