import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { AppProviders } from '@/app/providers';
import { buildProductMiniAppLink, setMiniAppBaseLink } from '@/app/tma-entry';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { FavoriteHeart } from '@/features/storefront/FavoriteHeart';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { formatMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { storageKeys } from './helpers/storage-keys';

/**
 * Wave 2B — storefront product detail (TASKS.md row 2.3), and Wave 8 item 1:
 * the thumbnail column, the all-images popup and the download control.
 *
 * The gallery is asserted through roles and accessible names: one square frame
 * for a single image, a stacked start-edge column of thumbnails 2 and 3 above
 * that, a `MoreHorizontal` opener only when a fourth image exists, and the shared
 * viewer for every enlargement.
 */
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

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const shop = {
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'demo-shop',
  name: 'فروشگاه نمایشی',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  requireOrderApproval: false,
  enableCardToCard: true,
  enablePayOnDelivery: true,
  cardNumber: null,
  cardHolderName: null,
  bankName: null,
  showStockCount: false,
  lowStockThreshold: 5,
  miniAppUrl: null,
};

const images = [
  { id: 'img-1', url: '/img/espresso-1.jpg', altText: 'نمای جلوی بسته', sortOrder: 0, isPrimary: true },
  { id: 'img-2', url: '/img/espresso-2.jpg', altText: 'نمای پشت بسته', sortOrder: 1, isPrimary: false },
  { id: 'img-3', url: '/img/espresso-3.jpg', altText: 'نمای کنار بسته', sortOrder: 2, isPrimary: false },
  { id: 'img-4', url: '/img/espresso-4.jpg', altText: 'دانه‌های قهوه', sortOrder: 3, isPrimary: false },
  { id: 'img-5', url: '/img/espresso-5.webp', altText: 'بسته‌بندی', sortOrder: 4, isPrimary: false },
  { id: 'img-6', url: '/img/espresso-6.png', altText: 'دفترچه', sortOrder: 5, isPrimary: false },
];

const product = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: 'cat-coffee',
  name: 'قهوه اسپرسو',
  nameEn: 'Espresso',
  description: 'ترکیب عربیکا و روبوستا با رُست متوسط.',
  price: 120000,
  compareAtPrice: null,
  stock: 5,
  images: images.slice(0, 2),
  shortId: 'short1',
  miniAppProductUrl: null,
  categoryPath: [],
  specifications: [],
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const deleteMock = vi.mocked(apiClient.DELETE);

/**
 * jsdom ships no `PointerEvent` constructor, so `fireEvent.pointerDown` would drop the
 * coordinates and every gesture would read as (0,0). React's synthetic pointer handlers
 * only need the event type + `clientX/clientY`, so a `MouseEvent` of the same type drives
 * them faithfully.
 */
function swipe(element: Element, from: { x: number; y: number }, to: { x: number; y: number }) {
  fireEvent(
    element,
    new MouseEvent('pointerdown', { bubbles: true, clientX: from.x, clientY: from.y }),
  );
  fireEvent(
    element,
    new MouseEvent('pointerup', { bubbles: true, clientX: to.x, clientY: to.y }),
  );
}

function renderProductDetail(
  path = `/s/demo-shop/products/${product.id}`,
  shopOverrides: Partial<typeof shop> & {
    webMode?: boolean;
    wishlistEnabled?: boolean;
    orderInTelegramHref?: string | null;
  } = {},
) {
  const payload = { ...shop, ...shopOverrides };
  function Layout() {
    return <Outlet context={payload} />;
  }

  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[path]}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<Layout />}>
              <Route path="products/:productId" element={<StorefrontProductDetailPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

/** Serves the base product with a chosen number of images. */
function useImages(count: number) {
  getMock.mockImplementation(
    async () =>
      ({
        data: { ...product, images: images.slice(0, count) },
        response: new Response(),
      }) as never,
  );
}

describe('StorefrontProductDetailPage (v0.2.5 Wave 2B)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    setMiniAppBaseLink('https://t.me/example_bot/shop');
    getMock.mockReset();
    getMock.mockImplementation(
      async () =>
        ({
          data: product,
          response: new Response(),
        }) as never,
    );
  });

  afterEach(() => {
    delete window.Telegram;
    setMiniAppBaseLink(null);
    vi.restoreAllMocks();
  });

  it('keeps one centred square frame and no thumbnail column for a single image', async () => {
    useImages(1);
    renderProductDetail();

    const track = await screen.findByRole('group', { name: 'گالری تصاویر محصول' });

    const frame = track.parentElement as HTMLElement;
    expect(frame).not.toBeNull();
    expect(frame.className).toContain('aspect-square');
    expect(frame.className).toContain('max-w-[260px]');
    // Wave 10 A-4 locks the height as well: a 9:20 upload letterboxes instead of growing the frame.
    expect(frame.className).toContain('max-h-[260px]');
    expect(frame.className).toContain('mx-auto');
    expect(frame.className).toContain('overflow-hidden');
    expect(frame.className).toContain('rounded-card');
    expect(track.className).not.toContain('h-[260px]');
    expect(track).toHaveClass('touch-pan-y');
    // The vertical axis belongs to the page: nothing may claim pan-x / touch-none.
    expect(track.className).not.toContain('touch-pan-x');
    expect(track.className).not.toContain('touch-none');
    expect(track.className).not.toContain('overflow-x-auto');

    const image = within(track).getByRole('img');
    // v0.8.3: contain mode uses a centered flex wrapper with real p-1.5 insets; the image itself
    // stays inside the fixed-aspect frame via max-h-full/max-w-full instead of absolute inset-0.
    expect(image.className).toContain('object-contain');
    expect(image.className).toContain('max-h-full');
    expect(image.className).toContain('max-w-full');
    expect(image.className).toContain('rounded-lg');
    expect(image.className).not.toContain('object-cover');
    expect(image.className).not.toContain('absolute');

    expect(screen.queryByTestId('product-gallery-thumbnails')).toBeNull();
    expect(screen.queryByTestId('product-gallery-more')).toBeNull();
    expect(screen.queryByText('۱ از ۱')).toBeNull();

    const bar = screen.getByRole('group', { name: 'عملیات' });
    expect(within(bar).getByText(formatMoney(product.price, shop.currency, 'fa'))).toBeInTheDocument();
  });

  it('renders every selected choice value in the header-less specification table (FR-17, b7 §2.6)', async () => {
    getMock.mockImplementation(async (path) => ({ data: path === '/api/v1/storefront/{shopSlug}/products/{id}' ? { ...product, specifications: [{ key: 'Color', value: 'legacy', values: ['Red', 'Blue'] }] } : path === '/api/v1/storefront/{shopSlug}' ? shop : null, response: new Response() }) as never);
    renderProductDetail();
    const specifications = await screen.findByTestId('pdp-spec-sheet');
    expect(within(specifications).getByText('جدول مشخصات')).toBeInTheDocument();

    // A real table with no header row and no «کلید/مقدار/Key/Value» wording.
    const table = within(specifications).getByRole('table');
    expect(table.querySelector('thead')).toBeNull();
    expect(within(specifications).queryByText(/کلید|مقدار|Key|Value/)).toBeNull();

    const key = within(specifications).getByRole('rowheader', { name: 'Color' });
    expect(key).toHaveClass('w-[38%]');
    expect(key).toHaveClass('bg-muted/50');
    const row = key.closest('tr') as HTMLElement;
    expect(row).toHaveClass('align-top');
    const value = within(row).getByRole('cell');
    expect(value).toHaveTextContent('Red، Blue');
    expect(within(specifications).queryByText('legacy')).toBeNull();
  });

  it('renders boolean specification values as Check/X icons with readable labels (b7 §2.6)', async () => {
    getMock.mockImplementation(
      async () =>
        ({
          data: {
            ...product,
            specifications: [
              { key: 'ارسال رایگان', value: 'بله' },
              { key: 'ارسال سریع', value: 'no' },
              { key: 'جنس', value: 'نخ' },
            ],
          },
          response: new Response(),
        }) as never,
    );
    renderProductDetail();

    const specifications = await screen.findByTestId('pdp-spec-sheet');
    const cellOf = (label: string) =>
      within(
        within(specifications).getByRole('rowheader', { name: label }).closest('tr') as HTMLElement,
      ).getByRole('cell');

    // No raw ✅/❌ mark survives in the markup.
    expect(specifications.textContent).not.toMatch(/[✅❌]/);
    expect(within(specifications).queryByText('بله')).toBeNull();
    expect(within(specifications).queryByText('no')).toBeNull();

    const yesCell = cellOf('ارسال رایگان');
    expect(within(yesCell).getByText('دارد')).toHaveClass('sr-only');
    expect(yesCell.querySelector('svg')).toHaveClass('text-success-foreground');

    const noCell = cellOf('ارسال سریع');
    expect(within(noCell).getByText('ندارد')).toHaveClass('sr-only');
    expect(noCell.querySelector('svg')).toHaveClass('text-muted-foreground');

    // Anything that is not boolean-ish stays plain, wrapping text.
    const plainCell = cellOf('جنس');
    expect(plainCell).toHaveTextContent('نخ');
    expect(plainCell.querySelector('svg')).toBeNull();
    expect(plainCell).toHaveClass('whitespace-normal');
    expect(plainCell).toHaveClass('break-words');
  });

  it('renders the struck previous price and the discount pill in the buy box', async () => {
    getMock.mockImplementation(
      async () =>
        ({
          data: { ...product, compareAtPrice: 150000 },
          response: new Response(),
        }) as never,
    );
    renderProductDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const previous = screen.getByText(formatMoney(150000, shop.currency, 'fa'));
    expect(previous.tagName).toBe('BDI');
    // A money run is never LTR-pinned: the fa unit follows the digits in logical order.
    expect(previous).not.toHaveAttribute('dir');
    expect(previous.parentElement).toHaveClass('line-through');
    expect(previous.parentElement).toHaveClass('text-caption');
    expect(previous.parentElement).toHaveClass('tabular-nums');

    // The buy-box run is the KPI one; the sticky bar repeats the same amount.
    const current = screen
      .getAllByText(formatMoney(product.price, shop.currency, 'fa'))
      .find((element) => element.tagName === 'BDI' && element.classList.contains('text-kpi'));
    expect(current).toBeDefined();
    expect(current).not.toHaveAttribute('dir');
    expect(current).toHaveClass('text-kpi');

    // (150000 - 120000) / 150000 = 20 %.
    expect(screen.getByText('۲۰٪ تخفیف')).toBeInTheDocument();
    expect(screen.getByText('۲۰٪ تخفیف')).toHaveClass(
      'bg-destructive-soft',
      'text-destructive-soft-foreground',
      'border-destructive-soft-foreground/10',
    );
  });

  it('stacks thumbnails for images 2 and 3 on the start edge, with no dots button at three', async () => {
    useImages(3);
    renderProductDetail();

    const track = await screen.findByRole('group', { name: 'گالری تصاویر محصول' });
    const column = screen.getByTestId('product-gallery-thumbnails');

    // DOM order is the start edge: in RTL the column renders to the right of the frame.
    expect(column.parentElement?.firstElementChild).toBe(column);
    expect(column).toHaveClass('relative');
    expect(column).toHaveClass('min-h-0');

    // ui-light-mode §3 — the rail is lifted out of the row's intrinsic sizing. Three
    // 80 px tiles plus gaps want 252 px while the hero is 240 px at 375 → 360, so a
    // content-sized rail grew the grid row past the square hero (the audit's
    // gallery-geometry gate: main 240x240 vs side 80x252). Absolute inset-0 pins it
    // to the hero and `overflow-hidden` + the tiles' `shrink` keep the tiles inside.
    const rail = column.firstElementChild as HTMLElement;
    expect(rail).toHaveClass('absolute');
    expect(rail).toHaveClass('inset-0');
    expect(rail).toHaveClass('flex-col');
    expect(rail).toHaveClass('overflow-hidden');

    // Wave 9 §3.5 — the side column is one grid unit with the main square: the
    // row stretches it and each cell is `flex-1 min-h-0`, so the three cells sum
    // to the main square's height (the audit proves |side - main| <= 2 px).
    const gallery = column.parentElement as HTMLElement;
    expect(gallery).toHaveClass('grid');
    expect(gallery).toHaveClass('items-stretch');
    expect(gallery).toHaveClass('gap-1.5');
    // The 5rem column must be declared FIRST: the side column is the first grid
    // child, so `[minmax(0,1fr)_5rem]` handed it the wide track in RTL and squeezed
    // the main square into 80 px (the audit's gallery gate now proves >= 2x).
    expect(gallery).toHaveClass('grid-cols-[5rem_minmax(0,1fr)]');

    const thumbs = within(rail).getAllByRole('button', { name: /نمایش تصویر/ });
    expect(thumbs).toHaveLength(2);
    expect(thumbs[0]).toHaveAccessibleName('نمایش تصویر ۲');
    expect(thumbs[1]).toHaveAccessibleName('نمایش تصویر ۳');
    for (const thumb of thumbs) {
      // Wave 10 A-4: each side square is a locked aspect-square tile, so the column height is
      // derived from its width and never from the uploaded image's aspect ratio.
      expect(thumb).toHaveClass('aspect-square');
      // `shrink` (not `shrink-0`): see the rail comment above — a tile may give up a
      // few pixels of height so the rail never exceeds the hero.
      expect(thumb).toHaveClass('shrink');
      expect(thumb).toHaveClass('min-h-0');
      expect(thumb).toHaveClass('w-full');
      expect(thumb).not.toHaveClass('flex-1');
      // `alt=""` makes the thumbnail decorative, so query the node directly.
      expect(thumb.querySelector('img')?.className).toContain('object-cover');
    }
    expect(within(track).getByRole('img')).toHaveAttribute('src', '/img/espresso-1.jpg');
    expect(screen.getByText('۱ از ۳')).toBeInTheDocument();

    // Three images is still below the dots threshold.
    expect(screen.queryByTestId('product-gallery-more')).toBeNull();
  });

  it('shows the hidden-photo count on the gallery tile instead of a dots glyph', async () => {
    useImages(6);
    renderProductDetail();

    const more = await screen.findByTestId('product-gallery-more');
    expect(more).toHaveAccessibleName('نمایش همهٔ تصاویر');
    expect(more).toHaveClass('aspect-square');
    expect(more).toHaveClass('shrink');
    // 3.2 — the tile says how many photos are behind it («+۳» for six slides).
    expect(within(more).getByTestId('product-gallery-more-count')).toHaveTextContent('+۳');
    expect(screen.getByTestId('product-gallery-thumbnails').firstElementChild?.lastElementChild).toBe(more);
    expect(screen.getByText('۱ از ۶')).toBeInTheDocument();
  });

  it('keeps the hidden-photo count isolated from bidi reordering', async () => {
    useImages(4);
    renderProductDetail();

    const more = await screen.findByTestId('product-gallery-more');
    const count = within(more).getByTestId('product-gallery-more-count');
    // `dir="ltr"` keeps the sign in front of the Persian digit instead of letting the
    // RTL paragraph push «+» to the far side of «۱».
    expect(count).toHaveAttribute('dir', 'ltr');
    expect(count).toHaveTextContent('+۱');
    expect(screen.getByText('۱ از ۴')).toBeInTheDocument();
  });

  it('swaps the primary image when a stacked thumbnail is tapped', async () => {
    const user = userEvent.setup();
    useImages(3);
    renderProductDetail();

    const track = await screen.findByRole('group', { name: 'گالری تصاویر محصول' });
    expect(within(track).getByRole('img')).toHaveAttribute('src', '/img/espresso-1.jpg');

    await user.click(screen.getByRole('button', { name: 'نمایش تصویر ۳' }));

    expect(within(track).getByRole('img')).toHaveAttribute('src', '/img/espresso-3.jpg');
    expect(screen.getByText('۳ از ۳')).toBeInTheDocument();
    // The lightbox opener follows the swapped slide.
    expect(
      within(track).getByRole('button', { name: 'بزرگنمایی تصویر ۳' }),
    ).toBeInTheDocument();
  });

  it('lists every image in the popup and opens the picked one in the viewer', async () => {
    const user = userEvent.setup();
    useImages(6);
    renderProductDetail();

    await user.click(await screen.findByTestId('product-gallery-more'));

    const popup = await screen.findByRole('dialog', { name: 'همهٔ تصاویر' });
    const entries = within(popup).getAllByTestId('product-gallery-all-image');
    expect(entries).toHaveLength(6);
    expect(within(popup).getAllByRole('button', { name: /بزرگنمایی تصویر/ })).toHaveLength(6);

    await user.click(within(popup).getByRole('button', { name: 'بزرگنمایی تصویر ۴' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'همهٔ تصاویر' })).toBeNull();
    });
    const viewer = await screen.findByRole('dialog', { name: 'قهوه اسپرسو' });
    expect(within(viewer).getByRole('img')).toHaveAttribute('src', '/img/espresso-4.jpg');
    expect(screen.getByText('4 / 6', { selector: '[aria-live="polite"]' })).toBeInTheDocument();
  });

  it('downloads through the WebApp bridge with an absolute URL and a safe file name', async () => {
    const user = userEvent.setup();
    const downloadFile = vi.fn();
    // Wave 9: the bridge is gated on a real Mini App context + Bot API 8.0.
    window.Telegram = {
      WebApp: {
        initData: 'query_id=wave9&hash=test',
        downloadFile,
        isVersionAtLeast: () => true,
      },
    };
    useImages(6);
    renderProductDetail();

    await user.click(await screen.findByTestId('product-gallery-more'));
    const popup = await screen.findByRole('dialog', { name: 'همهٔ تصاویر' });

    await user.click(within(popup).getByRole('button', { name: 'بارگیری تصویر ۲' }));

    expect(downloadFile).toHaveBeenCalledTimes(1);
    // Wave 10 A-5: Bot API 8.0 takes `{ url, file_name }`, and the URL carries download=1 so the
    // server answers with Content-Disposition: attachment.
    const downloadUrl = new URL('/img/espresso-2.jpg', window.location.origin);
    downloadUrl.searchParams.set('download', '1');
    expect(downloadFile).toHaveBeenCalledWith(
      { url: downloadUrl.href, file_name: 'قهوه اسپرسو-2.jpg' },
      expect.any(Function),
    );
  });

  it('falls back to an anchor download when the bridge is absent', async () => {
    const user = userEvent.setup();
    const clicked: { element: HTMLAnchorElement | null } = { element: null };
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.element = this;
    });
    useImages(3);
    renderProductDetail();

    await user.click(await screen.findByRole('button', { name: 'نمایش تصویر ۲' }));
    await user.click(screen.getByRole('button', { name: 'بزرگنمایی تصویر ۲' }));

    const viewer = await screen.findByRole('dialog', { name: 'قهوه اسپرسو' });
    await user.click(within(viewer).getByRole('button', { name: 'بارگیری تصویر ۲' }));

    expect(clicked.element).not.toBeNull();
    // The anchor fallback must hit the same download URL: only the server's real
    // Content-Disposition: attachment makes the system downloader save instead of previewing.
    const fallbackUrl = new URL('/img/espresso-2.jpg', window.location.origin);
    fallbackUrl.searchParams.set('download', '1');
    expect(clicked.element?.href).toBe(fallbackUrl.href);
    expect(clicked.element?.download).toBe('قهوه اسپرسو-2.jpg');
  });

  it('switches slides on a horizontal swipe but ignores a vertical gesture', async () => {
    useImages(2);
    renderProductDetail();

    const track = await screen.findByRole('group', { name: 'گالری تصاویر محصول' });

    // A vertical (scroll) gesture must never change the slide.
    swipe(track, { x: 100, y: 100 }, { x: 118, y: 260 });
    expect(screen.getByText('۱ از ۲')).toBeInTheDocument();

    // In RTL the next image is the one reached by swiping toward larger x.
    swipe(track, { x: 100, y: 200 }, { x: 170, y: 206 });
    expect(screen.getByText('۲ از ۲')).toBeInTheDocument();
    expect(
      within(track).getByRole('button', { name: 'بزرگنمایی تصویر ۲' }),
    ).toBeInTheDocument();
  });

  it('opens the LightboxImage on tap with the live counter and its download control', async () => {
    const user = userEvent.setup();
    useImages(2);
    renderProductDetail();

    const track = await screen.findByRole('group', { name: 'گالری تصاویر محصول' });
    await user.click(
      within(track).getByRole('button', { name: 'بزرگنمایی تصویر ۱' }),
    );

    const dialog = screen.getByRole('dialog', { name: 'قهوه اسپرسو' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    // Close control stays the shared `common.close` copy.
    expect(within(dialog).getByRole('button', { name: 'بستن' })).toBeInTheDocument();
    expect(screen.getByText('1 / 2', { selector: '[aria-live="polite"]' })).toBeInTheDocument();
    // Wave 8 — every viewed image can be saved from the viewer too.
    expect(within(dialog).getByRole('button', { name: 'بارگیری تصویر ۱' })).toBeInTheDocument();

    // The sticky primary action hides while the overlay owns the screen (ADR §3.4 O-9).
    expect(screen.queryByRole('button', { name: /افزودن به سبد/ })).toBeNull();
  });

  it('shares the product through buildProductMiniAppLink, never a hand-composed URL', async () => {
    renderProductDetail();

    const share = await screen.findByRole('link', { name: 'اشتراک‌گذاری' });
    expect(share).toHaveAttribute(
      'href',
      buildProductMiniAppLink('demo-shop', product.shortId) ?? '',
    );
    expect(share.getAttribute('href')).toBe(
      `https://t.me/example_bot/shop?startapp=shop_demo-shop__p_${product.shortId}`,
    );
  });

  it('shares the API miniAppProductUrl when the DTO carries it (b7 §2.1)', async () => {
    const deepLink = 'https://t.me/jarasapp_bot/shop?startapp=shop_demo-shop__p_short1';
    getMock.mockImplementation(
      async () =>
        ({
          data: { ...product, miniAppProductUrl: deepLink },
          response: new Response(),
        }) as never,
    );
    renderProductDetail();

    const share = await screen.findByRole('link', { name: 'اشتراک‌گذاری' });
    expect(share).toHaveAttribute('href', deepLink);
  });

  it('adds to the cart from the sticky bar and then links to it', async () => {
    const user = userEvent.setup();
    renderProductDetail();

    const addButton = await screen.findByRole('button', { name: 'افزودن به سبد' });
    await user.click(addButton);

    // The cart context is the single owner: the bar now reflects the line quantity.
    const viewCart = await screen.findByRole('link', { name: /مشاهده سبد خرید/ });
    expect(viewCart).toHaveAttribute('href', '/s/demo-shop/cart');
    expect(viewCart.textContent).toContain('۱');
    expect(screen.getByText('۱ در سبد')).toBeInTheDocument();
    expect(screen.getByText('به سبد خرید اضافه شد')).toBeInTheDocument();
    // The cart lives in context, not storage. L-4 legitimately persists the theme
    // pair in `localStorage`, so nothing else may be written.
    expect(
      storageKeys(window.localStorage).filter((key) => !key.startsWith('telegram-crm:theme')),
    ).toEqual([]);
  });

  it('steps the cart quantity through the cart context once the line exists', async () => {
    const user = userEvent.setup();
    renderProductDetail();

    const addButton = await screen.findByRole('button', { name: 'افزودن به سبد' });
    await user.click(addButton);
    await user.click(screen.getByRole('button', { name: 'افزایش تعداد' }));

    // 2 in the cart proves the stepper wrote through `setQuantity`, not local state.
    const viewCart = await screen.findByRole('link', { name: /مشاهده سبد خرید/ });
    expect(viewCart.textContent).toContain('۲');

    await user.click(screen.getByRole('button', { name: 'کاهش تعداد' }));
    expect(
      screen.getByRole('link', { name: /مشاهده سبد خرید/ }).textContent,
    ).toContain('۱');

    const increase = screen.getByRole('button', { name: 'افزایش تعداد' });
    const decrease = screen.getByRole('button', { name: 'کاهش تعداد' });
    const stepper = increase.parentElement as HTMLElement;
    expect(within(stepper).getAllByRole('button')).toEqual([increase, decrease]);
    expect(stepper).toHaveClass('flex-row');
    expect(increase).toHaveClass('shrink-0');
    expect(decrease).toHaveClass('shrink-0');

    // The last unit is never removed from the detail page — that stays a cart action.
    expect(screen.getByRole('button', { name: 'کاهش تعداد' })).toBeDisabled();
  });

  it('makes the sold-out primary action a back-in-stock toggle that rolls back on failure', async () => {
    getMock.mockImplementation(
      async (path) =>
        ({
          data:
            path === '/api/v1/storefront/{shopSlug}/products/{id}'
              ? { ...product, stock: 0 }
              : { ...shop, wishlistEnabled: true, webMode: false },
          response: new Response(),
        }) as never,
    );

    const user = userEvent.setup();
    renderProductDetail(undefined, { wishlistEnabled: true, webMode: false });

    // 3.2 — a sold-out product's primary action is the notification, not a dead button.
    const toggle = await screen.findByTestId('pdp-back-in-stock');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveTextContent('خبرم کن موجود شد');
    expect(screen.queryByRole('button', { name: 'افزودن به سبد' })).toBeNull();
    // Exactly one «ناموجود» for the whole viewport: the notice block owns it.
    expect(screen.getAllByText('ناموجود')).toHaveLength(1);

    postMock.mockResolvedValueOnce(
      ({
        data: { subscribed: true },
        response: new Response(JSON.stringify({ subscribed: true }), { status: 201 }),
      }) as never,
    );
    await user.click(toggle);
    const waiting = await screen.findByTestId('pdp-back-in-stock');
    // Optimistic: the bar flips before the response is read.
    expect(waiting).toHaveAttribute('aria-pressed', 'true');
    expect(waiting).toHaveTextContent('در صف اطلاع‌رسانی — لغو');

    deleteMock.mockResolvedValueOnce(
      ({ data: { subscribed: false }, response: new Response('{}', { status: 200 }) }) as never,
    );
    await user.click(waiting);
    expect(await screen.findByTestId('pdp-back-in-stock')).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    // A refused write rolls the toggle back instead of leaving a lie on screen.
    postMock.mockRejectedValueOnce(new Error('offline'));
    await user.click(screen.getByTestId('pdp-back-in-stock'));
    const rolledBack = await screen.findByTestId('pdp-back-in-stock');
    expect(rolledBack).toHaveAttribute('aria-pressed', 'false');
    expect(rolledBack).toHaveTextContent('خبرم کن موجود شد');
    expect(await screen.findByRole('status')).toHaveTextContent('ثبت نشد؛ دوباره تلاش کنید.');
  });

  it('explains the two back-in-stock refusals with their own copy, not «failed»', async () => {
    getMock.mockImplementation(
      async (path) =>
        ({
          data:
            path === '/api/v1/storefront/{shopSlug}/products/{id}'
              ? { ...product, stock: 0 }
              : { ...shop, wishlistEnabled: true, webMode: false },
          response: new Response(),
        }) as never,
    );

    const user = userEvent.setup();
    renderProductDetail(undefined, { wishlistEnabled: true, webMode: false });
    const toggle = await screen.findByTestId('pdp-back-in-stock');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    // 409 `product_in_stock` — BackInStockService refuses a bell for a buyable product.
    postMock.mockResolvedValueOnce(
      ({
        error: { code: 'product_in_stock', status: 409 },
        response: new Response('{}', { status: 409 }),
      }) as never,
    );
    await user.click(toggle);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'این کالا موجود است؛ نیازی به اعلان نیست. همین حالا می‌توانید بخرید.',
    );

    // 422 `product_not_available` — withdrawn from sale, so no notification can fire.
    postMock.mockResolvedValueOnce(
      ({
        error: { code: 'product_not_available', status: 422 },
        response: new Response('{}', { status: 422 }),
      }) as never,
    );
    await user.click(screen.getByTestId('pdp-back-in-stock'));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'این کالا دیگر برای فروش عرضه نمی‌شود؛ اعلان موجودی هم ثبت نمی‌شود.',
      ),
    );
    // The toggle never claims a subscription the server refused.
    expect(screen.getByTestId('pdp-back-in-stock')).toHaveAttribute('aria-pressed', 'false');
  });

  it('marks a saved product with the danger token, not a neutral heart', () => {
    const { rerender } = render(
      <FavoriteHeart pressed={false} label="افزودن به علاقه‌مندی‌ها" onToggle={() => {}} />,
    );
    const idle = screen.getByRole('button', { name: 'افزودن به علاقه‌مندی‌ها' });
    // Light mode is the default test theme: unsaved is neutral, not tinted.
    expect(idle).not.toHaveClass('text-destructive');
    expect(idle.querySelector('svg')).toHaveAttribute('fill', 'none');

    rerender(<FavoriteHeart pressed label="حذف از علاقه‌مندی‌ها" onToggle={() => {}} />);
    const saved = screen.getByRole('button', { name: 'حذف از علاقه‌مندی‌ها' });
    // 3.3 — the danger token is what makes «saved» readable without relying on the
    // Telegram theme's accent, which several clients map to a near-invisible grey.
    expect(saved).toHaveAttribute('aria-pressed', 'true');
    expect(saved).toHaveClass('text-destructive');
    expect(saved.querySelector('svg')).toHaveAttribute('fill', 'currentColor');
  });
});

describe('StorefrontProductDetailPage breadcrumb (v0.3.0-a1 item 1)', () => {
  const categoryPath = [
    {
      id: 'cat-clothing',
      name: 'پوشاک',
      nameEn: 'Clothing',
      slug: 'clothing',
      sortOrder: 0,
      parentCategoryId: null,
    },
    {
      id: 'cat-shoes',
      name: 'کفش',
      nameEn: 'Shoes',
      slug: 'shoes',
      sortOrder: 0,
      parentCategoryId: 'cat-clothing',
    },
    {
      id: 'cat-sneakers',
      name: 'کتانی',
      nameEn: 'Sneakers',
      slug: 'sneakers',
      sortOrder: 10,
      parentCategoryId: 'cat-shoes',
    },
  ];

  function mockProductWith(patch: Record<string, unknown>) {
    getMock.mockImplementation(
      async () =>
        ({
          data: { ...product, ...patch },
          response: new Response(),
        }) as never,
    );
  }

  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    getMock.mockReset();
  });

  it('renders categoryPath root-first, root → leaf, above the title', async () => {
    mockProductWith({ categoryPath });
    renderProductDetail();

    const heading = await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    const nav = screen.getByRole('navigation', { name: 'مسیر دسته‌بندی' });

    // Above the title in reading order.
    expect(nav.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const items = within(nav).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.textContent?.replace(/\s|\//g, ''))).toEqual([
      'پوشاک',
      'کفش',
      'کتانی',
    ]);

    // Ancestors are plain text, the leaf is emphasised; no anchor is invented.
    expect(within(nav).queryAllByRole('link')).toHaveLength(0);
    expect(nav.querySelectorAll('a')).toHaveLength(0);
    const ancestor = within(items[0] as HTMLElement).getByText('پوشاک');
    expect(ancestor).toHaveClass('text-caption');
    expect(ancestor).toHaveClass('text-muted-foreground');
    const leaf = within(items[2] as HTMLElement).getByText('کتانی');
    expect(leaf).toHaveClass('text-label');
    expect(leaf).toHaveClass('text-foreground');
    expect(leaf).not.toHaveClass('text-caption');
  });

  it('truncates long category names instead of wrapping the crumbs into the price', async () => {
    const longName = 'پوشاک مردانه و زنانه با نام بسیار طولانی که باید کوتاه شود';
    mockProductWith({
      categoryPath: [{ ...categoryPath[0], name: longName }],
    });
    renderProductDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const nav = screen.getByRole('navigation', { name: 'مسیر دسته‌بندی' });
    const crumb = within(nav).getByText(longName);
    expect(crumb).toHaveClass('truncate');
    // The row itself never wraps; truncation happens inside one nowrap line.
    const row = nav.querySelector('ol') as HTMLElement;
    expect(row.className).not.toContain('flex-wrap');
    expect(row).toHaveClass('overflow-hidden');
    // The full name is still the text node — no server string is truncated in data.
    expect(crumb).toHaveTextContent(longName);
  });

  it('renders no breadcrumb at all when categoryPath is empty', async () => {
    mockProductWith({ categoryPath: [] });
    renderProductDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.queryByRole('navigation', { name: 'مسیر دسته‌بندی' })).toBeNull();
  });
});

describe('StorefrontProductDetailPage low-stock badge (v0.3.0-a1 item 4)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    getMock.mockReset();
  });

  function mockStock(stock: number) {
    getMock.mockImplementation(
      async () =>
        ({
          data: { ...product, stock },
          response: new Response(),
        }) as never,
    );
  }

  it('uses the shop threshold and the digit-free copy when counts are off', async () => {
    mockStock(3);
    renderProductDetail(undefined, { lowStockThreshold: 3, showStockCount: false });

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const lowBadge = screen.getByTestId('pdp-low-stock-badge');
    expect(lowBadge).toHaveTextContent('موجودی محدود');
    expect(lowBadge.querySelector('span.rounded-full')).toBeNull();
    expect(lowBadge.textContent).not.toMatch(/[0-9۰-۹]/);
    expect(lowBadge).toHaveClass('bg-warning-soft');
    // It sits in the availability row beside «موجود».
    expect(within(lowBadge.parentElement as HTMLElement).getByText('موجود')).toBeInTheDocument();
  });

  it('repeats the exact count when the shop opted in', async () => {
    mockStock(5);
    renderProductDetail(undefined, { lowStockThreshold: 5, showStockCount: true });

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.getByTestId('pdp-low-stock-badge')).toHaveTextContent('فقط ۵ عدد');
  });

  it('renders no low-stock chip above the threshold or when threshold is 0', async () => {
    mockStock(6);
    const aboveThreshold = renderProductDetail(undefined, {
      lowStockThreshold: 5,
      showStockCount: false,
    });
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    expect(screen.queryByTestId('pdp-low-stock-badge')).toBeNull();
    aboveThreshold.unmount();

    mockStock(1);
    renderProductDetail(undefined, { lowStockThreshold: 0, showStockCount: false });
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    expect(screen.queryByTestId('pdp-low-stock-badge')).toBeNull();
  });

  it('keeps the destructive out-of-stock state and adds no low-stock chip at stock 0', async () => {
    mockStock(0);
    renderProductDetail(undefined, { lowStockThreshold: 10, showStockCount: true });

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.queryByTestId('pdp-low-stock-badge')).toBeNull();
    expect(screen.queryByText('فقط ۰ عدد')).toBeNull();
    expect(screen.getAllByText('ناموجود').length).toBeGreaterThan(0);
  });

  it('turns the buy bar into the Telegram order deep link in web mode (ADR-0015 §4)', async () => {
    mockStock(5);
    setMiniAppBaseLink('https://t.me/example_bot/shop');
    renderProductDetail(undefined, { webMode: true });

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    const cta = await screen.findByTestId('product-order-telegram');
    // The link comes from `buildProductMiniAppLink`, never from a `t.me` literal here.
    expect(cta).toHaveAttribute(
      'href',
      'https://t.me/example_bot/shop?startapp=shop_demo-shop__p_short1',
    );
    expect(cta).toHaveAttribute('rel', 'noopener noreferrer');
    expect(cta).toHaveTextContent('ثبت سفارش در تلگرام');

    // No cart control survives: the visitor can never reach a 401 checkout.
    expect(screen.queryByRole('button', { name: /افزودن به سبد/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /سبد خرید/ })).toBeNull();
    expect(apiClient.POST).not.toHaveBeenCalled();
  });

  it('renders the web-mode CTA inert when the deep link cannot be resolved yet', async () => {
    mockStock(5);
    setMiniAppBaseLink(null);
    renderProductDetail(undefined, { webMode: true });

    const cta = await screen.findByRole('button', { name: /ثبت سفارش در تلگرام/ });
    expect(cta).toBeDisabled();
    expect(screen.queryByTestId('product-order-telegram')).toBeNull();
  });
});
