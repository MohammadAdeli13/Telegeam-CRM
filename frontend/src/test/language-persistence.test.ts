import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { setAppLanguage } from '@/shared/lib/i18n';
import { ToolbarControls } from '@/shared/ui/toolbar-controls';

/**
 * L-4 mirror — language choice persistence.
 *
 * The invariant pair that matters in a Telegram WebView:
 *   1. mounting writes NOTHING (the e2e asserts `localStorage.length === 0`);
 *   2. only the toolbar toggle (`explicit: true`) writes, to a single key.
 * A shop's `defaultLanguage` (AuthProvider / StorefrontLayout) is a suggestion,
 * so `explicit: false` must leave both stores exactly as they were.
 */
const LANGUAGE_KEY = 'telegram-crm:lang';

const telegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

function renderToolbar() {
  return render(
    createElement(AppProviders, {
      telegram: telegramEnv,
      children: createElement(ToolbarControls),
    }),
  );
}

describe('language persistence (L-4 mirror)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    setAppLanguage('fa', { explicit: false });
  });

  it('mounts the toolbar without writing to either storage', () => {
    renderToolbar();

    expect(screen.getByRole('button', { name: 'تغییر زبان' })).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem(LANGUAGE_KEY)).toBeNull();
  });

  it('writes exactly the one key on an explicit toggle', async () => {
    const user = userEvent.setup();
    renderToolbar();

    await user.click(screen.getByRole('button', { name: 'تغییر زبان' }));

    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem(LANGUAGE_KEY)).toBe('en');
    expect(window.sessionStorage.getItem(LANGUAGE_KEY)).toBeNull();
  });

  it('never overwrites the stored choice when the shop default is applied', () => {
    window.localStorage.setItem(LANGUAGE_KEY, 'en');

    setAppLanguage('fa', { explicit: false });

    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem(LANGUAGE_KEY)).toBe('en');
    expect(window.sessionStorage.getItem(LANGUAGE_KEY)).toBeNull();
  });
});

describe('language persistence — module mount read', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.resetModules();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it('reads the stored choice on mount and writes nothing', async () => {
    window.localStorage.setItem(LANGUAGE_KEY, 'en');

    const mod = await import('@/shared/lib/i18n');

    await vi.waitFor(() => {
      expect(mod.default.language).toBe('en');
    });
    expect(mod.hasExplicitLanguagePreference()).toBe(true);
    expect(window.localStorage.length).toBe(1);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('falls back to a legacy sessionStorage value without migrating it', async () => {
    window.sessionStorage.setItem(LANGUAGE_KEY, 'en');

    const mod = await import('@/shared/lib/i18n');

    await vi.waitFor(() => {
      expect(mod.default.language).toBe('en');
    });
    expect(mod.hasExplicitLanguagePreference()).toBe(true);
    // Read-only fallback: the legacy key is neither rewritten nor migrated.
    expect(window.sessionStorage.getItem(LANGUAGE_KEY)).toBe('en');
    expect(window.localStorage.length).toBe(0);
  });

  it('starts in Persian with an untouched localStorage when nothing is stored', async () => {
    const mod = await import('@/shared/lib/i18n');

    await vi.waitFor(() => {
      expect(mod.default.language).toBe('fa');
    });
    expect(mod.hasExplicitLanguagePreference()).toBe(false);
    expect(window.localStorage.length).toBe(0);
    expect(document.documentElement.dir).toBe('rtl');
  });
});
