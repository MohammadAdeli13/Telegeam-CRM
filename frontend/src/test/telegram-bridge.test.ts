import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canShareMessage,
  downloadFileViaBridge,
  initTelegramEnvironment,
  isInsideTelegram,
  pushTelegramBackButton,
  readStartParam,
  sharePreparedMessage,
} from '@/shared/lib/telegram';

/**
 * Wave-2 item 6 — the Telegram bridge without `@tma.js/sdk-react`.
 *
 * Every capability the SDK provided is now a guarded read of `window.Telegram.WebApp`.
 * These tests stub that global directly (no SDK dependency, no fixtures from the
 * removed package) and pin the frozen contracts: start-param precedence, colour-scheme
 * derivation, raw-initData detection and the ref-counted back-button stack.
 */

const INIT_DATA = 'query_id=AAH&auth_date=1733000000&hash=deadbeef';

function setLaunchLocation(search: string, hash = ''): void {
  window.history.replaceState({}, '', `/${search}${hash ? `#${hash}` : ''}`);
}

function backButtonStub() {
  return {
    show: vi.fn(),
    hide: vi.fn(),
    onClick: vi.fn(),
    offClick: vi.fn(),
  };
}

beforeEach(() => {
  setLaunchLocation('');
  delete window.Telegram;
});

afterEach(() => {
  delete window.Telegram;
  setLaunchLocation('');
});

describe('start_param precedence (ADR-0003 §3.2)', () => {
  it('prefers initDataUnsafe.start_param over the launch hash and the query string', () => {
    setLaunchLocation('?startapp=shop_from_query', 'tgWebAppStartParam=shop_from_hash');
    window.Telegram = {
      WebApp: {
        initData: INIT_DATA,
        initDataUnsafe: { start_param: 'shop_from_unsafe' },
      },
    };

    expect(readStartParam()).toBe('shop_from_unsafe');
  });

  it('falls back to tgWebAppStartParam in the launch hash', () => {
    setLaunchLocation('?startapp=shop_from_query', 'tgWebAppData=query_id%3D1&tgWebAppStartParam=shop_from_hash');

    expect(readStartParam()).toBe('shop_from_hash');
  });

  it('falls back to ?startapp= when neither the unsafe payload nor the hash carries a param', () => {
    setLaunchLocation('?startapp=shop_from_query');

    expect(readStartParam()).toBe('shop_from_query');
  });

  it('returns null when no launch source carries a parameter', () => {
    setLaunchLocation('');

    expect(readStartParam()).toBeNull();
    expect(readStartParam()).toBeNull();
  });
});

describe('colorScheme derivation', () => {
  it('derives dark from a dark themeParams.bg_color ahead of WebApp.colorScheme', () => {
    window.Telegram = {
      WebApp: {
        initData: INIT_DATA,
        themeParams: { bg_color: '1c1c1e' },
        colorScheme: 'light',
      },
    };

    expect(initTelegramEnvironment().colorScheme).toBe('dark');
  });

  it('derives light from a light themeParams.bg_color', () => {
    window.Telegram = {
      WebApp: {
        initData: INIT_DATA,
        themeParams: { bg_color: 'ffffff' },
        colorScheme: 'dark',
      },
    };

    expect(initTelegramEnvironment().colorScheme).toBe('light');
  });

  it('falls back to WebApp.colorScheme when themeParams is absent', () => {
    window.Telegram = {
      WebApp: {
        initData: INIT_DATA,
        colorScheme: 'dark',
      },
    };

    expect(initTelegramEnvironment().colorScheme).toBe('dark');
  });
});

describe('raw initData detection', () => {
  it('treats a non-empty WebApp.initData as inside Telegram', () => {
    window.Telegram = { WebApp: { initData: INIT_DATA } };

    expect(isInsideTelegram()).toBe(true);
    const environment = initTelegramEnvironment();
    expect(environment.inTelegram).toBe(true);
    expect(environment.initDataRaw).toBe(INIT_DATA);
  });

  it('rejects a missing or whitespace-only initData and reports the browser environment', () => {
    window.Telegram = { WebApp: { initData: '   ' } };

    expect(isInsideTelegram()).toBe(false);
    const environment = initTelegramEnvironment();
    expect(environment.inTelegram).toBe(false);
    expect(environment.initDataRaw).toBeNull();
  });

  it('reports the browser environment when there is no WebView global at all', () => {
    expect(isInsideTelegram()).toBe(false);
    expect(initTelegramEnvironment().inTelegram).toBe(false);
  });
});

describe('back-button stack', () => {
  it('shows, hides and registers exactly one handler per overlay in LIFO order', () => {
    const backButton = backButtonStub();
    window.Telegram = { WebApp: { initData: INIT_DATA, BackButton: backButton } };

    const closeFirst = pushTelegramBackButton(vi.fn());
    expect(backButton.show).toHaveBeenCalledTimes(1);
    expect(backButton.onClick).toHaveBeenCalledTimes(1);

    const secondHandler = vi.fn();
    const closeSecond = pushTelegramBackButton(secondHandler);
    // The first overlay's handler is detached before the second one is wired.
    expect(backButton.offClick).toHaveBeenCalledTimes(1);
    expect(backButton.show).toHaveBeenCalledTimes(2);
    expect(backButton.onClick).toHaveBeenCalledTimes(2);
    expect(backButton.onClick.mock.calls[1]?.[0]).toBe(secondHandler);
    expect(backButton.hide).not.toHaveBeenCalled();

    closeSecond();
    // Back to a single overlay: the second handler is released, the first is restored.
    expect(backButton.offClick).toHaveBeenCalledTimes(2);
    expect(backButton.onClick).toHaveBeenCalledTimes(3);
    expect(backButton.hide).not.toHaveBeenCalled();

    closeFirst();
    expect(backButton.offClick).toHaveBeenCalledTimes(3);
    expect(backButton.hide).toHaveBeenCalledTimes(1);
    // Every registration was released again: no handler leaks past the empty stack.
    expect(backButton.onClick).toHaveBeenCalledTimes(3);
  });

  it('is a no-op outside Telegram (no initData) even when a BackButton object exists', () => {
    const backButton = backButtonStub();
    window.Telegram = { WebApp: { BackButton: backButton } };

    const dispose = pushTelegramBackButton(vi.fn());

    expect(backButton.show).not.toHaveBeenCalled();
    expect(backButton.hide).not.toHaveBeenCalled();
    expect(backButton.onClick).not.toHaveBeenCalled();
    dispose();
    expect(backButton.offClick).not.toHaveBeenCalled();
  });
});

/**
 * R2 / D-W2-5.3 — the module's public surface is frozen. The wave-1 list is the
 * 16 values every caller and `src/test/**` mock depends on; wave 2 adds exactly
 * two documented share helpers (D-W2-4) and nothing else may appear.
 */
const FROZEN_WAVE1_EXPORTS = [
  'canRequestContact',
  'copyTextToClipboard',
  'extractShopSlugFromStartParam',
  'initTelegramEnvironment',
  'isInsideTelegram',
  'openTelegramLink',
  'openTelegramUrl',
  'parseStartParam',
  'pushTelegramBackButton',
  'readStartParam',
  'requestContact',
  'shareProduct',
  'subscribeTelegramThemeChange',
  'syncTelegramBackButton',
  'syncTelegramChromeColors',
  'triggerHaptic',
] as const;

const WAVE2_SHARE_EXPORTS = ['canShareMessage', 'sharePreparedMessage'] as const;

/** W4-3 — the contact normalizer, exported so the `+98…` mapping is unit-testable. */
const WAVE4_CONTACT_EXPORTS = ['normalizeSharedPhone'] as const;

/** W8-1 — image download goes through the WebView's own downloader when it exists. */
const WAVE8_DOWNLOAD_EXPORTS = ['downloadFileViaBridge'] as const;
const WAVEA_SAFE_AREA_EXPORTS = ['syncTelegramSafeArea'] as const;

describe('frozen export surface (R2)', () => {
  it('keeps all 16 wave-1 exports and adds only the documented share/contact/download/safe-area helpers', async () => {
    const module = await import('@/shared/lib/telegram');
    const exported = Object.keys(module).sort();

    expect(FROZEN_WAVE1_EXPORTS).toHaveLength(16);
    expect(exported).toEqual(
      [
        ...FROZEN_WAVE1_EXPORTS,
        ...WAVE2_SHARE_EXPORTS,
        ...WAVE4_CONTACT_EXPORTS,
        ...WAVE8_DOWNLOAD_EXPORTS,
        ...WAVEA_SAFE_AREA_EXPORTS,
      ].sort(),
    );

    for (const name of FROZEN_WAVE1_EXPORTS) {
      expect(typeof module[name], `${name} must stay a value export`).toBe('function');
    }
    // A dropped or renamed export would otherwise surface as `undefined`.
    expect(exported.filter((name) => typeof module[name as keyof typeof module] !== 'function')).toEqual(
      [],
    );
  });
});

/**
 * Wave 10 A-5 — `WebApp.downloadFile` takes ONE params object
 * (`{ url, file_name }`), never positional arguments. The real client ignores
 * positional args, so the bridge must speak the documented shape.
 */
describe('image download bridge shape (Wave 10 A-5)', () => {
  const URL = 'https://cdn.example.com/product.png?download=1';

  it('calls the client with the documented object and forwards the verdict', () => {
    const downloadFile = vi.fn(
      (_params: { url: string; file_name: string }, callback?: (accepted: boolean) => void) => {
        callback?.(true);
      },
    );
    window.Telegram = {
      WebApp: { initData: INIT_DATA, downloadFile, isVersionAtLeast: () => true },
    };
    const onResult = vi.fn();

    expect(downloadFileViaBridge(URL, 'product-1.png', onResult)).toBe(true);

    expect(downloadFile).toHaveBeenCalledTimes(1);
    expect(downloadFile).toHaveBeenCalledWith(
      { url: URL, file_name: 'product-1.png' },
      expect.any(Function),
    );
    expect(onResult).toHaveBeenCalledWith(true);
  });

  it('treats accepted === false as a refusal and stays silent without a verdict', () => {
    const refuser = vi.fn(
      (_params: object, callback?: (accepted: boolean) => void) => callback?.(false),
    );
    window.Telegram = {
      WebApp: { initData: INIT_DATA, downloadFile: refuser, isVersionAtLeast: () => true },
    };
    const refused = vi.fn();
    downloadFileViaBridge(URL, 'a.png', refused);
    expect(refused).toHaveBeenCalledWith(false);

    // A client that never calls back leaves the optimistic path alone: no verdict,
    // no false refusal.
    const silent = vi.fn();
    window.Telegram = {
      WebApp: { initData: INIT_DATA, downloadFile: silent, isVersionAtLeast: () => true },
    };
    const noVerdict = vi.fn();
    expect(downloadFileViaBridge(URL, 'a.png', noVerdict)).toBe(true);
    expect(noVerdict).not.toHaveBeenCalled();
  });

  /**
   * F2 — the bridge reports the LITERAL verdict. `accepted !== false` used to turn
   * a missing (`undefined`) answer into a success, and the dialog then printed
   * «بارگیری کد تصویری آغاز شد.» for a download that never started.
   */
  it('reports a missing verdict as a refusal, never as an acceptance', () => {
    const silentVerdict = vi.fn(
      (_params: object, callback?: (accepted: boolean) => void) =>
        callback?.(undefined as unknown as boolean),
    );
    window.Telegram = {
      WebApp: { initData: INIT_DATA, downloadFile: silentVerdict, isVersionAtLeast: () => true },
    };
    const onResult = vi.fn();

    expect(downloadFileViaBridge(URL, 'a.png', onResult)).toBe(true);

    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith(false);
    expect(onResult).not.toHaveBeenCalledWith(true);
  });

  it('never calls the client below Bot API 8.0, outside Telegram or without the method', () => {
    const downloadFile = vi.fn();
    window.Telegram = {
      WebApp: { initData: INIT_DATA, downloadFile, isVersionAtLeast: () => false },
    };
    expect(downloadFileViaBridge(URL, 'a.png')).toBe(false);
    expect(downloadFile).not.toHaveBeenCalled();

    // A browser tab defines the method too; only a real Mini App context counts.
    window.Telegram = { WebApp: { downloadFile, isVersionAtLeast: () => true } };
    expect(downloadFileViaBridge(URL, 'a.png')).toBe(false);
    expect(downloadFile).not.toHaveBeenCalled();

    window.Telegram = { WebApp: { initData: INIT_DATA, isVersionAtLeast: () => true } };
    expect(downloadFileViaBridge(URL, 'a.png')).toBe(false);
  });
});

describe('prepared-share guard (D-W2-4)', () => {
  it('enables shareMessage only inside Telegram on a Bot API 8.0+ client', () => {
    window.Telegram = {
      WebApp: {
        initData: INIT_DATA,
        shareMessage: vi.fn(),
        isVersionAtLeast: () => true,
      },
    };

    expect(canShareMessage()).toBe(true);
  });

  it('stays false in a plain browser even though the script defines shareMessage', () => {
    window.Telegram = {
      WebApp: { shareMessage: vi.fn(), isVersionAtLeast: () => true },
    };

    expect(canShareMessage()).toBe(false);
  });

  it('stays false below Bot API 8.0 or without a version probe', () => {
    window.Telegram = {
      WebApp: { initData: INIT_DATA, shareMessage: vi.fn(), isVersionAtLeast: () => false },
    };
    expect(canShareMessage()).toBe(false);

    window.Telegram = { WebApp: { initData: INIT_DATA, shareMessage: vi.fn() } };
    expect(canShareMessage()).toBe(false);
  });

  it('forwards the prepared id and reports completion through the optional callback', () => {
    const shareMessage = vi.fn();
    const onDone = vi.fn();
    window.Telegram = { WebApp: { initData: INIT_DATA, shareMessage } };

    sharePreparedMessage('pm-1', onDone);

    expect(shareMessage).toHaveBeenCalledTimes(1);
    expect(shareMessage.mock.calls[0]?.[0]).toBe('pm-1');
    const callback = shareMessage.mock.calls[0]?.[1] as ((success: boolean) => void) | undefined;
    expect(callback).toBeTypeOf('function');
    callback?.(true);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('never throws when the client bridge throws or the method is absent', () => {
    window.Telegram = {
      WebApp: {
        initData: INIT_DATA,
        shareMessage: () => {
          throw new Error('share sheet unavailable');
        },
      },
    };
    expect(() => sharePreparedMessage('pm-1')).not.toThrow();

    window.Telegram = { WebApp: { initData: INIT_DATA } };
    expect(() => sharePreparedMessage('pm-1')).not.toThrow();
  });
});
