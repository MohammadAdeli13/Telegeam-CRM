import '@/shared/lib/i18n';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/app/App';
import { setMiniAppBaseLink } from '@/app/tma-entry';
import { apiClient } from '@/shared/api/client';
import { initTelegramEnvironment } from '@/shared/lib/telegram';
import { bootstrapThemeMode } from '@/shared/lib/theme-mode';

// ADR-0020 §2 / v0.4.1 §B — pre-paint theme bootstrap. Production CSP has no
// `unsafe-inline`, so an inline script in index.html is blocked; this is the
// earliest JS the document runs. It sets `data-theme` (and the `.dark`
// projection) before React paints, so a stored `light` choice never flashes the
// dark default. It only ever *reads* storage: an automatic session writes nothing
// — the one exception is the §B.3 repair of a persisted, retired `contrast`
// value, which is rewritten as `dark` so it can never be applied again.
bootstrapThemeMode();

const telegram = initTelegramEnvironment();
const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Root element #root was not found in index.html.');
}

// v0.3.0-b7 §1.1 — the Mini App base link is runtime configuration, so it is read once from the
// backend and cached in memory for every share/QR/copy path. Failure is harmless: helpers fall back
// to the webview-relative `?startapp=` navigation instead of inventing a URL.
void apiClient
  .GET('/api/v1/public/config', {})
  .then(({ data }) => setMiniAppBaseLink(data?.miniAppBaseLink))
  .catch(() => undefined);

createRoot(rootElement).render(
  <StrictMode>
    <App telegram={telegram} />
  </StrictMode>,
);
