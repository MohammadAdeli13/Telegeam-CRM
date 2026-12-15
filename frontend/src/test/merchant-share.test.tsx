import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ProductQrDialog } from '@/features/merchant/ProductQrDialog';
import { ProductShareDialog } from '@/features/merchant/ProductShareDialog';
import { ShopShareDialog } from '@/features/merchant/ShopShareDialog';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { components } from '@/types/api';

type ProductDto = components['schemas']['ProductDto'];
const telegramMocks = vi.hoisted(() => ({ copyTextToClipboard: vi.fn(async () => true), openTelegramLink: vi.fn() }));
const downloadMocks = vi.hoisted(() => ({ downloadImage: vi.fn() }));
vi.mock('@/shared/lib/image-download', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/shared/lib/image-download')>()), downloadImage: downloadMocks.downloadImage }));
vi.mock('@/shared/lib/telegram', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/shared/lib/telegram')>()), ...telegramMocks }));
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return { ...actual, apiClient: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } };
});
const PRODUCT_ID = '55555555-5555-4555-8555-555555555501';
const activeTenant = { id: '00000000-0000-0000-0000-000000000002', slug: 'noor-gallery', name: 'Noor Gallery', role: 'MerchantOwner', defaultLanguage: 'en', currency: 'IRT', logoUrl: null, defaultProductImageUrl: null, miniAppUrl: null };
const session = { accessToken: 'header.payload.signature-for-tests', expiresAt: '2099-01-01T00:00:00Z', user: { id: '00000000-0000-0000-0000-000000000001', telegramUserId: 1001, username: 'noor', firstName: 'Noor', lastName: null, languageCode: 'en' }, tenants: [activeTenant], activeTenant } as unknown as StoredSession;
const product = { id: PRODUCT_ID, categoryId: '66666666-6666-4666-8666-666666666601', name: 'Ceramic mug', nameEn: 'Ceramic mug', description: null, price: 245000, compareAtPrice: null, stock: 5, isActive: true, primaryImageUrl: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', shortId: 'AbCdEfGhIjKlMnOpQrStUv', miniAppProductUrl: null, sku: null, costPrice: null, specifications: [] } as unknown as ProductDto;
const channelPost = { title: 'Ceramic mug', priceLabel: '245,000 Toman', imageUrl: '/files/products/front.png', images: ['/files/products/front.png', '/files/products/side.png'], description: 'A handcrafted mug', specifications: [{ key: 'Material', value: 'Ceramic', values: ['Ceramic'] }], compareAtPriceLabel: '300,000 Toman', discountPercent: 18, miniAppProductUrl: 'https://t.me/audit_bot/noor-gallery?startapp=p-AbCdEfGhIjKlMnOpQrStUv', deepLink: 'https://t.me/audit_bot/noor-gallery?startapp=p-AbCdEfGhIjKlMnOpQrStUv', captionHtml: '<b>Ceramic mug</b>', captionText: 'Ceramic mug\n245,000 Toman', prepared: true, preparedMessageId: 'pm-1', expiresAt: null };
const postMock = vi.mocked(apiClient.POST);
const getMock = vi.mocked(apiClient.GET);
const telegramEnv = { inTelegram: false, initDataRaw: null, startParam: null, colorScheme: 'dark' as const, userLanguageCode: null };
function renderWithProviders(node: ReactElement) { return render(<AppProviders telegram={telegramEnv}><MemoryRouter>{node}</MemoryRouter></AppProviders>); }
/** F3 — the preview's own anchor: the caption Telegram receives, rendered once. */
function waitForPreview() { return screen.findByTestId('channel-caption'); }
/** How many rendered elements carry exactly this string (whitespace-normalised). */
function occurrences(needle: string): number {
  const normalized = needle.replace(/\s+/g, ' ').trim();
  return screen.queryAllByText((_content, element) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim() === normalized).length;
}
beforeEach(() => {
  clearSession(); setSession(session); setAppLanguage('en', { explicit: false });
  telegramMocks.copyTextToClipboard.mockReset().mockResolvedValue(true); telegramMocks.openTelegramLink.mockReset(); downloadMocks.downloadImage.mockReset(); getMock.mockReset(); postMock.mockReset();
  postMock.mockImplementation(async () => ({ data: channelPost, response: new Response() }) as never);
});
afterEach(() => { vi.restoreAllMocks(); clearSession(); });

describe('public QR dialogs', () => {
  it('uses a public absolute shop PNG and a real image download URL', async () => {
    const user = userEvent.setup(); renderWithProviders(<ShopShareDialog open onClose={() => {}} />);
    const url = `${window.location.origin}/api/v1/public/shops/noor-gallery/qr.png`;
    expect(screen.getByRole('img', { name: 'Shop QR code' })).toHaveAttribute('src', url);
    await user.click(screen.getByRole('button', { name: 'Download image' }));
    expect(downloadMocks.downloadImage).toHaveBeenCalledWith(url, 'shop-qr.png', expect.any(Function));
    expect(getMock).not.toHaveBeenCalled();
  });
  it('uses the public product PNG without a blob request', async () => {
    const user = userEvent.setup(); renderWithProviders(<ProductQrDialog product={product} shopSlug="noor-gallery" onClose={() => {}} />);
    const url = `${window.location.origin}/api/v1/public/shops/noor-gallery/products/${product.shortId}/qr.png`;
    expect(screen.getByRole('img', { name: 'Product QR code' })).toHaveAttribute('src', url);
    await user.click(screen.getByRole('button', { name: 'Download image' }));
    expect(downloadMocks.downloadImage).toHaveBeenCalledWith(url, `product-${product.shortId}-qr.png`, expect.any(Function));
  });
});

describe('ShopShareDialog prepared share (v0.3.0-b7 §1.3)', () => {
  const SHARE_URL = 'https://shop.example/share/s/noor-gallery';

  afterEach(() => {
    delete window.Telegram;
  });

  function mockPreparedShare(data: { preparedMessageId: string | null; shareUrl: string } | null) {
    postMock.mockImplementation(async (path) =>
      path === '/api/v1/merchant/shop/prepared-share'
        ? ({ data, response: new Response() } as never)
        : ({ data: channelPost, response: new Response() } as never),
    );
  }

  it('requests the shop card and hands the prepared id to shareMessage', async () => {
    const user = userEvent.setup();
    const shareMessage = vi.fn();
    window.Telegram = {
      WebApp: {
        initData: 'query_id=AAH&hash=deadbeef',
        shareMessage,
        isVersionAtLeast: () => true,
      },
    };
    mockPreparedShare({ preparedMessageId: 'pm-shop-1', shareUrl: SHARE_URL });

    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Share in Telegram' }));

    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/shop/prepared-share', {}),
    );
    await waitFor(() => expect(shareMessage).toHaveBeenCalledTimes(1));
    expect((shareMessage.mock.calls[0] as unknown[])[0]).toBe('pm-shop-1');
    // The prepared card is the primary path; no legacy t.me sheet.
    expect(telegramMocks.openTelegramLink).not.toHaveBeenCalled();
  });

  it('falls back to the public share URL when the Bot API returns no id', async () => {
    const user = userEvent.setup();
    window.Telegram = { WebApp: { shareMessage: vi.fn(), isVersionAtLeast: () => true } };
    mockPreparedShare({ preparedMessageId: null, shareUrl: SHARE_URL });

    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Share in Telegram' }));

    await waitFor(() => expect(telegramMocks.openTelegramLink).toHaveBeenCalledWith(SHARE_URL));
    expect(String(telegramMocks.openTelegramLink.mock.calls[0]?.[0])).not.toContain('t.me');
  });

  it('copies the public share URL, never a t.me deep link', async () => {
    const user = userEvent.setup();
    mockPreparedShare({ preparedMessageId: 'pm-shop-2', shareUrl: SHARE_URL });

    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Copy shop link' }));

    await waitFor(() => expect(telegramMocks.copyTextToClipboard).toHaveBeenCalledWith(SHARE_URL));
    expect(
      String((telegramMocks.copyTextToClipboard.mock.calls[0] as unknown[] | undefined)?.[0]),
    ).not.toContain('t.me');
    expect(await screen.findByRole('status')).toHaveTextContent('Shop link copied');
  });

  it('falls back to the public shop URL when the endpoint fails (§2.1: no dead button)', async () => {
    const user = userEvent.setup();
    postMock.mockRejectedValue(new Error('network down'));

    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Share in Telegram' }));

    await waitFor(() => expect(postMock).toHaveBeenCalled());
    const expectedFallback = `${window.location.origin}/share/s/noor-gallery`;
    await waitFor(() =>
      expect(telegramMocks.openTelegramLink).toHaveBeenCalledWith(expectedFallback),
    );
    expect(String(telegramMocks.openTelegramLink.mock.calls[0]?.[0])).not.toContain('t.me');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Share in Telegram' })).toBeEnabled();
  });

  it('copies the composed shop link when the endpoint fails', async () => {
    const user = userEvent.setup();
    postMock.mockRejectedValue(new Error('network down'));

    renderWithProviders(<ShopShareDialog open onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Copy shop link' }));

    await waitFor(() =>
      expect(telegramMocks.copyTextToClipboard).toHaveBeenCalledWith(
        `${window.location.origin}/share/s/noor-gallery`,
      ),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Shop link copied');
  });
});

describe('ProductShareDialog', () => {
  /**
   * v0.5.0 item 2 — one channel surface. The duplicate «ارسال به کانال» button (and
   * its own `channel-post/send` call) is gone: the sheet offers the Telegram share
   * window and the copy action only, and `<ChannelPublishPanel>` above it is the one
   * place a post can be published. This keeps the sheet from contradicting the panel.
   */
  it('offers only the Telegram share and the copy action, and never posts to the channel', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);
    await waitForPreview();

    expect(screen.queryByRole('button', { name: 'Send to channel' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ارسال به کانال' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send to Telegram' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy text' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send to Telegram' }));
    expect(postMock).not.toHaveBeenCalledWith(
      '/api/v1/merchant/products/{id}/channel-post/send',
      expect.anything(),
    );
  });

  it('renders the outgoing message once and opens Telegram share synchronously', async () => {
    const user = userEvent.setup(); renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);
    const caption = await waitForPreview();
    expect(screen.getAllByRole('img')).toHaveLength(2);
    expect(screen.queryByRole('heading', { name: channelPost.title })).not.toBeInTheDocument();
    expect(caption).toHaveTextContent('245,000 Toman');
    expect(caption).toHaveAttribute('data-testid', 'channel-caption');
    await user.click(screen.getByRole('button', { name: 'Send to Telegram' }));
    expect(telegramMocks.openTelegramLink).toHaveBeenCalledWith(expect.stringContaining('https://t.me/share/url?'));
    const shareUrl = new URL(telegramMocks.openTelegramLink.mock.calls[0]?.[0]);
    expect(shareUrl.searchParams.get('url')).toBe(channelPost.deepLink); expect(shareUrl.searchParams.get('text')).toBe(channelPost.captionText);
    expect(telegramMocks.copyTextToClipboard).not.toHaveBeenCalled();
    expect(screen.queryByRole('img', { name: 'Product QR code' })).not.toBeInTheDocument();
  });

  /**
   * F3 regression — the preview used to print the description paragraph, the
   * caption AND a price/spec block, so the same string appeared twice. Now the
   * outgoing message is the only source: description is gone, caption appears once.
   */
  it('never shows a string twice in the preview', async () => {
    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);
    await waitForPreview();

    expect(occurrences(channelPost.description)).toBe(0);
    expect(screen.getByTestId('channel-caption').textContent).toContain(channelPost.captionText);
    // The removed price/spec block: neither the compare-at label nor the spec rows.
    expect(occurrences(channelPost.compareAtPriceLabel)).toBe(0);
    expect(occurrences('Material')).toBe(0);
    expect(occurrences('A handcrafted mug')).toBe(0);
    // …and the caption itself is never split into a second copy.
    expect(screen.getAllByTestId('channel-caption')).toHaveLength(1);
  });

  /**
   * F3 regression (review B2) — the backend caption already starts with the title
   * and ends with the deep link. The preview must not print either of them again.
   */
  it('prints the title and the deep link exactly once', async () => {
    const link = 'https://t.me/audit_bot/noor-gallery?startapp=p-AbCdEfGhIjKlMnOpQrStUv';
    const captionText = ['Ceramic mug', '245,000 Toman', 'Material: Ceramic', 'A handcrafted mug', link].join(String.fromCharCode(10));
    postMock.mockImplementation(async () => ({ data: { ...channelPost, captionText }, response: new Response() }) as never);
    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);
    await waitForPreview();

    const dialogText = (screen.getByRole('dialog').textContent ?? '').replace(/\s+/g, ' ');
    expect(dialogText.split('Ceramic mug').length - 1).toBe(1);
    // §7.2.b — the URL is now the anchor's href, never a line of text in the preview.
    expect(dialogText.split(link).length - 1).toBe(0);
    expect(screen.getByTestId('channel-caption-link')).toHaveAttribute('href', link);
    expect(dialogText.split('A handcrafted mug').length - 1).toBe(1);
  });

  it('copies text only through the separate action', async () => {
    const user = userEvent.setup(); renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);
    await waitForPreview(); await user.click(screen.getByRole('button', { name: 'Copy text' }));
    expect(telegramMocks.copyTextToClipboard).toHaveBeenCalledWith(channelPost.captionText);
  });

  /**
   * §7.2.b — the preview is the post. The specification rows travel inside the caption
   * the server composes, and the deep link is one labelled anchor («مشاهده و خرید
   * محصول» / "View & buy product") instead of a bare URL wrapped over three lines.
   */
  it('renders the specifications and a labelled link, never a raw URL', async () => {
    const link = 'https://t.me/audit_bot/noor-gallery?startapp=p-AbCdEfGhIjKlMnOpQrStUv';
    const captionText = [
      'Ceramic mug',
      '245,000 Toman',
      'Material: Ceramic',
      'A handcrafted mug',
      `View & buy product: ${link}`,
    ].join(String.fromCharCode(10));
    postMock.mockImplementation(async () => ({ data: { ...channelPost, captionText }, response: new Response() }) as never);

    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);
    const caption = await waitForPreview();

    expect(caption).toHaveTextContent('Material: Ceramic');
    expect(caption).toHaveTextContent('A handcrafted mug');
    const anchor = screen.getByTestId('channel-caption-link');
    expect(anchor).toHaveTextContent('View & buy product');
    expect(anchor.textContent).not.toContain('t.me');
    expect(anchor).toHaveAttribute('href', link);
    // The URL is never rendered as text anywhere in the sheet.
    expect((screen.getByRole('dialog').textContent ?? '').split(link).length - 1).toBe(0);
  });

  /**
   * §7.2.a / review §M1 — a product with no media is not a media caption: the share
   * URL and `sendMessage` have no 1024 budget, so the sheet must not invent the
   * «پیام دوم» block for a long text-only post. The whole text stays in one preview.
   */
  it('renders one unsplit preview for a long text-only product (§M1)', async () => {
    const link = 'https://t.me/audit_bot/noor-gallery?startapp=p-AbCdEfGhIjKlMnOpQrStUv';
    const longDescription = 'دست‌ساز با لعاب سلادون و نقش دست‌کشیده. '.repeat(40);
    const captionText = ['Ceramic mug', '245,000 Toman', longDescription, `View & buy product: ${link}`].join(
      String.fromCharCode(10),
    );
    postMock.mockImplementation(
      async () =>
        ({ data: { ...channelPost, captionText, images: [], imageUrl: null, compareAtPriceLabel: null }, response: new Response() }) as never,
    );

    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);
    const caption = await waitForPreview();

    expect(caption).toHaveTextContent('245,000 Toman');
    expect(caption).toHaveTextContent('سلادون');
    expect(caption.textContent).toContain(longDescription.trim().slice(0, 60));
    expect(screen.queryByTestId('channel-follow-up')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('channel-caption')).toHaveLength(1);
  });

  /**
   * §7.2.b — a post *with* media rides on the 1024-unit caption budget: BE-1 never
   * truncates, it moves the overflow to one follow-up message, and the merchant has to
   * see both blocks before publishing. This half is unchanged by §M1.
   */
  it('shows the follow-up block when BE-1 has to compact a media caption', async () => {
    const link = 'https://t.me/audit_bot/noor-gallery?startapp=p-AbCdEfGhIjKlMnOpQrStUv';
    const longDescription = 'دست‌ساز با لعاب سلادون و نقش دست‌کشیده. '.repeat(40);
    const captionText = ['Ceramic mug', '245,000 Toman', longDescription, `View & buy product: ${link}`].join(
      String.fromCharCode(10),
    );
    postMock.mockImplementation(async () => ({ data: { ...channelPost, captionText, compareAtPriceLabel: null }, response: new Response() }) as never);

    renderWithProviders(<ProductShareDialog product={product} onClose={() => {}} />);
    const caption = await waitForPreview();

    expect(caption).toHaveTextContent('245,000 Toman');
    expect(caption).not.toHaveTextContent('سلادون');
    const followUp = screen.getByTestId('channel-follow-up');
    expect(followUp).toHaveTextContent('سلادون');
    expect(followUp).toHaveTextContent('Second message');
  });
});
