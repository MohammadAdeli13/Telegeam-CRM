import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { StorefrontAboutPage } from '@/features/storefront/StorefrontAboutPage';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import {
  storefrontShopFixture,
  type StorefrontShopDto as StorefrontShop,
} from './helpers/storefront-fixtures';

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
const baseShop: StorefrontShop = storefrontShopFixture({
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'noor-gallery',
  name: 'نور گالری',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  requireOrderApproval: false,
  showStockCount: false,
  lowStockThreshold: 5,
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
  supportPhones: [],
  supportEmail: 'support@noor.example',
  supportEmails: [],
  telegramChannel: 'noor_gallery',
  telegramChannels: [],
  instagram: 'noor.gallery',
  instagrams: [],
  website: 'https://noor.example',
  websites: [],
  workingHours: 'شنبه تا پنجشنبه، ۹ تا ۱۸',
  shopAddress: 'تهران، خیابان انقلاب، پلاک ۴۵',
  shippingNote: 'ارسال تهران ۲۴ ساعته است.',
  customFields: [
    { key: 'address', value: 'تهران، خیابان ولیعصر، پلاک ۱۲۸' },
    { key: 'phone', value: '+982****5678' },
  ],
});

/** Every structured field absent — the pre-W6-8 shop shape. */
const NO_CONTACT = {
  supportTelegram: null,
  supportTelegramAccounts: [],
  supportPhone: null,
  supportPhones: [],
  supportEmail: null,
  supportEmails: [],
  telegramChannel: null,
  telegramChannels: [],
  instagram: null,
  instagrams: [],
  website: null,
  websites: [],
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
    expect(within(contactCard).getByText('ساعات پاسخ‌گویی')).toBeInTheDocument();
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

describe('StorefrontAboutPage support account labels (W7-4)', () => {
  it('renders the label inside its own button, on the CTA title row with the handle', () => {
    renderAbout({
      supportTelegramAccounts: [
        { label: 'پشتیبانی فروش', username: 'noor_support' },
        { label: 'پشتیبانی فنی', username: 'noor_tech' },
      ],
      supportTelegram: 'noor_support',
    });

    const first = screen.getByTestId('about-support');
    const label = within(first).getByText('پشتیبانی فروش');
    const handle = within(first).getByText('@noor_support');

    // The label belongs to THIS button (not a paragraph below it) and shares the
    // title row with the handle. W8-8 splits the row into two balanced ends:
    // icon + label at the start, handle at the end (left in RTL).
    expect(first).toContainElement(label);
    expect(first).toHaveClass('justify-between');
    const rowSpan = label.parentElement as HTMLElement;
    expect(rowSpan).toContainElement(label);
    expect(rowSpan.querySelector('svg')).not.toBeNull();
    // The handle is the row's second child, NOT nested inside the icon+label run.
    expect(rowSpan).not.toContainElement(handle);
    expect(handle.parentElement).toBe(first);
    expect(first.lastElementChild).toBe(handle);
    expect(handle).toHaveAttribute('dir', 'ltr');
    expect(handle.className).toContain('[unicode-bidi:isolate]');

    // Each button is its own ≥44px target and keeps the label + handle in its name.
    expect(first).toHaveClass('min-h-11');
    expect(first).toHaveAccessibleName(/پشتیبانی فروش/);
    expect(first).toHaveAccessibleName(/noor_support/);

    // The second account's label is inside the second button, never the first.
    const links = screen.getAllByRole('link', { name: /noor_tech/ });
    expect(links).toHaveLength(1);
    expect(within(links[0] as HTMLElement).getByText('پشتیبانی فنی')).toBeInTheDocument();
  });
});

describe('StorefrontAboutPage multi-value channels (W7-1/W7-5)', () => {
  it('renders every entry of every channel, each one independently actionable', () => {
    renderAbout({
      supportPhones: ['09121234567', '02188776655'],
      supportEmails: ['sales@noor.example', 'support@noor.example'],
      telegramChannels: ['noor_gallery', 'noor_offers'],
      instagrams: ['noor.gallery', 'noor.cafe'],
      websites: ['https://noor.example', 'https://shop.noor.example'],
    });

    // Phone — one tel: per value, Latin digits in the href.
    expect(screen.getByRole('link', { name: /09121234567/ })).toHaveAttribute(
      'href',
      'tel:09121234567',
    );
    expect(screen.getByRole('link', { name: /02188776655/ })).toHaveAttribute(
      'href',
      'tel:02188776655',
    );
    // E-mail — one mailto: per value.
    expect(screen.getByRole('link', { name: /sales@noor\.example/ })).toHaveAttribute(
      'href',
      'mailto:sales@noor.example',
    );
    expect(screen.getByRole('link', { name: /support@noor\.example/ })).toHaveAttribute(
      'href',
      'mailto:support@noor.example',
    );
    // Telegram channel and Instagram — one profile link per handle.
    expect(screen.getByRole('link', { name: /@noor_gallery/ })).toHaveAttribute(
      'href',
      'https://t.me/noor_gallery',
    );
    expect(screen.getByRole('link', { name: /@noor_offers/ })).toHaveAttribute(
      'href',
      'https://t.me/noor_offers',
    );
    expect(screen.getByRole('link', { name: /@noor\.gallery/ })).toHaveAttribute(
      'href',
      'https://instagram.com/noor.gallery',
    );
    expect(screen.getByRole('link', { name: /@noor\.cafe/ })).toHaveAttribute(
      'href',
      'https://instagram.com/noor.cafe',
    );
    // Website — both absolute https URLs, in a new tab.
    const shopSite = screen.getByRole('link', { name: /shop\.noor\.example/ });
    expect(shopSite).toHaveAttribute('href', 'https://shop.noor.example');
    expect(shopSite).toHaveAttribute('target', '_blank');
  });

  it('lists the values under the title, isolated LTR and never truncated', () => {
    renderAbout({ supportPhones: ['09121234567', '02188776655'] });

    const contactCard = screen.getByRole('heading', { level: 2, name: 'راه‌های ارتباطی' })
      .parentElement as HTMLElement;

    // The icon is centred with the title in one row (not floating between two lines).
    const title = within(contactCard).getByText('تماس تلفنی');
    const titleRow = title.parentElement as HTMLElement;
    expect(titleRow).toHaveClass('items-center');
    expect(titleRow.querySelector('svg')).not.toBeNull();
    expect(title.className).toContain('text-start');

    // Values render BELOW that title, one line each, as isolated LTR machine values.
    const values = within(contactCard).getAllByText(/^(0\d+)$/);
    expect(values).toHaveLength(2);
    for (const value of values) {
      expect(value.tagName).toBe('BDI');
      expect(value).toHaveAttribute('dir', 'ltr');
      expect(value.className).toContain('[unicode-bidi:isolate]');
      expect(value.className).toContain('break-words');
      // W8-8 — the value owns the row and its LTR start is the left edge.
      expect(value.className).toContain('flex-1');
      expect(value.className).toContain('text-start');
      expect(value.className).not.toContain('truncate');
      expect(value.className).not.toContain('break-all');
    }
    expect(within(titleRow).queryByText(/^(0\d+)$/)).toBeNull();
  });

  it('never renders a stored non-https website entry', () => {
    renderAbout({ websites: ['javascript:alert(1)', 'http://noor.example'] });

    expect(screen.queryByRole('link', { name: /javascript/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /http:\/\/noor\.example/ })).toBeNull();
  });
});

describe('StorefrontAboutPage alignment (W8-8)', () => {
  it('keeps icon + title at the start and the handle at the end of a support row', () => {
    renderAbout({});

    const row = screen.getByTestId('about-support');
    expect(row).toHaveClass('justify-between');
    // Start run: the icon and the merchant label, in that order.
    const startRun = row.firstElementChild as HTMLElement;
    expect(startRun.tagName).toBe('SPAN');
    expect(startRun.querySelector('svg')).not.toBeNull();
    expect(within(startRun).getByText('پشتیبانی فروش')).toBeInTheDocument();
    // End run: the bare handle, an isolated LTR machine value on the left edge.
    const handle = within(row).getByText('@noor_support');
    expect(row.lastElementChild).toBe(handle);
    expect(handle).toHaveAttribute('dir', 'ltr');
    expect(handle.className).toContain('[unicode-bidi:isolate]');
    // v0.3.0-b6 (P1-27): a long @handle must wrap instead of pushing the row,
    // so the callback trades `shrink-0` for `min-w-0` + `break-words`.
    expect(handle.className).toContain('min-w-0');
    expect(handle.className).toContain('break-words');
  });

  it('left-aligns every contact value inside a full-width LTR row', () => {
    renderAbout({
      supportPhones: ['09121234567', '02188776655'],
      supportEmails: ['sales@noor.example', 'support@noor.example'],
    });

    for (const [pattern, value] of [
      [/09121234567/, '09121234567'],
      [/02188776655/, '02188776655'],
      [/sales@noor\.example/, 'sales@noor.example'],
      [/support@noor\.example/, 'support@noor.example'],
    ] as const) {
      const link = screen.getByRole('link', { name: pattern });
      expect(link).toHaveClass('w-full');
      expect(link).toHaveClass('min-h-11');

      const run = within(link).getByText(value);
      expect(run).toHaveAttribute('dir', 'ltr');
      expect(run.className).toContain('text-start');
      expect(run.className).toContain('flex-1');
      expect(run.className).toContain('break-words');
      expect(run.className).not.toContain('truncate');
    }
  });
});

describe('StorefrontAboutPage logo frame (W7-6)', () => {
  it('uses the emitted size-16 frame with no breakpoint variant', () => {
    renderAbout({ logoUrl: 'https://cdn.noor.example/logo.png' });

    const logo = document.querySelector('header img') as HTMLImageElement;
    const frame = logo.parentElement as HTMLElement;
    expect(frame).toHaveClass('size-16');
    expect(frame).toHaveClass('rounded-control');
    // Built at runtime on purpose: Tailwind's scanner reads source text, so writing the
    // forbidden utility literally here would make it emit the selector this test forbids.
    const forbiddenStep = ['size', '20'].join('-');
    const forbiddenBreakpoint = ['sm', 'size-'].join(':');
    expect(frame.className).not.toContain(forbiddenStep);
    expect(frame.className).not.toContain(forbiddenBreakpoint);
    expect(logo).toHaveClass('object-cover');

    // The title block keeps its own width rules so a long name wraps, never overflows.
    const heading = screen.getByRole('heading', { level: 1, name: 'نور گالری' });
    expect(heading).toHaveClass('break-words');
    expect(heading.parentElement).toHaveClass('min-w-0');
  });

  it('scales the placeholder icon inside the same frame', () => {
    renderAbout({ logoUrl: null });

    const header = screen
      .getByRole('heading', { level: 1, name: 'نور گالری' })
      .closest('header') as HTMLElement;
    const frame = header.firstElementChild as HTMLElement;
    expect(frame).toHaveClass('size-16');
    const icon = frame.querySelector('svg') as SVGElement;
    expect(icon.getAttribute('class')).toContain('size-8');
  });
});

describe('StorefrontAboutPage field typography (Wave 9 §3.6)', () => {
  it('uses the same label/value hierarchy as the contact cards for every info row', () => {
    renderAbout({});

    const contactCard = screen.getByRole('heading', { level: 2, name: 'راه‌های ارتباطی' })
      .parentElement as HTMLElement;

    // Field title: text-label (600) + foreground; value: text-body + muted.
    const hours = within(contactCard).getByText('ساعات پاسخ‌گویی');
    expect(hours.tagName).toBe('DT');
    expect(hours).toHaveClass('text-label');
    expect(hours).toHaveClass('text-foreground');
    expect(hours).not.toHaveClass('text-caption');

    const hoursValue = within(contactCard).getByText('شنبه تا پنجشنبه، ۹ تا ۱۸');
    const hoursRow = hoursValue.closest('dd');
    expect(hoursRow).not.toBeNull();
    expect(hoursRow).toHaveClass('text-body');
    expect(hoursRow).toHaveClass('text-muted-foreground');
  });

  it('no longer inverts the custom-field <dl> hierarchy', () => {
    renderAbout({});

    const key = screen.getByText('address');
    expect(key.tagName).toBe('DT');
    expect(key).toHaveClass('text-label');
    expect(key).toHaveClass('text-foreground');

    const value = screen.getByText('تهران، خیابان ولیعصر، پلاک ۱۲۸');
    const valueCell = value.closest('dd');
    expect(valueCell).not.toBeNull();
    expect(valueCell).toHaveClass('text-body');
    expect(valueCell).toHaveClass('text-muted-foreground');
    expect(valueCell).not.toHaveClass('text-foreground');

    // Machine-shaped custom values stay isolated LTR.
    const phone = screen.getByText('+982****5678');
    expect(phone).toHaveAttribute('dir', 'ltr');
    expect(phone.className).toContain('[unicode-bidi:isolate]');
  });
});
