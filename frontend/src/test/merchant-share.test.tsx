import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ProductShareDialog } from '@/features/merchant/ProductShareDialog';
import { ShopShareDialog } from '@/features/merchant/ShopShareDialog';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { components } from '@/types/api';

type ProductDto = components['schemas']['ProductDto'];

/**
 * W5 — server-rendered QR + prepared channel post.
 *
 * Pinned here: the exact SVG URLs per share kind, object-URL revocation (a leaked
 * blob URL pins the response bytes), the prepared id reaching `shareMessage`, and
 * the synchronous copy fallback — the one path that must never wait for an await
 * inside a mobile WebView gesture.
 */
const telegramMocks = vi.hoisted(() => ({
  canShareMessage: vi.fn(() => true),
  sharePreparedMessage: vi.fn(() => true),
  copyTextToClipboard: vi.fn(async () => true),
}));

const downloadMocks = vi.hoisted(() => ({ downloadImage: vi.fn() }));

vi.mock('@/shared/lib/image-download', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/image-download')>();
  return { ...actual, downloadImage: downloadMocks.downloadImage };
});

vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return { ...actual, ...telegramMocks };
});

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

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

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const product = {
  id: PRODUCT_ID,
  categoryId: '66666666-6666-4666-8666-666666666601',
  name: 'Ceramic mug',
  nameEn: 'Ceramic mug',
  description: null,
  price: 245_000,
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

const channelPost = {
  title: 'Ceramic mug',
  priceLabel: '245,000 Toman',
  imageUrl: '/files/products/front.png',
  deepLink: 'https://t.me/audit_bot/noor-gallery?startapp=p-AbCdEfGhIjKlMnOpQrStUv',
  captionHtml: '<b>Ceramic mug</b>',
  captionText: 'Ceramic mug\n245,000 Toman',
  prepared: true,
  preparedMessageId: 'pm-1',
  expiresAt: null,
};

const createObjectURL = vi.fn(() => 'blob:qr-object');
const revokeObjectURL = vi.fn();

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function renderWithProviders(node: ReactElement) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>{node}</MemoryRouter>
    </AppProviders>,
  );
}

beforeEach(() => {
  clearSession();
  setSession(session);
  setAppLanguage('en', { explicit: false });
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
  telegramMocks.canShareMessage.mockReset().mockReturnValue(true);
  telegramMocks.sharePreparedMessage.mockReset().mockReturnValue(true);
  telegramMocks.copyTextToClipboard.mockReset().mockResolvedValue(true);
  downloadMocks.downloadImage.mockClear();
  getMock.mockReset();
  postMock.mockReset();
  getMock.mockImplementation(
    async () =>
      ({
        data: new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], {
          type: 'image/svg+xml',
        }),
        response: new Response(),
      }) as never,
  );
  postMock.mockImplementation(async () => ({ data: channelPost, response: new Response() }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  clearSession();
});

describe('ShopShareDialog (W5.1)', () => {
  it('fetches the shop SVG as a blob URL and revokes it on unmount', async () => {
    const { unmount } = renderWithProviders(<ShopShareDialog open onClose={() => {}} />);

    const image = await screen.findByRole('img', { name: 'Shop QR code' });
    expect(getMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/qr/shop.svg');
    expect((getMock.mock.calls[0]?.[1] as unknown as { parseAs?: string })?.parseAs).toBe('blob');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(image).toHaveAttribute('src', 'blob:qr-object');

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:qr-object');
  });

  it('keeps the dialog open and shows the failure copy when the QR is unavailable', async () => {
    getMock.mockImplementation(
      async () => ({ error: { code: 'qr_unavailable' }, response: new Response() }) as never,
    );

    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not be created for this link/i,
    );
    expect(screen.getByTestId('dialog-title')).toHaveTextContent('QR code');
  });
});

describe('ProductShareDialog (W5.2)', () => {
  it('fetches the product SVG and the prepared channel post for that id', async () => {
    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);

    const image = await screen.findByRole('img', { name: 'Product QR code' });
    expect(image).toHaveAttribute('src', 'blob:qr-object');

    const qrCall = getMock.mock.calls.find(
      (call) => call[0] === '/api/v1/merchant/products/{id}/qr.svg',
    );
    expect(qrCall?.[1]).toMatchObject({ params: { path: { id: PRODUCT_ID } }, parseAs: 'blob' });

    expect(await screen.findByText('Ceramic mug')).toBeInTheDocument();
    expect(screen.getByText('245,000 Toman')).toBeInTheDocument();
    expect(screen.getByText(channelPost.deepLink)).toBeInTheDocument();

    const postCall = postMock.mock.calls.find(
      (call) => call[0] === '/api/v1/merchant/products/{id}/channel-post',
    );
    expect(postCall?.[1]).toMatchObject({ params: { path: { id: PRODUCT_ID } } });
  });

  it('downloads the product QR through the shared helper and revokes the object URL', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(
      <ProductShareDialog product={product} onClose={() => {}} />,
    );

    const image = await screen.findByRole('img', { name: 'Product QR code' });
    expect(image).toHaveAttribute('src', 'blob:qr-object');
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Download QR code' }));

    // The button hands the live object URL and the .svg name to the shared
    // helper; it never builds its own anchor or a second blob URL.
    expect(downloadMocks.downloadImage).toHaveBeenCalledTimes(1);
    expect(downloadMocks.downloadImage).toHaveBeenCalledWith('blob:qr-object', 'product-qr.svg');
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:qr-object');
  });

  it('hands the prepared id to shareMessage and never copies', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);

    await user.click(await screen.findByRole('button', { name: /Send to Telegram/ }));

    expect(telegramMocks.sharePreparedMessage).toHaveBeenCalledWith('pm-1');
    expect(telegramMocks.copyTextToClipboard).not.toHaveBeenCalled();
  });

  it('falls back to the caption copy in the same tick when the post is not prepared', async () => {
    postMock.mockImplementation(
      async () =>
        ({
          data: { ...channelPost, prepared: false, preparedMessageId: null },
          response: new Response(),
        }) as never,
    );
    const user = userEvent.setup();
    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);

    expect(await screen.findByText(/Direct sharing is unavailable/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Send to Telegram/ }));

    // Synchronous: the gesture must not be lost behind an awaited POST.
    expect(telegramMocks.copyTextToClipboard).toHaveBeenCalledWith(channelPost.captionText);
    expect(telegramMocks.sharePreparedMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Copied/ })).toBeInTheDocument();
  });

  it('copies instead of sharing when the client has no shareMessage bridge', async () => {
    telegramMocks.canShareMessage.mockReturnValue(false);
    const user = userEvent.setup();
    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);

    await user.click(await screen.findByRole('button', { name: /Send to Telegram/ }));

    expect(telegramMocks.sharePreparedMessage).not.toHaveBeenCalled();
    expect(telegramMocks.copyTextToClipboard).toHaveBeenCalledWith(channelPost.captionText);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('maps a share_unavailable failure to the localised fallback copy', async () => {
    postMock.mockImplementation(
      async () => ({ error: { code: 'share_unavailable' }, response: new Response() }) as never,
    );

    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Direct sharing is unavailable right now/,
    );
    expect(screen.queryByRole('button', { name: /Send to Telegram/ })).not.toBeInTheDocument();
  });
});
