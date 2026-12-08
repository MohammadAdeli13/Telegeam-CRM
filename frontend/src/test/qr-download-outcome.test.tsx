import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ProductQrDialog } from '@/features/merchant/ProductQrDialog';
import { ShopShareDialog } from '@/features/merchant/ShopShareDialog';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';
import type { components } from '@/types/api';

/**
 * F2 — the QR dialogs may print «بارگیری کد تصویری آغاز شد.» ONLY for an explicit
 * `downloaded`. This runs the REAL download helper against a stubbed WebView so the
 * bridge verdict, the fallback and the rendered copy are all exercised together.
 */
type ProductDto = components['schemas']['ProductDto'];

const PRODUCT_ID = '55555555-5555-4555-8555-555555555501';
const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'en',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
};
const session = {
  accessToken: 'header.payload.signature-for-tests',
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'en',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

const product = {
  id: PRODUCT_ID,
  categoryId: '66666666-6666-4666-8666-666666666601',
  name: 'Ceramic mug',
  nameEn: 'Ceramic mug',
  description: null,
  price: 245000,
  compareAtPrice: null,
  stock: 5,
  isActive: true,
  primaryImageUrl: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
  sku: null,
  costPrice: null,
  specifications: [],
} as unknown as ProductDto;

const TELEGRAM_ENV = {
  inTelegram: true,
  initDataRaw: 'query_id=AAH&hash=deadbeef',
  startParam: null,
  colorScheme: 'light' as const,
  userLanguageCode: 'en',
};

const SUCCESS_COPY = 'QR image download started.';
const CANCELLED_COPY = 'Download cancelled.';

function renderWithProviders(node: ReactElement) {
  return render(
    <AppProviders telegram={TELEGRAM_ENV}>
      <MemoryRouter>{node}</MemoryRouter>
    </AppProviders>,
  );
}

/** Stub the WebView: Mini App context + Bot API 8.0 + the verdict the sheet returns. */
function installWebApp(verdict: 'accepted' | 'refused' | 'undefined' | 'silent') {
  const downloadFile = vi.fn(
    (_params: { url: string; file_name: string }, callback?: (accepted: boolean) => void) => {
      if (verdict === 'accepted') callback?.(true);
      if (verdict === 'refused') callback?.(false);
      // A client that answers without a value — the old `accepted !== false` read
      // this as a success.
      if (verdict === 'undefined') callback?.(undefined as unknown as boolean);
    },
  );
  window.Telegram = {
    WebApp: {
      initData: 'query_id=AAH&hash=deadbeef',
      isVersionAtLeast: () => true,
      downloadFile,
      openLink: vi.fn(),
      HapticFeedback: {
        notificationOccurred: vi.fn(),
        impactOccurred: vi.fn(),
        selectionChanged: vi.fn(),
      },
    },
  };
  return downloadFile;
}

beforeEach(() => {
  setAppLanguage('en', { explicit: false });
  setSession(session);
});

afterEach(() => {
  delete window.Telegram;
  vi.restoreAllMocks();
  clearSession();
});

describe('ProductQrDialog download copy (F2)', () => {
  it('shows the success copy only for an explicit acceptance', async () => {
    installWebApp('accepted');
    const user = userEvent.setup();
    renderWithProviders(<ProductQrDialog product={product} shopSlug="noor-gallery" onClose={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'Download image' }));

    expect(await screen.findByRole('status')).toHaveTextContent(SUCCESS_COPY);
  });

  it('shows the neutral cancelled copy after a refusal, never the success sentence', async () => {
    installWebApp('refused');
    // The refusal path clicks an `<a download>`; nothing should navigate in jsdom.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    renderWithProviders(<ProductQrDialog product={product} shopSlug="noor-gallery" onClose={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'Download image' }));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(CANCELLED_COPY);
    // The regression that started F2: a refusal printed the «آغاز شد» sentence.
    expect(screen.queryByText(SUCCESS_COPY)).toBeNull();
    expect(status).not.toHaveTextContent(SUCCESS_COPY);
  });

  it('treats a missing verdict as a refusal, not a started download', async () => {
    installWebApp('undefined');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    renderWithProviders(<ProductQrDialog product={product} shopSlug="noor-gallery" onClose={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'Download image' }));

    expect(await screen.findByRole('status')).toHaveTextContent(CANCELLED_COPY);
    expect(screen.queryByText(SUCCESS_COPY)).toBeNull();
  });

  it('renders no status at all when the client never answers', async () => {
    installWebApp('silent');
    const user = userEvent.setup();
    renderWithProviders(<ProductQrDialog product={product} shopSlug="noor-gallery" onClose={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'Download image' }));

    // Nothing is claimed while the verdict is in flight.
    expect(screen.queryByText(SUCCESS_COPY)).toBeNull();
    expect(screen.queryByText(CANCELLED_COPY)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('ShopShareDialog download copy (F2)', () => {
  it('shows the neutral cancelled copy after a refusal', async () => {
    installWebApp('refused');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'Download image' }));

    expect(await screen.findByRole('status')).toHaveTextContent(CANCELLED_COPY);
    expect(screen.queryByText(SUCCESS_COPY)).toBeNull();
  });

  it('shows the success copy for an explicit acceptance', async () => {
    installWebApp('accepted');
    const user = userEvent.setup();
    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'Download image' }));

    expect(await screen.findByRole('status')).toHaveTextContent(SUCCESS_COPY);
  });

  it('treats a missing verdict as a refusal, not a started download', async () => {
    installWebApp('undefined');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'Download image' }));

    expect(await screen.findByRole('status')).toHaveTextContent(CANCELLED_COPY);
    expect(screen.queryByText(SUCCESS_COPY)).toBeNull();
  });

  it('renders no status at all when the client never answers', async () => {
    installWebApp('silent');
    const user = userEvent.setup();
    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'Download image' }));

    expect(screen.queryByText(SUCCESS_COPY)).toBeNull();
    expect(screen.queryByText(CANCELLED_COPY)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
