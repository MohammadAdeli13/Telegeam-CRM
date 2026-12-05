import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { StorefrontAboutPage } from '@/features/storefront/StorefrontAboutPage';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { components } from '@/types/api';

/**
 * W3-5 frontend — `/s/:slug/about`, extended for W6-8.
 *
 * The page reads the shop from the outlet context (`['storefront-shop', slug]`
 * is the only source), renders each merchant-authored block only when it has a
 * value, and shows the shared empty state when nothing is published. Copy must
 * never be truncated: this is content the buyer came to read.
 *
 * W6-8 pins the structured contact block: one real `https://t.me/<handle>`
 * button per support account (the first keeps `about-support`, the label sits
 * under it and disappears when null), actionable anchors for phone (`tel:`),
 * email (`mailto:`), channel and Instagram, a website only when it is absolute
 * `https://`, and working hours/address as labelled rows inside the one
 * «راه‌های ارتباطی» card. Machine values are LTR + isolated.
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
  supportTelegramAccounts: [{ label: 'پشتیبانی فروش', username: 'noor_support' }],
  supportPhone: '09121234567',
  supportEmail: 'support@noor.example',
  telegramChannel: 'noor_gallery',
  instagram: 'noor.gallery',
  website: 'https://noor.example',
  workingHours: 'شنبه تا پنجشنبه، ۹ تا ۱۸',
  shopAddress: 'تهران، خیابان انقلاب، پلاک ۴۵',
  shippingNote: 'ارسال تهران ۲۴ ساعته است.',
  customFields: [
    { key: 'address', value: 'تهران، خیابان ولیعصر، پلاک ۱۲۸' },
    { key: 'phone', value: '+982****5678' },
  ],
};

/** Every structured field absent — the pre-W6-8 shop shape. */
const NO_CONTACT = {
  supportTelegram: null,
  supportTelegramAccounts: [],
  supportPhone: null,
  supportEmail: null,
  telegramChannel: null,
  instagram: null,
  website: null,
  workingHours: null,
  shopAddress: null,
} satisfies Partial<StorefrontShop>;

function renderAbout(shop: Partial<StorefrontShop>) {
  const payload = { ...baseShop, ...shop } as StorefrontShop;
  function LayoutStub() {
    return <Outlet context={payload} />;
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
    renderAbout({});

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
    const phone = screen.getByText('+982****5678');
    expect(phone).toHaveAttribute('dir', 'ltr');

    // No error surface and no skeleton on a fully populated shop.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('about-empty')).toBeNull();
  });

  it('falls back to the empty state when every merchant block is empty', () => {
    renderAbout({
      ...NO_CONTACT,
      storeBio: null,
      shippingNote: null,
      customFields: [],
    });

    const empty = screen.getByTestId('about-empty');
    expect(
      within(empty).getByRole('heading', { name: 'هنوز معرفی‌ای ثبت نشده' }),
    ).toBeInTheDocument();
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
      storeBio: '   ',
      supportTelegram: '',
      supportTelegramAccounts: [{ label: ' ', username: '  ' }],
      supportPhone: ' ',
      supportEmail: ' ',
      telegramChannel: ' ',
      instagram: ' ',
      website: ' ',
      workingHours: ' ',
      shopAddress: ' ',
      shippingNote: ' ',
      customFields: [{ key: 'address', value: '  ' }],
    });

    expect(screen.getByTestId('about-empty')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'نور گالری' })).toBeInTheDocument();
  });
});

describe('StorefrontAboutPage support accounts (W6-8)', () => {
  it('renders every account as its own t.me button with the label beside it', () => {
    renderAbout({
      supportTelegramAccounts: [
        { label: 'پشتیبانی فروش', username: 'noor_support' },
        { label: 'پشتیبانی فنی', username: 'noor_tech' },
      ],
      supportTelegram: 'noor_support',
    });

    const supportCard = screen.getByRole('heading', { level: 2, name: 'پشتیبانی' })
      .parentElement as HTMLElement;
    const links = within(supportCard).getAllByRole('link');
    const [firstLink, secondLink] = links;
    if (!firstLink || !secondLink) {
      throw new Error('expected two support account buttons');
    }
    expect(links).toHaveLength(2);
    expect(firstLink).toHaveAttribute('href', 'https://t.me/noor_support');
    expect(secondLink).toHaveAttribute('href', 'https://t.me/noor_tech');

    // The audit fixture pins the marker on the FIRST account button only.
    expect(firstLink).toHaveAttribute('data-testid', 'about-support');
    expect(secondLink).not.toHaveAttribute('data-testid');

    // Each label (the merchant's role text) renders next to/below its button.
    expect(within(supportCard).getByText('پشتیبانی فروش')).toBeInTheDocument();
    expect(within(supportCard).getByText('پشتیبانی فنی')).toBeInTheDocument();

    // Handles stay LTR-isolated machine values.
    const techHandle = within(secondLink).getByText('@noor_tech');
    expect(techHandle).toHaveAttribute('dir', 'ltr');
    expect(techHandle.className).toContain('[unicode-bidi:isolate]');
  });

  it('omits the label line when it is null and still renders the button', () => {
    renderAbout({
      supportTelegramAccounts: [{ label: null, username: 'noor_support' }],
      supportTelegram: 'noor_support',
    });

    const supportCard = screen.getByRole('heading', { level: 2, name: 'پشتیبانی' })
      .parentElement as HTMLElement;
    const link = within(supportCard).getByRole('link');
    expect(link).toHaveAttribute('href', 'https://t.me/noor_support');
    expect(link).toHaveAttribute('data-testid', 'about-support');
    // No empty label paragraph is rendered under the button.
    expect(within(supportCard).queryByText('پشتیبانی فروش')).toBeNull();
  });

  it('treats an absent supportTelegramAccounts as absent and falls back to the legacy handle', () => {
    const legacyShop: Partial<StorefrontShop> = { ...baseShop };
    delete legacyShop.supportTelegramAccounts;

    renderAbout({ ...NO_CONTACT, ...legacyShop, supportTelegram: 'noor_support' });

    const supportCard = screen.getByRole('heading', { level: 2, name: 'پشتیبانی' })
      .parentElement as HTMLElement;
    const link = within(supportCard).getByRole('link');
    expect(link).toHaveAttribute('href', 'https://t.me/noor_support');
    expect(link).toHaveAttribute('data-testid', 'about-support');
  });
});

describe('StorefrontAboutPage contact channels (W6-8)', () => {
  it('renders phone/email as tel: and mailto: anchors and channel/instagram as profile links', () => {
    renderAbout({});

    expect(screen.getByRole('heading', { level: 2, name: 'راه‌های ارتباطی' })).toBeInTheDocument();

    expect(screen.getByRole('link', { name: /09121234567/ })).toHaveAttribute(
      'href',
      'tel:09121234567',
    );
    expect(screen.getByRole('link', { name: /support@noor\.example/ })).toHaveAttribute(
      'href',
      'mailto:support@noor.example',
    );
    expect(screen.getByRole('link', { name: /@noor_gallery/ })).toHaveAttribute(
      'href',
      'https://t.me/noor_gallery',
    );
    expect(screen.getByRole('link', { name: /@noor\.gallery/ })).toHaveAttribute(
      'href',
      'https://instagram.com/noor.gallery',
    );
    expect(screen.getByRole('link', { name: /وب‌سایت/ })).toHaveAttribute(
      'href',
      'https://noor.example',
    );

    // External web destinations open in a new tab without leaking the referrer.
    const website = screen.getByRole('link', { name: /وب‌سایت/ });
    expect(website).toHaveAttribute('target', '_blank');
    expect(website).toHaveAttribute('rel', 'noopener noreferrer');

    // Working hours and the shop address are labelled rows, not links.
    const contactCard = screen.getByRole('heading', { level: 2, name: 'راه‌های ارتباطی' })
      .parentElement as HTMLElement;
    expect(within(contactCard).getByText('ساعات پاسخگویی')).toBeInTheDocument();
    expect(within(contactCard).getByText('شنبه تا پنجشنبه، ۹ تا ۱۸')).toBeInTheDocument();
    expect(within(contactCard).getByText('آدرس فروشگاه')).toBeInTheDocument();
    expect(within(contactCard).getByText('تهران، خیابان انقلاب، پلاک ۴۵')).toBeInTheDocument();
    // Working hours and address are rows, never actionable links.
    expect(within(contactCard).queryByRole('link', { name: /انقلاب/ })).toBeNull();
  });

  it('renders no website anchor unless the value is an absolute https URL', () => {
    renderAbout({ website: 'http://noor.example' });

    expect(screen.queryByRole('link', { name: /http:\/\/noor\.example/ })).toBeNull();
    expect(screen.queryByText('http://noor.example')).toBeNull();
    expect(screen.queryByRole('link', { name: /وب‌سایت/ })).toBeNull();
  });

  it('normalises a pasted Instagram URL to its handle', () => {
    renderAbout({ instagram: 'https://instagram.com/noor.gallery/' });

    expect(screen.getByRole('link', { name: /@noor\.gallery/ })).toHaveAttribute(
      'href',
      'https://instagram.com/noor.gallery',
    );
  });

  it('keeps the contact card out of the page when no channel is filled', () => {
    renderAbout({ ...NO_CONTACT });

    expect(screen.queryByRole('heading', { level: 2, name: 'راه‌های ارتباطی' })).toBeNull();
    // The bio alone keeps the page out of the empty state.
    expect(screen.queryByTestId('about-empty')).toBeNull();
  });
});
