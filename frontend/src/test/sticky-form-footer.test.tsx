import { render, screen, within, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StickyFormFooter } from '@/shared/ui/sticky-form-footer';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { MerchantSettingsPage } from '@/features/merchant/MerchantSettingsPage';

import { MemoryRouter } from 'react-router';
import { AppProviders } from '@/app/providers';

import { clearSession, setSession } from '@/shared/api/session';
import { setAppLanguage } from '@/shared/lib/i18n';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, vi } from 'vitest';

const { routes } = vi.hoisted(() => ({ routes: {} as Record<string, unknown> }));
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return { ...actual, apiClient: { GET: vi.fn(async (path: string) => ({ data: routes[path] ?? null, response: new Response() })), POST: vi.fn(), PATCH: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } };
});

const tenant = { id: '00000000-0000-0000-0000-000000000002', slug: 'noor-gallery', name: 'Noor', role: 'MerchantOwner', defaultLanguage: 'en', currency: 'IRT', logoUrl: null, defaultProductImageUrl: null, miniAppUrl: null };
const telegram = { inTelegram: false, initDataRaw: null, startParam: null, colorScheme: 'dark' as const, userLanguageCode: null };
const category = { id: 'cat-1', name: 'Mugs', nameEn: null, slug: 'mugs', sortOrder: 0, isActive: true, parentCategoryId: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', specificationTemplate: [] };

beforeEach(() => {
  setAppLanguage('en');
  setSession({ accessToken: 'test-token', expiresAt: '2099-01-01T00:00:00Z', user: { id: 'u1', telegramUserId: 1, username: null, firstName: 'Noor', lastName: null, languageCode: 'en' }, tenants: [tenant], activeTenant: tenant } as never);
  routes['/api/v1/merchant/categories'] = { items: [category], total: 1, page: 1, pageSize: 100 };
  routes['/api/v1/merchant/products'] = { items: [], total: 0, page: 1, pageSize: 20 };
  routes['/api/v1/merchant/settings'] = [];
  routes['/api/v1/merchant/shop'] = tenant;
  routes['/api/v1/merchant/shipping-methods'] = [];
});
afterEach(() => { clearSession(); vi.restoreAllMocks(); });

describe('StickyFormFooter', () => {
  it('keeps submit controls at least 44px and retains safe-area padding', () => {
    render(<StickyFormFooter><button type="submit">Save</button></StickyFormFooter>);
    expect(screen.getByRole('contentinfo')).toHaveClass('pb-[max(env(safe-area-inset-bottom),0.5rem)]');
    expect(screen.getByRole('contentinfo')).toHaveClass('[&_button]:min-h-11');
  });

  it('keeps the product editor footer inside its scroll container', async () => {
    const user = userEvent.setup();
    render(<AppProviders telegram={telegram}><MemoryRouter><MerchantProductsPage /></MemoryRouter></AppProviders>);
    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const dialog = screen.getByRole('dialog', { name: 'New product' });
    const footer = within(dialog).getByRole('contentinfo');
    expect(dialog.contains(footer)).toBe(true);
    expect(footer.closest('form')).not.toBeNull();
    expect(footer).toHaveClass('sticky');
    expect(within(footer).getByRole('button', { name: 'Save' })).toHaveClass('min-h-11');
  });

  it('keeps settings save footer inside the active form section', async () => {
    render(<AppProviders telegram={telegram}><MemoryRouter><MerchantSettingsPage /></MemoryRouter></AppProviders>);
    await screen.findByRole('heading', { name: 'Shop Settings' });
    const summary = screen.getByText('Shop profile');
    await userEvent.setup().click(summary);
    const section = summary.closest('details');
    expect(section).not.toBeNull();
    const settingsSection = within(section as HTMLElement);
    await waitFor(() => expect(settingsSection.getByRole('contentinfo')).toBeInTheDocument());
    const footer = settingsSection.getByRole('contentinfo');
    expect(footer.closest('form')).not.toBeNull();
    expect(footer).toHaveClass('sticky');
    // P0-2 — the save bar must clear the fixed 56 px bottom nav (plus the safe area),
    // not sit at the scroll container's edge where the nav would cover it.
    expect(footer).toHaveAttribute('data-raised', 'true');
    expect(footer).toHaveClass('bottom-[calc(3.5rem+env(safe-area-inset-bottom))]');
    expect(footer).not.toHaveClass('bottom-0');
    expect(footer).toHaveClass('z-30');
  });

  it('default footer sticks to the scroll container edge, raised opts into the nav offset', () => {
    const { rerender } = render(<StickyFormFooter><button type="submit">Save</button></StickyFormFooter>);
    const footer = screen.getByRole('contentinfo');
    expect(footer).not.toHaveAttribute('data-raised');
    expect(footer).toHaveClass('bottom-0');
    expect(footer).not.toHaveClass('bottom-[calc(3.5rem+env(safe-area-inset-bottom))]');

    rerender(<StickyFormFooter raised><button type="submit">Save</button></StickyFormFooter>);
    expect(footer).toHaveAttribute('data-raised', 'true');
    expect(footer).toHaveClass('bottom-[calc(3.5rem+env(safe-area-inset-bottom))]');
  });

});
