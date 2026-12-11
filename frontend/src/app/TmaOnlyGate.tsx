import { useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { OpenInTelegramPage } from '@/features/storefront/OpenInTelegramPage';
import { isInsideTelegram } from '@/shared/lib/telegram';
import { isTmaEnforcementEnabled } from './tma-entry';

/**
 * The read-only storefront surfaces that v0.3.5-a may serve to a browser visitor
 * (ADR-0015 §3.3 / §4): `/s/{slug}`, `/s/{slug}/about`, `/s/{slug}/products/{id}`.
 *
 * The gate deliberately does **not** read the shop flag: fetching business data in
 * the gate would defeat its purpose ("mount nothing, query nothing"). It mounts the
 * storefront tree and the storefront decides from its own shop DTO — flag on →
 * render, flag off → `401 telegram_auth_required` → `OpenInTelegramPage`.
 */
const STOREFRONT_CONTENT_PATH = /^\/s\/[^/]+\/(?:about|products\/[^/]+)\/?$|^\/s\/[^/]+\/?$/i;

/**
 * Telegram-Mini-App-only gate (ADR-0003 §3.8, route-aware since ADR-0015 §3.2).
 *
 * When enforcement is on (default) and the WebView carries no `initData`:
 *  - `/merchant/**` keeps today's block — the merchant panel never mounts;
 *  - the read-only storefront catalog/PDP/about routes mount and decide for
 *    themselves (see `STOREFRONT_CONTENT_PATH`);
 *  - the storefront commerce routes (`/cart`, `/orders/**`) keep today's block, so
 *    a browser visitor never reaches a page that would answer `401`;
 *  - every other route is unchanged (today's block).
 */
export function TmaOnlyGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [insideTelegram, setInsideTelegram] = useState(() => isInsideTelegram());

  if (!isTmaEnforcementEnabled() || insideTelegram) {
    return <>{children}</>;
  }

  if (STOREFRONT_CONTENT_PATH.test(location.pathname)) {
    return <>{children}</>;
  }

  return (
    <OpenInTelegramPage
      pathname={location.pathname}
      onRecheck={() => setInsideTelegram(isInsideTelegram())}
    />
  );
}
