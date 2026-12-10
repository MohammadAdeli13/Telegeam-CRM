import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initTelegramEnvironment, syncTelegramSafeArea } from '@/shared/lib/telegram';

const SRC_DIR = path.resolve(__dirname, '..');
const TOKENS_CSS = fs.readFileSync(path.join(SRC_DIR, 'styles', 'tokens.css'), 'utf8');
const INDEX_CSS = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');
const properties = [
  '--tg-safe-top',
  '--tg-safe-bottom',
  '--tg-safe-left',
  '--tg-safe-right',
  '--tg-content-safe-top',
  '--tg-content-safe-bottom',
  '--tg-content-safe-left',
  '--tg-content-safe-right',
] as const;
const events = ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged', 'viewportChanged'] as const;

function getProperty(name: (typeof properties)[number]): string {
  return document.documentElement.style.getPropertyValue(name);
}

function invokeEvent(name: (typeof events)[number], handlers: Map<string, (payload?: unknown) => void>) {
  const handler = handlers.get(name);
  if (!handler) throw new Error(`No ${name} listener was registered`);
  handler();
}

beforeEach(() => {
  delete window.Telegram;
  for (const property of properties) document.documentElement.style.removeProperty(property);
});

afterEach(() => {
  delete window.Telegram;
  for (const property of properties) document.documentElement.style.removeProperty(property);
  vi.restoreAllMocks();
});

describe('safe-area design tokens', () => {
  it('keeps physical env fallbacks, independent Telegram values, and the 8px floor', () => {
    expect(TOKENS_CSS).toContain(
      '--app-safe-top: calc(var(--tg-safe-top, env(safe-area-inset-top, 0px)) + var(--tg-content-safe-top, 0px));',
    );
    expect(TOKENS_CSS).toContain(
      '--app-safe-bottom: calc(var(--tg-safe-bottom, env(safe-area-inset-bottom, 0px)) + var(--tg-content-safe-bottom, 0px));',
    );
    expect(TOKENS_CSS).toContain(
      '--app-safe-left: calc(var(--tg-safe-left, env(safe-area-inset-left, 0px)) + var(--tg-content-safe-left, 0px));',
    );
    expect(TOKENS_CSS).toContain(
      '--app-safe-right: calc(var(--tg-safe-right, env(safe-area-inset-right, 0px)) + var(--tg-content-safe-right, 0px));',
    );
    expect(INDEX_CSS).toContain('.safe-bottom {\n  padding-bottom: max(0.5rem, var(--app-safe-bottom));');
    // Physical edges, not logical ones: `--tg-safe-area-inset-left` is the physical
    // left of the screen, so `padding-inline-*` would swap left/right under RTL.
    expect(INDEX_CSS).toContain('.safe-x {\n  padding-left: var(--app-safe-left);\n  padding-right: var(--app-safe-right);');
    expect(INDEX_CSS).not.toContain('padding-inline-start: var(--app-safe-left)');
    expect(INDEX_CSS).not.toMatch(/--[\w-]+\s*:/);
  });
});

describe('Telegram safe-area synchronization', () => {
  it('syncs a fullscreen sample into independent safe and content properties', () => {
    window.Telegram = {
      WebApp: {
        initData: 'valid-init-data',
        isFullscreen: true,
        safeAreaInset: { top: 20, bottom: 21, left: 2, right: 3 },
        contentSafeAreaInset: { top: 4, bottom: 5, left: 6, right: 7 },
      },
    };

    initTelegramEnvironment();

    expect(getProperty('--tg-safe-top')).toBe('20px');
    expect(getProperty('--tg-safe-bottom')).toBe('21px');
    expect(getProperty('--tg-safe-left')).toBe('2px');
    expect(getProperty('--tg-safe-right')).toBe('3px');
    expect(getProperty('--tg-content-safe-top')).toBe('4px');
    expect(getProperty('--tg-content-safe-bottom')).toBe('5px');
    expect(getProperty('--tg-content-safe-left')).toBe('6px');
    expect(getProperty('--tg-content-safe-right')).toBe('7px');
  });

  it('removes Telegram properties when fullscreen is false so CSS env() remains available', () => {
    document.documentElement.style.setProperty('--tg-safe-top', '19px');
    document.documentElement.style.setProperty('--tg-content-safe-top', '3px');
    window.Telegram = {
      WebApp: { initData: 'valid-init-data', isFullscreen: false, safeAreaInset: { top: 19 }, contentSafeAreaInset: { top: 3 } },
    };

    syncTelegramSafeArea();

    expect(getProperty('--tg-safe-top')).toBe('');
    expect(getProperty('--tg-content-safe-top')).toBe('');
  });

  it('removes stale Telegram properties when fullscreen is unknown', () => {
    document.documentElement.style.setProperty('--tg-safe-top', '19px');
    document.documentElement.style.setProperty('--tg-content-safe-top', '3px');
    window.Telegram = { WebApp: { initData: 'valid-init-data', isFullscreen: undefined } };

    syncTelegramSafeArea();

    expect(getProperty('--tg-safe-top')).toBe('');
    expect(getProperty('--tg-content-safe-top')).toBe('');
  });

  it('removes only missing, invalid, or negative fields and leaves valid fields publishable', () => {
    window.Telegram = {
      WebApp: {
        initData: 'valid-init-data',
        isFullscreen: true,
        safeAreaInset: { top: undefined, bottom: -1, left: Number.NaN, right: 9 },
        contentSafeAreaInset: { top: 3, bottom: Number.POSITIVE_INFINITY, left: -4, right: 2 },
      },
    };

    syncTelegramSafeArea();

    expect(getProperty('--tg-safe-top')).toBe('');
    expect(getProperty('--tg-safe-bottom')).toBe('');
    expect(getProperty('--tg-safe-left')).toBe('');
    expect(getProperty('--tg-safe-right')).toBe('9px');
    expect(getProperty('--tg-content-safe-top')).toBe('3px');
    expect(getProperty('--tg-content-safe-bottom')).toBe('');
    expect(getProperty('--tg-content-safe-left')).toBe('');
    expect(getProperty('--tg-content-safe-right')).toBe('2px');
  });

  it('registers each live event once across init calls and updates from current bridge values', () => {
    const handlers = new Map<string, (payload?: unknown) => void>();
    const onEvent = vi.fn((event: string, handler: (payload?: unknown) => void) => {
      handlers.set(event, handler);
    });
    const webApp = {
      initData: 'valid-init-data',
      isFullscreen: true,
      safeAreaInset: { top: 1 },
      contentSafeAreaInset: { top: 2 },
      onEvent,
    };
    window.Telegram = { WebApp: webApp };

    initTelegramEnvironment();
    initTelegramEnvironment();

    expect(onEvent).toHaveBeenCalledTimes(4);
    expect(onEvent.mock.calls.map(([name]) => name).sort()).toEqual([...events].sort());

    webApp.safeAreaInset = { top: 10 };
    invokeEvent('safeAreaChanged', handlers);
    expect(getProperty('--tg-safe-top')).toBe('10px');

    webApp.contentSafeAreaInset = { top: 11 };
    invokeEvent('contentSafeAreaChanged', handlers);
    expect(getProperty('--tg-content-safe-top')).toBe('11px');

    webApp.isFullscreen = false;
    invokeEvent('fullscreenChanged', handlers);
    expect(getProperty('--tg-safe-top')).toBe('');
    expect(getProperty('--tg-content-safe-top')).toBe('');

    webApp.isFullscreen = true;
    webApp.safeAreaInset = { top: 12 };
    invokeEvent('viewportChanged', handlers);
    expect(getProperty('--tg-safe-top')).toBe('12px');
    expect(onEvent).toHaveBeenCalledTimes(4);
  });

  it('does not write root styles or register listeners without non-blank initData', () => {
    const setProperty = vi.spyOn(document.documentElement.style, 'setProperty');
    const removeProperty = vi.spyOn(document.documentElement.style, 'removeProperty');
    const onEvent = vi.fn();
    window.Telegram = {
      WebApp: {
        initData: '  ',
        isFullscreen: true,
        safeAreaInset: { top: 10 },
        onEvent,
      },
    };

    initTelegramEnvironment();

    expect(setProperty).not.toHaveBeenCalled();
    expect(removeProperty).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
  });
});
