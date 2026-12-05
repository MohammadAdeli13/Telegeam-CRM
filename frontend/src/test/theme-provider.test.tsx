import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/shared/lib/ThemeProvider';
import { useTheme } from '@/shared/lib/theme-context';

/**
 * D-C5-10 — ThemeProvider is the only place a theme decision is made, and the
 * native chrome must follow the tokens that actually paint.
 *
 * jsdom does not resolve stylesheet custom properties, so `getComputedStyle`
 * returns nothing for `--card`/`--background` here and the DESIGN_SPEC v2
 * pre-paint fallbacks are what `setHeaderColor`/`setBackgroundColor` receive. That
 * is exactly the first-paint path in a real WebView (before the stylesheet
 * applies), and the browser probe in the audit is what covers the resolved path.
 */
const { setHeaderColor, setBackgroundColor, listeners } = vi.hoisted(() => ({
  setHeaderColor: vi.fn(),
  setBackgroundColor: vi.fn(),
  listeners: new Map<string, Array<() => void>>(),
}));

function installTelegram(colorScheme: 'dark' | 'light') {
  window.Telegram = {
    WebApp: {
      colorScheme,
      setHeaderColor,
      setBackgroundColor,
      onEvent: (type, callback) => {
        const current = listeners.get(type) ?? [];
        listeners.set(type, [...current, callback]);
      },
      offEvent: (type, callback) => {
        const current = listeners.get(type) ?? [];
        listeners.set(
          type,
          current.filter((listener) => listener !== callback),
        );
      },
    },
  };
}

function emitThemeChanged(colorScheme: 'dark' | 'light') {
  act(() => {
    if (window.Telegram?.WebApp) {
      window.Telegram.WebApp.colorScheme = colorScheme;
    }
    for (const listener of listeners.get('themeChanged') ?? []) {
      listener();
    }
  });
}

function Probe() {
  const { theme, toggleTheme } = useTheme();
  return (
    <div>
      <p data-testid="theme">{theme}</p>
      <button type="button" onClick={toggleTheme}>
        toggle
      </button>
    </div>
  );
}

describe('ThemeProvider chrome sync (D-C5-10)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    listeners.clear();
    setHeaderColor.mockReset();
    setBackgroundColor.mockReset();
    document.documentElement.classList.remove('dark');
  });

  it('syncs the light DS v2 chrome on mount', () => {
    installTelegram('light');
    render(
      <ThemeProvider initialTheme="light">
        <Probe />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(setHeaderColor).toHaveBeenLastCalledWith('#FFFFFF');
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#F4F7F5');
  });

  it('syncs the dark DS v2 chrome when Telegram starts in dark', () => {
    installTelegram('dark');
    render(
      <ThemeProvider initialTheme="dark">
        <Probe />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(setHeaderColor).toHaveBeenLastCalledWith('#151A21');
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#0D1014');
  });

  it('follows theme_changed until the user overrides, then the manual choice wins', async () => {
    const user = userEvent.setup();
    installTelegram('light');
    render(
      <ThemeProvider initialTheme="light">
        <Probe />
      </ThemeProvider>,
    );

    // Automatic mode: the client may still flip the scheme.
    emitThemeChanged('dark');
    expect(await screen.findByText('dark')).toBeInTheDocument();
    expect(setHeaderColor).toHaveBeenLastCalledWith('#151A21');

    // A manual toggle sets manualOverride and unsubscribes.
    await user.click(screen.getByRole('button', { name: 'toggle' }));
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    expect(setHeaderColor).toHaveBeenLastCalledWith('#FFFFFF');
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#F4F7F5');
    expect(listeners.get('themeChanged') ?? []).toHaveLength(0);

    // The client's next theme_changed must not repaint anything.
    emitThemeChanged('dark');
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    expect(setHeaderColor).toHaveBeenLastCalledWith('#FFFFFF');
  });

  it('syncs the minified short-hex token value instead of the fallback', () => {
    // qasec M-1: the built stylesheet emits `--card:#fff` in light mode, so a
    // strict six-digit test silently accepted the fallback literal. The bridge
    // needs `#RRGGBB`, so `#fff` must be expanded from the token, not replaced.
    installTelegram('light');
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (() =>
        ({
          getPropertyValue: (name: string) =>
            name === '--card' ? '#fff' : name === '--background' ? '#f4f7f5' : '',
        }) as unknown as CSSStyleDeclaration) as unknown as typeof window.getComputedStyle,
    );
    try {
      render(
        <ThemeProvider initialTheme="light">
          <Probe />
        </ThemeProvider>,
      );
      expect(setHeaderColor).toHaveBeenLastCalledWith('#ffffff');
      expect(setBackgroundColor).toHaveBeenLastCalledWith('#f4f7f5');
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * L-4 — the manual override is persisted in `localStorage` so it survives the
 * WebView being closed. `manualOverride` is not part of the context API, so it is
 * observed the only way it behaves: in manual mode the provider never subscribes
 * to `themeChanged`, and flag/theme are the persisted pair.
 */
describe('ThemeProvider persisted manual override (L-4)', () => {
  const THEME_KEY = 'telegram-crm:theme';
  const MANUAL_KEY = 'telegram-crm:theme-manual';

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    listeners.clear();
    setHeaderColor.mockReset();
    setBackgroundColor.mockReset();
    document.documentElement.classList.remove('dark');
  });

  it('stored theme + manual flag wins over the client scheme on mount', () => {
    window.localStorage.setItem(THEME_KEY, 'dark');
    window.localStorage.setItem(MANUAL_KEY, '1');
    installTelegram('light');

    render(
      <ThemeProvider initialTheme="light">
        <Probe />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(setHeaderColor).toHaveBeenLastCalledWith('#151A21');
    // manualOverride === true: no `themeChanged` subscription at all.
    expect(listeners.get('themeChanged') ?? []).toHaveLength(0);
    expect(window.localStorage.getItem(MANUAL_KEY)).toBe('1');
  });

  it('a later theme_changed never outvotes the persisted manual choice', () => {
    window.localStorage.setItem(THEME_KEY, 'dark');
    window.localStorage.setItem(MANUAL_KEY, '1');
    installTelegram('light');

    render(
      <ThemeProvider initialTheme="light">
        <Probe />
      </ThemeProvider>,
    );

    emitThemeChanged('light');

    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(setHeaderColor).toHaveBeenLastCalledWith('#151A21');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
  });

  it('without the manual flag the client scheme wins and theme_changed is honoured', () => {
    installTelegram('light');

    render(
      <ThemeProvider initialTheme="light">
        <Probe />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    // Automatic mode persists NOTHING: the app-wide no-storage invariant (the
    // storefront e2e asserts `localStorage.length === 0`) and the automatic
    // `theme_changed` path below both depend on an untouched `localStorage`.
    expect(window.localStorage.length).toBe(0);

    emitThemeChanged('dark');

    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(window.localStorage.length).toBe(0);
  });

  it('only a manual choice writes the pair, atomically', async () => {
    const user = userEvent.setup();
    installTelegram('light');

    render(
      <ThemeProvider initialTheme="light">
        <Probe />
      </ThemeProvider>,
    );
    expect(window.localStorage.length).toBe(0);

    await user.click(screen.getByRole('button', { name: 'toggle' }));

    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(window.localStorage.getItem(MANUAL_KEY)).toBe('1');
  });

  it('survives storage that throws on read and write', async () => {
    const user = userEvent.setup();
    installTelegram('light');

    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    const writeSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    const removeSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });

    try {
      render(
        <ThemeProvider initialTheme="light">
          <Probe />
        </ThemeProvider>,
      );

      // Mount did not throw and the in-memory theme still applies.
      expect(screen.getByTestId('theme')).toHaveTextContent('light');
      expect(setHeaderColor).toHaveBeenLastCalledWith('#FFFFFF');

      await user.click(screen.getByRole('button', { name: 'toggle' }));

      expect(screen.getByTestId('theme')).toHaveTextContent('dark');
      expect(document.documentElement.classList.contains('dark')).toBe(true);
    } finally {
      spy.mockRestore();
      writeSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });
});
