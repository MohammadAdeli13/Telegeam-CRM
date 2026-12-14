import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, type ResolvedTheme } from '@/lib/telegram-theme-engine';
import {
  COLORBLIND_PALETTE,
  bootstrapA11yPalette,
  readA11yPalette,
  setA11yPalette,
  subscribeA11yPalette,
  type A11yPalette,
} from '@/shared/lib/a11y-palette';
import { ThemeProvider } from '@/shared/lib/ThemeProvider';
import { useTheme } from '@/shared/lib/theme-context';

/**
 * v0.6.0 §2 — the colorblind-safe palette preference.
 *
 * Three contracts are covered here, in the order the browser hits them:
 *   1. the pre-paint bootstrap reads (and never writes) the stored key;
 *   2. `applyTheme` stops inlining the semantic roles the stylesheet block owns
 *      while `data-a11y-palette` is set, and restores them when it is cleared;
 *   3. the provider mirrors the attribute without adding a second state machine,
 *      and an automatic mount still writes nothing (the app-wide no-storage rule).
 */
const KEY = 'a11y_palette';
const html = () => document.documentElement;

function theme(tokens: Record<string, string>): ResolvedTheme {
  return {
    mode: 'dark',
    source: 'manual',
    tokens,
    report: { accentHue: null, hueDistance: { success: null, info: null, warning: null, destructive: null }, contrast: {}, shiftedRoles: [] },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  delete html().dataset.a11yPalette;
  html().removeAttribute('style');
  html().classList.remove('dark');
});

describe('a11y palette bootstrap (pre-paint, read-only)', () => {
  it('sets the attribute when the stored value is the colorblind palette', () => {
    window.localStorage.setItem(KEY, COLORBLIND_PALETTE);
    bootstrapA11yPalette();
    expect(html().dataset.a11yPalette).toBe(COLORBLIND_PALETTE);
    expect(readA11yPalette()).toBe(COLORBLIND_PALETTE);
    // Reading the preference must never re-write it.
    expect(window.localStorage.getItem(KEY)).toBe(COLORBLIND_PALETTE);
  });

  it('leaves the default palette untouched when nothing (valid) is stored', () => {
    bootstrapA11yPalette();
    expect(html().hasAttribute('data-a11y-palette')).toBe(false);
    expect(readA11yPalette()).toBe('default');

    for (const stored of ['COLORBLIND', 'color-blind', '', 'default']) {
      window.localStorage.setItem(KEY, stored);
      bootstrapA11yPalette();
      expect(html().hasAttribute('data-a11y-palette'), `stored value "${stored}"`).toBe(false);
    }
  });

  it('survives a storage that throws (private mode / disabled storage)', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError: storage disabled');
    });
    try {
      expect(() => bootstrapA11yPalette()).not.toThrow();
      expect(html().hasAttribute('data-a11y-palette')).toBe(false);
      expect(readA11yPalette()).toBe('default');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('setA11yPalette (attribute + persistence + broadcast)', () => {
  it('applies, persists and broadcasts the colorblind palette', () => {
    const seen: A11yPalette[] = [];
    const unsubscribe = subscribeA11yPalette((next) => seen.push(next));

    setA11yPalette('colorblind');

    expect(html().dataset.a11yPalette).toBe('colorblind');
    expect(window.localStorage.getItem(KEY)).toBe('colorblind');
    expect(seen).toEqual(['colorblind']);
    unsubscribe();
  });

  it('reverts to the default palette by removing the attribute and the key', () => {
    setA11yPalette('colorblind');
    expect(window.localStorage.getItem(KEY)).toBe('colorblind');

    setA11yPalette('default');
    expect(html().hasAttribute('data-a11y-palette')).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(readA11yPalette()).toBe('default');
  });

  it('stops broadcasting after unsubscribe', () => {
    const seen: A11yPalette[] = [];
    const unsubscribe = subscribeA11yPalette((next) => seen.push(next));
    unsubscribe();
    setA11yPalette('colorblind');
    expect(seen).toEqual([]);
  });
});

describe('applyTheme × colorblind palette', () => {
  const TOKENS = {
    card: '#151A21',
    background: '#0D1014',
    primary: '#111111',
    'primary-text': '#222222',
    'primary-soft': '#333333',
    'success-foreground': '#444444',
    'warning-foreground': '#555555',
    'info-foreground': '#666666',
    destructive: '#777777',
    ring: '#888888',
  };

  it('inlines every token when no palette attribute is set (default is untouched)', () => {
    applyTheme(theme(TOKENS), html());
    for (const [name, value] of Object.entries(TOKENS)) {
      expect(html().style.getPropertyValue(`--${name}`), `--${name}`).toBe(value);
    }
  });

  it('removes the CSS-owned role properties while the colorblind attribute is set', () => {
    html().dataset.a11yPalette = COLORBLIND_PALETTE;
    applyTheme(theme(TOKENS), html());

    // Surfaces and generic text still come from the engine…
    expect(html().style.getPropertyValue('--card')).toBe('#151A21');
    expect(html().style.getPropertyValue('--background')).toBe('#0D1014');
    // …while every role the stylesheet block owns is left to the stylesheet.
    for (const name of [
      'primary',
      'primary-text',
      'primary-soft',
      'success-foreground',
      'warning-foreground',
      'info-foreground',
      'destructive',
      'ring',
    ]) {
      expect(html().style.getPropertyValue(`--${name}`), `--${name} must not be inlined`).toBe('');
    }
  });

  it('restores the engine values when the palette is switched back off', () => {
    html().dataset.a11yPalette = COLORBLIND_PALETTE;
    applyTheme(theme(TOKENS), html());
    delete html().dataset.a11yPalette;
    applyTheme(theme(TOKENS), html());
    expect(html().style.getPropertyValue('--primary')).toBe('#111111');
    expect(html().style.getPropertyValue('--destructive')).toBe('#777777');
  });

  it('honours an explicit skip list, including the prefix semantics', () => {
    applyTheme(theme(TOKENS), html(), { skip: ['primary', 'success'] });
    expect(html().style.getPropertyValue('--primary')).toBe('');
    expect(html().style.getPropertyValue('--primary-text')).toBe('');
    expect(html().style.getPropertyValue('--primary-soft')).toBe('');
    expect(html().style.getPropertyValue('--success-foreground')).toBe('');
    // A role that is not in the skip list keeps its engine value.
    expect(html().style.getPropertyValue('--warning-foreground')).toBe('#555555');
  });
});

function PaletteProbe() {
  const { a11yPalette, setA11yPalette: apply } = useTheme();
  return (
    <div>
      <p data-testid="palette">{a11yPalette}</p>
      <button type="button" onClick={() => apply('colorblind')}>
        colorblind
      </button>
      <button type="button" onClick={() => apply('default')}>
        default
      </button>
    </div>
  );
}

describe('ThemeProvider × colorblind palette', () => {
  it('writes nothing on an automatic mount (no-storage invariant)', () => {
    render(
      <ThemeProvider initialTheme={null}>
        <PaletteProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('palette')).toHaveTextContent('default');
    expect(window.localStorage.length, 'an automatic mount must not write storage').toBe(0);
    expect(html().hasAttribute('data-a11y-palette')).toBe(false);
  });

  it('mirrors the stored attribute on mount without writing it again', () => {
    html().dataset.a11yPalette = COLORBLIND_PALETTE;
    window.localStorage.setItem(KEY, COLORBLIND_PALETTE);
    render(
      <ThemeProvider initialTheme={null}>
        <PaletteProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('palette')).toHaveTextContent('colorblind');
    // The theme keys stay absent: only the palette key was ever stored.
    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem(KEY)).toBe(COLORBLIND_PALETTE);
  });

  it('applies and persists the palette when the user toggles it, and reverts', async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider initialTheme={null}>
        <PaletteProbe />
      </ThemeProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'colorblind' }));
    expect(html().dataset.a11yPalette).toBe(COLORBLIND_PALETTE);
    expect(screen.getByTestId('palette')).toHaveTextContent('colorblind');
    expect(window.localStorage.getItem(KEY)).toBe(COLORBLIND_PALETTE);

    await user.click(screen.getByRole('button', { name: 'default' }));
    expect(html().hasAttribute('data-a11y-palette')).toBe(false);
    expect(screen.getByTestId('palette')).toHaveTextContent('default');
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});
