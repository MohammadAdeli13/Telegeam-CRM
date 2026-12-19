import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { AuthPage } from '@/features/auth/AuthPage';
import { MerchantLayout } from '@/features/merchant/MerchantLayout';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
};

const shellSession = {
  accessToken: 'header.payload.signature-for-tests',
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'fa',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

function renderMerchantShell(pathname: string) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[pathname]}>
        <Routes>
          <Route path="/merchant" element={<MerchantLayout />}>
            <Route index element={<p>dashboard-stub</p>} />
            <Route path="products" element={<p>products-stub</p>} />
            <Route path="orders" element={<p>orders-stub</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

describe('App Shell i18n, RTL/LTR and Theme controls', () => {
  it('renders Persian RTL by default and switches cleanly to English LTR', async () => {
    setAppLanguage('fa');
    const user = userEvent.setup();

    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter>
          <AuthPage />
        </MemoryRouter>
      </AppProviders>,
    );

    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('fa');
    expect(screen.getByRole('heading', { level: 1, name: 'JARAS' })).toBeInTheDocument();

    const langButton = screen.getByRole('button', { name: 'تغییر زبان' });
    await user.click(langButton);

    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.lang).toBe('en');
    expect(screen.getByText('JARAS')).toBeInTheDocument();
  });
});

describe('Merchant shell navigation (v0.2.5 Wave 3B)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    setSession(shellSession);
  });

  it('marks the active route with aria-current and keeps both nav surfaces reachable', async () => {
    renderMerchantShell('/merchant/orders');
    await screen.findByText('orders-stub');

    const navLabels = screen
      .getAllByRole('navigation')
      .map((nav) => nav.getAttribute('aria-label'));
    expect(navLabels).toEqual(
      expect.arrayContaining(['منوی پنل فروشنده', 'منوی پنل در موبایل']),
    );

    const activeOrderLinks = screen.getAllByRole('link', { name: 'سفارش‌ها' });
    expect(activeOrderLinks.length).toBeGreaterThanOrEqual(2);
    for (const link of activeOrderLinks) {
      expect(link).toHaveAttribute('aria-current', 'page');
    }

    for (const link of screen.getAllByRole('link', { name: 'داشبورد' })) {
      expect(link).not.toHaveAttribute('aria-current');
    }

    const mobileNav = screen.getByRole('navigation', { name: 'منوی پنل در موبایل' });
    expect(mobileNav.className).toContain('safe-bottom');
    expect(mobileNav.className).toContain('fixed');
    for (const link of within(mobileNav).getAllByRole('link')) {
      expect(link.className).toContain('min-h-14');
      expect(link.querySelector('svg')).not.toBeNull();
    }

    const header = screen.getByRole('banner');
    expect(header.className).toContain('safe-top');
    expect(header.querySelector('.text-section-title')).not.toBeNull();
    expect(header.textContent).toContain('نور گالری');
    // W3-3: the header carries the shop identity — name over slug — and never the
    // current page/section name.
    expect(header.textContent).toContain('noor-gallery');
    expect(header.textContent).not.toContain('سفارش');
    expect(header.textContent).not.toContain('داشبورد');
    expect(document.body.textContent).not.toContain('/s/');
  });

  it('clamps horizontal overflow at the shell so a wide table can never push the page sideways (v0.8.1 §B1)', async () => {
    const { container } = renderMerchantShell('/merchant/orders');
    await screen.findByText('orders-stub');

    const shellRoot = container.firstElementChild as HTMLElement;
    for (const el of [
      shellRoot,
      screen.getByRole('main'),
      screen.getByRole('main').parentElement as HTMLElement,
    ]) {
      expect(el.className).toContain('min-w-0');
      expect(el.className).toContain('max-w-full');
      expect(el.className).toContain('overflow-x-clip');
    }
    // The reading-width cap stays as a child box — never on <main> itself.
    const contentBox = screen.getByRole('main').firstElementChild as HTMLElement;
    expect(contentBox.className).toContain('max-w-5xl');

    const mobileNav = screen.getByRole('navigation', { name: 'منوی پنل در موبایل' });
    for (const token of ['fixed', 'inset-x-0', 'bottom-0', 'w-full', 'max-w-full']) {
      expect(mobileNav.className).toContain(token);
    }
  });

  it('groups the desktop nav while the bottom bar stays a flat five-item row', async () => {
    renderMerchantShell('/merchant/products');
    await screen.findByText('products-stub');

    for (const group of ['نمای کلی', 'مدیریت فروش', 'حساب و تنظیمات']) {
      expect(screen.getByText(group)).toBeInTheDocument();
    }

    const mobileNav = screen.getByRole('navigation', { name: 'منوی پنل در موبایل' });
    expect(within(mobileNav).getAllByRole('link')).toHaveLength(5);

    const desktopNav = screen.getByRole('navigation', { name: 'منوی پنل فروشنده' });
    for (const link of within(desktopNav).getAllByRole('link')) {
      expect(link.className).toContain('min-h-11');
    }

    expect(
      within(desktopNav).getByRole('link', { name: 'محصولات' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('puts name and slug in one start-aligned column with the chevron beside it', async () => {
    renderMerchantShell('/merchant');
    await screen.findByText('dashboard-stub');

    const header = screen.getByRole('banner');
    const slugRun = within(header).getByText('noor-gallery');

    // W4-7 — `dir="ltr"` + the bidi isolate wrap ONLY the slug text...
    expect(slugRun.tagName).toBe('SPAN');
    expect(slugRun).toHaveAttribute('dir', 'ltr');
    expect(slugRun.className).toContain('[unicode-bidi:isolate]');

    // ...never the block that carries `text-start`.
    const slugBlock = slugRun.parentElement as HTMLElement;
    expect(slugBlock).not.toHaveAttribute('dir');
    expect(slugBlock.className).toContain('text-start');
    expect(slugBlock.className).not.toContain('[unicode-bidi:isolate]');

    // The name lives in that same start-aligned column.
    const columnBlock = slugBlock.parentElement as HTMLElement;
    expect(columnBlock.className).toContain('min-w-0');
    expect(columnBlock.className).toContain('text-start');
    expect(columnBlock.className).not.toContain('[unicode-bidi:isolate]');
    const name = within(columnBlock).getByText('نور گالری');
    expect(name.parentElement).toBe(columnBlock);

    // The dropdown chevron is a sibling of the column, not of the name row.
    const column = columnBlock.parentElement as HTMLElement;
    expect(column.querySelector(':scope > svg')).not.toBeNull();
    expect(columnBlock.querySelector('svg')).toBeNull();
  });
});
