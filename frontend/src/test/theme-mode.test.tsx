import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, type ResolvedTheme } from '@/lib/telegram-theme-engine';
import {
  CONTRAST_OWNED_TOKENS,
  THEME_KEY,
  applyThemeMode,
  bootstrapThemeMode,
  isThemeMode,
  readStoredThemeMode,
  readThemeMode,
  themeOwnedTokens,
} from '@/shared/lib/theme-mode';
import { ThemeProvider } from '@/shared/lib/ThemeProvider';
import { useTheme } from '@/shared/lib/theme-context';

/**
 * ADR-0020 §2 — one theme preference, three modes (`light | dark | contrast`).
 *
 * Covers the four contracts the browser hits, in order:
 *   1. the pre-paint bootstrap sets the attribute (and the `.dark` projection) and
 *      never writes storage;
 *   2. an explicit pick is the only writer, and one key is the whole story —
 *      including the read-only migration of the two pre-merge spellings;
 *   3. `applyTheme` stops inlining the 26 rows the contrast layer owns while
 *      `data-theme='contrast'` is set, and restores them when the mode leaves;
 *   4. the provider exposes the three-mode API to the two call sites that read it.
 */
const html = () => document.documentElement;

function theme(tokens: Record<string, string>): ResolvedTheme {
  return {
    mode: 'dark',
    source: 'manual',
    tokens,
    report: {
      accentHue: null,
      hueDistance: { success: null, info: null, warning: null, destructive: null },
      contrast: {},
      shiftedRoles: [],
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  delete html().dataset.theme;
  delete html().dataset.a11yPalette;
  html().removeAttribute('style');
  html().classList.remove('dark');
});

describe('bootstrapThemeMode (pre-paint, read-only)', () => {
  it('applies the stored mode and its `.dark` projection without re-writing it', () => {
    window.localStorage.setItem(THEME_KEY, 'light');
    expect(bootstrapThemeMode()).toBe('light');
    expect(html().dataset.theme).toBe('light');
    expect(html().classList.contains('dark')).toBe(false);
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');
  });

  it('keeps the `.dark` class for the dark mode and drops it for contrast', () => {
    window.localStorage.setItem(THEME_KEY, 'dark');
    bootstrapThemeMode();
    expect(html().classList.contains('dark')).toBe(true);

    applyThemeMode('contrast');
    expect(html().dataset.theme).toBe('contrast');
    // Tailwind's `dark:` variant must not fire in the contrast layer.
    expect(html().classList.contains('dark')).toBe(false);
    expect(readThemeMode()).toBe('contrast');
  });

  it('writes nothing when no explicit choice is stored (no-storage invariant)', () => {
    bootstrapThemeMode();
    expect(window.localStorage.length, 'an automatic boot must not write storage').toBe(0);
    expect(readStoredThemeMode()).toBeNull();
  });

  it('migrates the pre-merge keys on read without writing the new key', () => {
    window.localStorage.setItem('telegram-crm:theme', 'light');
    window.localStorage.setItem('telegram-crm:theme-manual', '1');
    expect(readStoredThemeMode()).toBe('light');
    bootstrapThemeMode();
    expect(html().dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
    expect(window.localStorage.getItem('telegram-crm:theme')).toBe('light');
  });

  it('migrates the v0.6.0 colorblind flag to the contrast mode', () => {
    window.localStorage.setItem('a11y_palette', 'colorblind');
    expect(readStoredThemeMode()).toBe('contrast');
    bootstrapThemeMode();
    expect(html().dataset.theme).toBe('contrast');
  });

  it('ignores values that are not a mode', () => {
    for (const stored of ['CONTRAST', 'high-contrast', '', 'auto']) {
      window.localStorage.setItem(THEME_KEY, stored);
      expect(isThemeMode(stored), `stored value "${stored}"`).toBe(false);
      expect(readStoredThemeMode()).toBeNull();
    }
  });

  it('survives a storage that throws (private mode / disabled storage)', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError: storage disabled');
    });
    try {
      expect(() => bootstrapThemeMode()).not.toThrow();
      expect(readStoredThemeMode()).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('applyTheme × contrast mode', () => {
  const TOKENS = {
    card: '#0A0A0A',
    background: '#000000',
    primary: '#111111',
    'primary-text': '#222222',
    'primary-soft': '#333333',
    'success-foreground': '#444444',
    'warning-foreground': '#555555',
    'info-foreground': '#666666',
    destructive: '#777777',
    ring: '#888888',
  };

  it('inlines every token in light and dark (those modes own nothing)', () => {
    for (const mode of ['light', 'dark'] as const) {
      applyThemeMode(mode);
      expect(themeOwnedTokens()).toEqual([]);
      applyTheme(theme(TOKENS), html());
      for (const [name, value] of Object.entries(TOKENS)) {
        expect(html().style.getPropertyValue(`--${name}`), `${mode} --${name}`).toBe(value);
      }
    }
  });

  it('removes every CSS-owned row while the contrast mode is in force', () => {
    applyThemeMode('contrast');
    expect(themeOwnedTokens()).toEqual(CONTRAST_OWNED_TOKENS);
    applyTheme(theme(TOKENS), html());

    for (const name of CONTRAST_OWNED_TOKENS) {
      expect(html().style.getPropertyValue(`--${name}`), `--${name} must not be inlined`).toBe('');
    }
  });

  it('restores the engine values when the mode leaves contrast', () => {
    applyThemeMode('contrast');
    applyTheme(theme(TOKENS), html());
    applyThemeMode('dark');
    applyTheme(theme(TOKENS), html());
    expect(html().style.getPropertyValue('--primary')).toBe('#111111');
    expect(html().style.getPropertyValue('--background')).toBe('#000000');
  });

  it('honours an explicit skip list, including the prefix semantics', () => {
    applyThemeMode('light');
    applyTheme(theme(TOKENS), html(), { skip: ['primary', 'success'] });
    expect(html().style.getPropertyValue('--primary')).toBe('');
    expect(html().style.getPropertyValue('--primary-text')).toBe('');
    expect(html().style.getPropertyValue('--primary-soft')).toBe('');
    expect(html().style.getPropertyValue('--success-foreground')).toBe('');
    expect(html().style.getPropertyValue('--warning-foreground')).toBe('#555555');
  });
});

function ModeProbe() {
  const { theme: mode, setTheme } = useTheme();
  return (
    <div>
      <p data-testid="mode">{mode}</p>
      <button type="button" onClick={() => setTheme('light')}>
        light
      </button>
      <button type="button" onClick={() => setTheme('contrast')}>
        contrast
      </button>
    </div>
  );
}

describe('ThemeProvider × three modes', () => {
  it('writes nothing on an automatic mount (no-storage invariant)', () => {
    render(
      <ThemeProvider initialTheme={null}>
        <ModeProbe />
      </ThemeProvider>,
    );
    expect(window.localStorage.length, 'an automatic mount must not write storage').toBe(0);
    // No Telegram client in jsdom, no stored choice → the pre-merge default.
    expect(screen.getByTestId('mode')).toHaveTextContent('dark');
    expect(html().dataset.theme).toBe('dark');
  });

  it('mirrors a stored mode on mount without writing it again', () => {
    window.localStorage.setItem(THEME_KEY, 'light');
    render(
      <ThemeProvider initialTheme={null}>
        <ModeProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('mode')).toHaveTextContent('light');
    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');
  });

  it('persists an explicit pick in the single key and applies the mode', async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider initialTheme={null}>
        <ModeProbe />
      </ThemeProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'contrast' }));
    expect(screen.getByTestId('mode')).toHaveTextContent('contrast');
    expect(html().dataset.theme).toBe('contrast');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('contrast');

    await user.click(screen.getByRole('button', { name: 'light' }));
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');
    expect(html().dataset.theme).toBe('light');
    // Exactly one key ever exists: the legacy pair is cleared by the explicit pick.
    expect(window.localStorage.length).toBe(1);
  });

  it('normalizes a migrated pre-merge choice into the single key', () => {
    window.localStorage.setItem('a11y_palette', 'colorblind');
    render(
      <ThemeProvider initialTheme={null}>
        <ModeProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('mode')).toHaveTextContent('contrast');
    expect(html().dataset.theme).toBe('contrast');
    // A legacy choice was explicit, so the mount normalizes it into the one key the
    // app reads from now on. Auto mode (no legacy value, no key) writes nothing.
    expect(window.localStorage.getItem(THEME_KEY)).toBe('contrast');
  });
});
