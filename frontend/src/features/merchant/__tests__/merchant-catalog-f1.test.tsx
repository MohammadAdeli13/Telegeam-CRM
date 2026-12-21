import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import en from '@/locales/en.json';
import type { components } from '@/types/api';

/** Merchant catalogue requirements: category templates, specifications, and FR-5. */
const { mockRoutes } = vi.hoisted(() => ({ mockRoutes: {} as Record<string, unknown> }));
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return { ...actual, apiClient: {
    GET: vi.fn(async (path: string) => ({ data: mockRoutes[path] ?? null, response: new Response() })),
    POST: vi.fn(async () => ({ data: null, response: new Response() })),
    PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
    PUT: vi.fn(async () => ({ data: null, response: new Response() })),
    DELETE: vi.fn(async () => ({ data: null, response: new Response() })),
  } };
});
const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);
const browserTelegramEnv = { inTelegram: false, initDataRaw: null, startParam: null, colorScheme: 'dark' as const, userLanguageCode: null };
const tenant = { id: '00000000-0000-0000-0000-000000000002', slug: 'noor-gallery', name: 'Noor Gallery', role: 'MerchantOwner', defaultLanguage: 'en', currency: 'IRT', logoUrl: null, defaultProductImageUrl: null, miniAppUrl: null, permissions: [], accessExpiresAtUtc: null, isExpired: false };
const TIMESTAMP = '2026-11-01T00:00:00Z';
const mugsTemplate = [
  { key: 'Material', type: 'text', options: [] },
  { key: 'Capacity', type: 'text', options: [] },
] satisfies components['schemas']['CategorySpecificationDefinitionDto'][];
const potsTemplate = [
  { key: 'Material', type: 'text', options: [] },
  { key: 'Diameter', type: 'text', options: [] },
] satisfies components['schemas']['CategorySpecificationDefinitionDto'][];
const mugs = { id: 'cat-mugs', name: 'Mugs', nameEn: 'Mugs', slug: 'mugs', sortOrder: 0, isActive: true, parentCategoryId: null, createdAt: TIMESTAMP, updatedAt: TIMESTAMP, specificationTemplate: mugsTemplate, effectiveSpecificationTemplate: mugsTemplate };
const pots = { ...mugs, id: 'cat-pots', name: 'Pots', nameEn: 'Pots', slug: 'pots', specificationTemplate: potsTemplate, effectiveSpecificationTemplate: potsTemplate };
const product = { id: 'prod-mug', categoryId: mugs.id, name: 'Handmade mug', nameEn: null, description: null, price: 250000, compareAtPrice: null, stock: 7, isActive: true, primaryImageUrl: null, createdAt: TIMESTAMP, updatedAt: TIMESTAMP, shortId: 'AbCdEfGhIjKlMnOpQrStUv', miniAppProductUrl: null, sku: null, costPrice: null, specifications: [{ key: 'Material', value: 'Ceramic' }, { key: 'Custom', value: 'Gift box' }] };
function seedSession() {
  setSession({ accessToken: 'test-token', expiresAt: '2099-01-01T00:00:00Z', user: { id: '00000000-0000-0000-0000-000000000001', telegramUserId: 1001, username: 'noor', firstName: 'Noor', lastName: null, languageCode: 'en' }, tenants: [tenant], activeTenant: tenant });
}
function renderPage() {
  return render(<AppProviders telegram={browserTelegramEnv}><MemoryRouter><MerchantProductsPage /></MemoryRouter></AppProviders>);
}
function bodyOf(call: unknown): Record<string, unknown> {
  const [, options] = call as [string, { body?: Record<string, unknown> }];
  return options?.body ?? {};
}
async function openCategoriesTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Categories/ }));
}
beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/categories'] = { items: [mugs, pots], page: 1, pageSize: 100, total: 2 };
  mockRoutes['/api/v1/merchant/products'] = { items: [product], page: 1, pageSize: 20, total: 1 };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
  seedSession(); postMock.mockClear(); patchMock.mockClear();
});
afterEach(() => { clearSession(); vi.restoreAllMocks(); });

describe('category specification template editor (§2.3)', () => {
  it('adds trimmed keys and rejects an empty or case-insensitive duplicate', async () => {
    const user = userEvent.setup(); renderPage(); await openCategoriesTab(user);
    await user.click(await screen.findByRole('button', { name: 'New category' }));
    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    const draft = within(dialog).getByLabelText('New specification name');
    await user.click(within(dialog).getByRole('button', { name: 'Add specification' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('A specification must be 1–64 characters and unique.');
    await user.type(draft, '  Material  '); await user.click(within(dialog).getByRole('button', { name: 'Add specification' }));
    expect(within(dialog).getByLabelText('Template specification 1')).toHaveValue('Material');
    await user.type(draft, 'material'); await user.click(within(dialog).getByRole('button', { name: 'Add specification' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('A specification must be 1–64 characters and unique.');
    expect(within(dialog).getAllByLabelText(/^Template specification /)).toHaveLength(1);
  });
  it('stops at 30 template keys', { timeout: 30_000 }, async () => {
    const user = userEvent.setup(); renderPage(); await openCategoriesTab(user);
    await user.click(await screen.findByRole('button', { name: 'New category' }));
    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    const draft = within(dialog).getByLabelText('New specification name');
    for (let index = 0; index < 30; index += 1) { await user.type(draft, `Key ${index}`); await user.click(within(dialog).getByRole('button', { name: 'Add specification' })); }
    expect(within(dialog).getByRole('button', { name: 'Add specification' })).toBeDisabled();
    expect(within(dialog).getByText('Up to 30 specifications.')).toBeInTheDocument();
    expect(within(dialog).getAllByLabelText(/^Template specification /)).toHaveLength(30);
  });
  it('creates with the normalized definition array', async () => {
    const user = userEvent.setup(); renderPage(); await openCategoriesTab(user);
    await user.click(await screen.findByRole('button', { name: 'New category' }));
    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Cups');
    await user.type(within(dialog).getByLabelText('New specification name'), 'Material');
    await user.click(within(dialog).getByRole('button', { name: 'Add specification' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(postMock.mock.calls[0])).toMatchObject({ name: 'Cups', specificationTemplate: [{ key: 'Material', type: 'text', options: [] }] });
  });
  it('reports a server-rejected template inline on the editor, never as a banner', async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValueOnce({ error: { code: 'invalid_specification_template', detail: 'raw server text' }, response: new Response() } as never);
    renderPage(); await openCategoriesTab(user); await user.click(await screen.findByRole('button', { name: 'New category' }));
    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Cups');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Specification names must be unique, non-empty and at most 64 characters (up to 30).');
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('raw server text');
  });
  it('omits the template on an untouched edit and sends [] once it is cleared', async () => {
    const user = userEvent.setup(); renderPage(); await openCategoriesTab(user);
    const row = (await screen.findByRole('button', { name: 'Products in Mugs' })).closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    expect(within(dialog).getByLabelText('Template specification 1')).toHaveValue('Material');
    expect(within(dialog).getByLabelText('Template specification 2')).toHaveValue('Capacity');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).not.toHaveProperty('specificationTemplate');
    patchMock.mockClear();
    const again = (await screen.findByRole('button', { name: 'Products in Mugs' })).closest('li') as HTMLElement;
    await user.click(within(again).getByRole('button', { name: 'Edit' }));
    const reopened = await screen.findByRole('dialog', { name: 'Edit category' });
    await user.click(within(reopened).getByRole('button', { name: 'Remove specification 1' }));
    await user.click(within(reopened).getByRole('button', { name: 'Remove specification 2' }));
    await user.click(within(reopened).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).toMatchObject({ specificationTemplate: [] });
  });
});

describe('category deactivation notice (§1.2)', () => {
  it('cancels without mutating and confirms with a single PATCH', async () => {
    const user = userEvent.setup(); renderPage(); await openCategoriesTab(user);
    const row = (await screen.findByRole('button', { name: 'Products in Mugs' })).closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    await user.click(within(dialog).getByRole('switch', { name: /Visible/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const notice = await within(dialog).findByRole('alert');
    expect(within(notice).getByText(/hidden from the storefront/i)).toBeInTheDocument();
    expect(within(notice).getByText(/stored activity flags will not change/i)).toBeInTheDocument();
    await user.click(within(notice).getByRole('button', { name: 'Cancel' }));
    expect(patchMock).not.toHaveBeenCalled(); expect(within(dialog).queryByRole('alert')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const again = await within(dialog).findByRole('alert');
    await user.click(within(again).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).toMatchObject({ isActive: false });
  });
  it('keeps an inactive category’s dependency state visible while it stays off', async () => {
    const archived = { ...mugs, id: 'cat-archived', name: 'Archived', nameEn: 'Archived', slug: 'archived', isActive: false, specificationTemplate: [], effectiveSpecificationTemplate: [] };
    mockRoutes['/api/v1/merchant/categories'] = { items: [archived], page: 1, pageSize: 100, total: 1 };
    const user = userEvent.setup(); renderPage(); await openCategoriesTab(user);
    const row = (await screen.findByRole('button', { name: 'Products in Archived' })).closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    const note = within(dialog).getByRole('note');
    expect(note).toHaveTextContent(/This category is inactive/i); expect(note).toHaveTextContent(/stored activity flags are unchanged/i);
    await user.click(within(dialog).getByRole('switch', { name: /Visible/i })); expect(within(dialog).queryByRole('note')).toBeNull();
    await user.click(within(dialog).getByRole('switch', { name: /Visible/i })); expect(within(dialog).getByRole('note')).toBeInTheDocument();
    expect(patchMock).not.toHaveBeenCalled();
  });
});

describe('category-driven specification suggestions (§2.3)', () => {
  async function openEditProduct() {
    const user = userEvent.setup(); renderPage();
    const card = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Edit product' }));
    return { user, dialog: await screen.findByRole('dialog', { name: 'Edit product' }) };
  }
  it('seeds template keys, preserves saved values, and retains custom rows', async () => {
    const { dialog } = await openEditProduct();
    const keys = within(dialog).getAllByRole('textbox', { name: /^e\.g\. Dimensions, weight, material:/ }).map((input) => (input as HTMLInputElement).value);
    // F6 — inherited rows come first in the category template's own order; the seller's
    // own row (Custom) follows them.
    expect(keys).toEqual(['Material', 'Capacity', 'Custom']);
    const values = within(dialog).getAllByRole('textbox', { name: /^e\.g\. 150 g, cotton:/ });
    expect(values[keys.indexOf('Material')]).toHaveValue('Ceramic');
    expect(values[keys.indexOf('Capacity')]).toHaveValue('');
    expect(values[keys.indexOf('Custom')]).toHaveValue('Gift box');
  });
  it('omits specifications from an untouched PATCH', async () => {
    const { user, dialog } = await openEditProduct(); await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1)); expect(bodyOf(patchMock.mock.calls[0])).not.toHaveProperty('specifications');
  });
  it('adds only missing keys on category change without dropping saved rows', async () => {
    const { user, dialog } = await openEditProduct(); await user.selectOptions(within(dialog).getByLabelText('Category'), pots.id);
    const keys = within(dialog).getAllByRole('textbox', { name: /^e\.g\. Dimensions, weight, material:/ }).map((input) => (input as HTMLInputElement).value);
    expect(keys).toEqual(['Material', 'Diameter', 'Custom', 'Capacity']); expect(new Set(keys.map((key) => key.toLocaleLowerCase())).size).toBe(keys.length);
    const values = within(dialog).getAllByRole('textbox', { name: /^e\.g\. 150 g, cotton:/ });
    expect(values[keys.indexOf('Material')]).toHaveValue('Ceramic'); expect(values[keys.indexOf('Custom')]).toHaveValue('Gift box'); expect(values[keys.indexOf('Diameter')]).toHaveValue('');
  });
  it('sends the merged rows once the editor is touched', async () => {
    const { user, dialog } = await openEditProduct();
    // F6 — the render order is the submit order: inherited (Material, Capacity) then Custom.
    const keys = within(dialog).getAllByRole('textbox', { name: /^e\.g\. Dimensions, weight, material:/ }).map((input) => (input as HTMLInputElement).value);
    await user.type(within(dialog).getAllByRole('textbox', { name: /^e\.g\. 150 g, cotton:/ })[keys.indexOf('Capacity')]!, '350ml');
    await user.click(within(dialog).getByRole('button', { name: 'Save' })); await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).toMatchObject({ specifications: [{ key: 'Material', value: 'Ceramic' }, { key: 'Capacity', value: '350ml' }, { key: 'Custom', value: 'Gift box' }] });
  });
  it('keeps the shipped two-column key/value editor usable at a 360px viewport', async () => {
    const originalWidth = window.innerWidth; Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
    try {
      const { user, dialog } = await openEditProduct();
      const table = within(dialog).getByTestId('specification-table');
      expect(table).toHaveClass('w-full', 'table-fixed');
      expect(within(table).queryAllByRole('columnheader')).toHaveLength(0);
      const rows = within(table).getAllByTestId('specification-row');
      expect(rows.length).toBeGreaterThan(0);
      const key = within(rows[0]!).getByRole('textbox', { name: /^e\.g\. Dimensions, weight, material:/ }); const value = within(rows[0]!).getByRole('textbox', { name: /^e\.g\. 150 g, cotton:/ });
      for (const control of [key, value]) { expect(control.tagName).toBe('TEXTAREA'); expect(control).toHaveAttribute('rows', '1'); expect(control).toHaveClass('field-sizing-content'); expect(control).not.toHaveClass('truncate'); }
      await user.clear(value); await user.type(value, 'A long ceramic specification that wraps within its value column');
      await user.click(within(dialog).getByRole('button', { name: 'Save' })); await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
      expect(bodyOf(patchMock.mock.calls[0]).specifications).toEqual([{ key: 'Material', value: 'A long ceramic specification that wraps within its value column' }, { key: 'Custom', value: 'Gift box' }]);
    } finally { Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth }); }
  });
  it('renders the localized specifications legend and omits the retired duplicate label', async () => {
    const { dialog } = await openEditProduct();
    expect(within(dialog).getByRole('group', { name: en.merchant.catalog.specificationsLabel })).toBeInTheDocument();
    expect(within(dialog).queryByText(/Key and value/)).toBeNull();
  });
});

describe('sale-price-only product form (§5.1; FR-5)', () => {
  async function openCreateProduct() {
    const user = userEvent.setup(); renderPage(); await screen.findByText('Handmade mug'); await screen.findByText('Mugs');
    await user.click(screen.getByRole('button', { name: 'New product' }));
    return { user, dialog: await screen.findByRole('dialog', { name: 'New product' }) };
  }
  it('does not render an original-price field and omits compareAtPrice on create', async () => {
    const { user, dialog } = await openCreateProduct(); expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Sale mug'); await user.type(within(dialog).getByLabelText(/^Sale price/), '100000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' })); await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(postMock.mock.calls[0])).toMatchObject({ price: 100000 }); expect(bodyOf(postMock.mock.calls[0])).not.toHaveProperty('compareAtPrice');
  });
  it('does not render the retired field or submit compareAtPrice on a normal create', async () => {
    const { user, dialog } = await openCreateProduct(); expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Everyday mug'); await user.type(within(dialog).getByLabelText(/^Sale price/), '125000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' })); await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(postMock.mock.calls[0])).not.toHaveProperty('compareAtPrice');
  });
  it('does not render the retired field or send compareAtPrice on a legacy discounted product edit', async () => {
    mockRoutes['/api/v1/merchant/products'] = { items: [{ ...product, compareAtPrice: 500000 }], page: 1, pageSize: 20, total: 1 };
    const user = userEvent.setup(); renderPage(); const card = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Edit product' })); const dialog = await screen.findByRole('dialog', { name: 'Edit product' });
    expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull(); await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).not.toHaveProperty('compareAtPrice'); expect(bodyOf(patchMock.mock.calls[0])).not.toHaveProperty('clearCompareAtPrice');
  });
  it('does not let an unfilled template suggestion block a category switch', async () => {
    const { user, dialog } = await openCreateProduct(); await user.selectOptions(within(dialog).getByLabelText('Category'), 'cat-pots');
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Blank template mug'); await user.type(within(dialog).getByLabelText(/^Sale price/), '120000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' })); await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(within(dialog).queryByText('Every row must be complete.')).toBeNull();
    const body = bodyOf(postMock.mock.calls[0]); expect(body).toMatchObject({ price: 120000, categoryId: 'cat-pots' }); expect(body.specifications ?? []).toEqual([]);
  });
});
