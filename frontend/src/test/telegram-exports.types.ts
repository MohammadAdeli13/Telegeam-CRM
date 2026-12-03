import * as telegram from '@/shared/lib/telegram';
import type { StartParamTarget, TelegramEnvironment } from '@/shared/lib/telegram';

/**
 * R2 / D-W2-5.3 — compile-time export contract.
 *
 * Every value and type the module exports is called here with its current
 * signature, so `pnpm typecheck` fails the moment a signature drifts. This file
 * has no assertions and no side effects: vitest only collects `*.test.*`, and the
 * functions below are never invoked.
 */
export function telegramExportSignatures() {
  const environment: TelegramEnvironment = telegram.initTelegramEnvironment();
  const inside: boolean = telegram.isInsideTelegram();
  const startParam: string | null = telegram.readStartParam();
  const target: StartParamTarget = telegram.parseStartParam(startParam);
  const slug: string | null = telegram.extractShopSlugFromStartParam(startParam);

  const backUnsubscribe: () => void = telegram.pushTelegramBackButton(() => undefined);
  const syncUnsubscribe: () => void = telegram.syncTelegramBackButton(true, () => undefined);
  telegram.syncTelegramChromeColors('dark');
  const themeUnsubscribe: () => void = telegram.subscribeTelegramThemeChange(
    (scheme: 'dark' | 'light') => {
      const direction: 'dark' | 'light' = scheme;
      void direction;
    },
  );

  telegram.triggerHaptic('success');
  telegram.openTelegramUrl('https://t.me/example');
  telegram.openTelegramLink('https://t.me/example');
  telegram.shareProduct('https://t.me/example', 'text');

  const canRequest: boolean = telegram.canRequestContact();
  const contact: Promise<string | null> = telegram.requestContact();
  const copied: Promise<boolean> = telegram.copyTextToClipboard('text');

  const canShare: boolean = telegram.canShareMessage();
  telegram.sharePreparedMessage('prepared-id');
  telegram.sharePreparedMessage('prepared-id', () => undefined);

  return {
    environment,
    inside,
    startParam,
    target,
    slug,
    backUnsubscribe,
    syncUnsubscribe,
    themeUnsubscribe,
    canRequest,
    contact,
    copied,
    canShare,
  };
}
