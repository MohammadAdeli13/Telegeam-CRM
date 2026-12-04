import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { StorefrontAboutPage } from '@/features/storefront/StorefrontAboutPage';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { components } from '@/types/api';

/**
 * W3-5 frontend — `/s/:slug/about`.
 *
 * The page reads the shop from the outlet context (`['storefront-shop', slug]`
 * is the only source), renders each merchant-authored block only when it has a
 * value, and shows the shared empty state when all four are missing. Copy must
 * never be truncated: this is content the buyer came to read.
 */
type StorefrontShop = components['schemas']['StorefrontShopDto'];

const baseShop: StorefrontShop = {
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'noor-gallery',
  name: 'نور گالری',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  requireOrderApproval: false,
  showStockCount: false,
  enableCardToCard: true,
  enablePayOnDelivery: true,
  cardNumber: null,
  cardHolderName: null,
  bankName: null,
  paymentExpiryMinutes: 60,
  miniAppUrl: null,
  storeBio: 'قهوه تازه از سال ۱۳۹۸.',
  supportTelegram: 'noor_support',
  shippingNote: 'ارسال تهران ۲۴ ساعته است.',
  customFields: [
    { key: 'address', value: 'تهران، خیابان ولیعصر، پلاک ۱۲۸' },
    { key: 'phone', value: '+982112345678' },
  ],
};

function renderAbout(shop: StorefrontShop) {
  function LayoutStub() {
    return <Outlet context={shop} />;
  }
  return render(
    <MemoryRouter initialEntries={['/s/noor-gallery/about']}>
      <Routes>
        <Route path="/s/:shopSlug" element={<LayoutStub />}>
          <Route path="about" element={<StorefrontAboutPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  setAppLanguage('fa');
});

describe('StorefrontAboutPage (W3-5)', () => {
  it('renders the header, bio, support link, shipping note and every custom field', () => {
    renderAbout(baseShop);

    // Header: the accessible page title is the shop name, and the logo falls back
    // to the Store tile (decorative — no name duplication in the a11y tree).
    expect(screen.getByRole('heading', { level: 1, name: 'نور گالری' })).toBeInTheDocument();
    expect(screen.getByText('معرفی و ارتباط با فروشگاه')).toBeInTheDocument();

    // Bio — client copy, so it must render in full, never `truncate`d.
    const bio = screen.getByText('قهوه تازه از سال ۱۳۹۸.');
    expect(bio).toHaveClass('whitespace-pre-line');
    expect(bio.className).not.toContain('truncate');

    // Support — a real t.me link whose accessible name carries the handle, with
    // the handle itself isolated LTR inside the RTL page.
    expect(screen.getByRole('heading', { level: 2, name: 'پشتیبانی' })).toBeInTheDocument();
    const support = screen.getByRole('link', { name: /noor_support/ });
    expect(support).toHaveAttribute('href', 'https://t.me/noor_support');
    const handle = within(support).getByText('@noor_support');
    expect(handle).toHaveAttribute('dir', 'ltr');
    expect(handle.className).toContain('[unicode-bidi:isolate]');

    // Shipping note — its own muted card.
    expect(screen.getByRole('heading', { level: 2, name: 'ارسال و تحویل' })).toBeInTheDocument();
    expect(screen.getByText('ارسال تهران ۲۴ ساعته است.')).toBeInTheDocument();

    // Custom fields — key as label, value wrapping (no truncation), machine-shaped
    // values isolated LTR.
    expect(screen.getByRole('heading', { level: 2, name: 'اطلاعات فروشگاه' })).toBeInTheDocument();
    const address = screen.getByText('تهران، خیابان ولیعصر، پلاک ۱۲۸');
    expect(address.className).not.toContain('truncate');
    expect(screen.getByText('address')).toBeInTheDocument();
    expect(screen.getByText('phone')).toBeInTheDocument();
    const phone = screen.getByText('+982112345678');
    expect(phone).toHaveAttribute('dir', 'ltr');

    // No error surface and no skeleton on a fully populated shop.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('about-empty')).toBeNull();
  });

  it('falls back to the empty state when all four merchant blocks are empty', () => {
    renderAbout({
      ...baseShop,
      storeBio: null,
      supportTelegram: null,
      shippingNote: null,
      customFields: [],
    });

    const empty = screen.getByTestId('about-empty');
    expect(within(empty).getByRole('heading', { name: 'هنوز معرفی‌ای ثبت نشده' })).toBeInTheDocument();
    expect(
      within(empty).getByText(
        'فروشگاه هنوز معرفی، توضیحات ارسال یا راه ارتباطی ثبت نکرده است.',
      ),
    ).toBeInTheDocument();

    // The header still identifies the shop; nothing else is invented.
    expect(screen.getByRole('heading', { level: 1, name: 'نور گالری' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /noor_support/ })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('treats whitespace-only values as empty and still shows the shop header', () => {
    renderAbout({
      ...baseShop,
      storeBio: '   ',
      supportTelegram: '',
      shippingNote: ' ',
      customFields: [{ key: 'address', value: '  ' }],
    });

    expect(screen.getByTestId('about-empty')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'نور گالری' })).toBeInTheDocument();
  });
});
