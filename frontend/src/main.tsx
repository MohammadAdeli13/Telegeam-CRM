import '@/shared/lib/i18n';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/app/App';
import { setMiniAppBaseLink } from '@/app/tma-entry';
import { apiClient } from '@/shared/api/client';
import { initTelegramEnvironment } from '@/shared/lib/telegram';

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
