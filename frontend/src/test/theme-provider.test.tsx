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
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#F6F6F7');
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
    expect(setHeaderColor).toHaveBeenLastCalledWith('#1A1A1E');
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#111113');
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
    expect(setHeaderColor).toHaveBeenLastCalledWith('#1A1A1E');

    // A manual toggle sets manualOverride and unsubscribes.
    await user.click(screen.getByRole('button', { name: 'toggle' }));
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    expect(setHeaderColor).toHaveBeenLastCalledWith('#FFFFFF');
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#F6F6F7');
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
            name === '--card' ? '#fff' : name === '--background' ? '#f6f6f7' : '',
        }) as unknown as CSSStyleDeclaration) as unknown as typeof window.getComputedStyle,
    );
    try {
      render(
        <ThemeProvider initialTheme="light">
          <Probe />
        </ThemeProvider>,
      );
      expect(setHeaderColor).toHaveBeenLastCalledWith('#ffffff');
      expect(setBackgroundColor).toHaveBeenLastCalledWith('#f6f6f7');
    } finally {
      spy.mockRestore();
    }
  });
});
