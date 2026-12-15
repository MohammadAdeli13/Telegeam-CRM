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
 * v0.4.1 §B — one theme preference, two modes (`light | dark`).
 *
 * Covers the contracts the browser hits, in order:
 *   1. the pre-paint bootstrap sets the attribute (and the `.dark` projection) and
 *      creates no key;
 *   2. a retired `contrast` value is migrated to `dark` AND written back, so the
 *      third mode can never be applied again — and `applyThemeMode` refuses the
 *      retired value even if a caller reaches it with one (§B.1/§B.3);
 *   3. an explicit pick is the only other writer, and one key is the whole story —
 *      including the read-only migration of the two pre-merge spellings;
 *   4. the parked `contrast` stylesheet layer is still measured: `applyTheme`
 *      removes the 26 rows it owns while that attribute is set, and restores them
 *      on exit (§B.4 — the layer is quarantined, not deleted).
 */
const html = () => document.documentElement;

function theme(tokens: Record<string, string>): ResolvedTheme {
  return {
    mode: 'dark',
    source: 'manual',
    tokens,
    report: {
      accentHue: null,
      hueDistance: { success: null, info: null, destructive: null, warning: null },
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

describe('bootstrapThemeMode (pre-paint, no key created)', () => {
  it('applies the stored mode and its `.dark` projection without re-writing it', () => {
    window.localStorage.setItem(THEME_KEY, 'light');
    expect(bootstrapThemeMode()).toBe('light');
    expect(html().dataset.theme).toBe('light');
    expect(html().classList.contains('dark')).toBe(false);
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');
    expect(window.localStorage.length).toBe(1);
  });

  it('keeps the `.dark` class for dark and drops it for light', () => {
    window.localStorage.setItem(THEME_KEY, 'dark');
    bootstrapThemeMode();
    expect(html().classList.contains('dark')).toBe(true);

    applyThemeMode('light');
    expect(html().dataset.theme).toBe('light');
    expect(html().classList.contains('dark')).toBe(false);
    expect(readThemeMode()).toBe('light');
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

  it('ignores values that are not a mode, including the retired spelling', () => {
    for (const stored of ['CONTRAST', 'high-contrast', '', 'auto']) {
      window.localStorage.setItem(THEME_KEY, stored);
      expect(isThemeMode(stored), `stored value "${stored}"`).toBe(false);
      expect(readStoredThemeMode()).toBeNull();
    }
    window.localStorage.clear();
    expect(isThemeMode('contrast'), 'the retired mode is not a ThemeMode').toBe(false);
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

describe('retired `contrast` mode (v0.4.1 §B.2/B.3)', () => {
  it('migrates a persisted contrast value to dark and writes it back', () => {
    window.localStorage.setItem(THEME_KEY, 'contrast');

    expect(readStoredThemeMode(), 'a retired value normalizes on read').toBe('dark');
    expect(window.localStorage.getItem(THEME_KEY), 'the migration is written back').toBe('dark');

    expect(bootstrapThemeMode()).toBe('dark');
    expect(html().dataset.theme).toBe('dark');
    expect(html().dataset.theme).not.toBe('contrast');
    expect(html().classList.contains('dark')).toBe(true);
    // One key, one value: the repair never leaves a second key behind.
    expect(window.localStorage.length).toBe(1);
  });

  it('is idempotent — a second read/boot sees the rewritten value', () => {
    window.localStorage.setItem(THEME_KEY, 'contrast');
    readStoredThemeMode();
    expect(readStoredThemeMode()).toBe('dark');
    bootstrapThemeMode();
    expect(readStoredThemeMode()).toBe('dark');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(window.localStorage.length).toBe(1);
  });

  it('never applies the retired value, even when a caller passes it', () => {
    applyThemeMode('light');
    // The type makes this unreachable; the runtime guard is what a stale persisted
    // payload or an untyped fixture would hit, so pin it with an explicit cast.
    applyThemeMode('contrast' as never);
    expect(html().dataset.theme).toBe('light');
    expect(html().classList.contains('dark')).toBe(false);
    expect(themeOwnedTokens()).toEqual([]);
    // …and storage is untouched by a refused mode.
    expect(window.localStorage.length).toBe(0);
  });

  it('migrates the v0.6.0 colorblind flag to dark, replacing the legacy key', () => {
    window.localStorage.setItem('a11y_palette', 'colorblind');

    expect(readStoredThemeMode()).toBe('dark');
    bootstrapThemeMode();
    expect(html().dataset.theme).toBe('dark');
    expect(html().classList.contains('dark')).toBe(true);
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(window.localStorage.getItem('a11y_palette'), 'the retired flag is gone').toBeNull();
  });
});

describe('applyTheme × the parked contrast layer', () => {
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

  it('removes every CSS-owned row while the parked contrast attribute is set', () => {
    // The UI can no longer set this attribute; the audit fixture and the parked
    // stylesheet layer can, so the engine contract stays pinned.
    html().dataset.theme = 'contrast';
    expect(themeOwnedTokens()).toEqual(CONTRAST_OWNED_TOKENS);
    applyTheme(theme(TOKENS), html());

    for (const name of CONTRAST_OWNED_TOKENS) {
      expect(html().style.getPropertyValue(`--${name}`), `--${name} must not be inlined`).toBe('');
    }
  });

  it('restores the engine values when the attribute leaves contrast', () => {
    html().dataset.theme = 'contrast';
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
  const { theme: mode, setTheme, toggleTheme } = useTheme();
  return (
    <div>
      <p data-testid="mode">{mode}</p>
      <button type="button" onClick={() => setTheme('light')}>
        light
      </button>
      <button type="button" onClick={() => setTheme('dark')}>
        dark
      </button>
      <button type="button" onClick={toggleTheme}>
        toggle
      </button>
    </div>
  );
}

describe('ThemeProvider × two modes', () => {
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

    await user.click(screen.getByRole('button', { name: 'light' }));
    expect(screen.getByTestId('mode')).toHaveTextContent('light');
    expect(html().dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');

    await user.click(screen.getByRole('button', { name: 'dark' }));
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(html().dataset.theme).toBe('dark');
    // Exactly one key ever exists: the legacy pair is cleared by the explicit pick.
    expect(window.localStorage.length).toBe(1);
  });

  it('flips light ⇄ dark from `toggleTheme` and persists the result', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(THEME_KEY, 'light');
    render(
      <ThemeProvider initialTheme={null}>
        <ModeProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('mode')).toHaveTextContent('light');

    await user.click(screen.getByRole('button', { name: 'toggle' }));
    expect(screen.getByTestId('mode')).toHaveTextContent('dark');
    expect(html().dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'toggle' }));
    expect(screen.getByTestId('mode')).toHaveTextContent('light');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');
    expect(window.localStorage.length).toBe(1);
  });

  it('normalizes a migrated retired choice into the single key as dark', () => {
    window.localStorage.setItem('a11y_palette', 'colorblind');
    render(
      <ThemeProvider initialTheme={null}>
        <ModeProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('mode')).toHaveTextContent('dark');
    expect(html().dataset.theme).toBe('dark');
    expect(html().dataset.theme).not.toBe('contrast');
    // A legacy value described an explicit choice, so the mount normalizes it into
    // the one key the app reads from now on. Auto mode (no legacy value, no key)
    // writes nothing.
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(window.localStorage.getItem('a11y_palette')).toBeNull();
  });

  it('applies a migrated contrast value on mount without ever writing the attribute', () => {
    window.localStorage.setItem(THEME_KEY, 'contrast');
    render(
      <ThemeProvider initialTheme={null}>
        <ModeProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('mode')).toHaveTextContent('dark');
    expect(html().dataset.theme).toBe('dark');
    expect(html().classList.contains('dark')).toBe(true);
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
  });
});
