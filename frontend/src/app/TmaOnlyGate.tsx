import { useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { OpenInTelegramPage } from '@/features/storefront/OpenInTelegramPage';
import { isInsideTelegram } from '@/shared/lib/telegram';
import { isTmaEnforcementEnabled } from './tma-entry';

/**
 * Telegram-Mini-App-only gate (ADR-0003 §3.8). When enforcement is on (default)
 * and the WebView carries no `initData`, neither the merchant panel nor the
 * storefront tree is mounted, so no business query can fire.
 */
export function TmaOnlyGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [insideTelegram, setInsideTelegram] = useState(() => isInsideTelegram());

  if (!isTmaEnforcementEnabled() || insideTelegram) {
    return <>{children}</>;
  }

  return (
    <OpenInTelegramPage
      pathname={location.pathname}
      onRecheck={() => setInsideTelegram(isInsideTelegram())}
    />
  );
}
