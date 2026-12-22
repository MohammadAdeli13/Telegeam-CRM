import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaxonomyAttributes, TaxonomyPicker } from '@/features/merchant/TaxonomyFields';
import { apiClient, problemMessage, PROBLEM_CODE_KEYS } from '@/shared/api/client';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';
import taxonomyEn from '@/locales/v100-taxonomy.en.json';
import taxonomyFa from '@/locales/v100-taxonomy.fa.json';
import baseEn from '@/locales/en.json';
import baseFa from '@/locales/fa.json';
import '@/shared/lib/i18n-v100-taxonomy';

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: { GET: vi.fn() },
  };
});

const getMock = vi.mocked(apiClient.GET);
const queryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderQuery(ui: ReactNode) {
  return render(<QueryClientProvider client={queryClient()}>{ui}</QueryClientProvider>);
}

function mockResponse<T>(data: T) {
  return { data, response: new Response() } as never;
}

const tree = [{ slug: 'electronics', titleFa: 'الکترونیک', depth: 1, children: [{ slug: 'phones', titleFa: 'تلفن همراه', depth: 2 }] }];
const leaves = [{ slug: 'smartphones', titleFa: 'گوشی هوشمند', pathFa: 'الکترونیک / تلفن همراه / گوشی هوشمند', attributeCount: 5 }];
const detail = {
  slug: 'smartphones',
  titleFa: 'گوشی هوشمند',
  pathFa: 'الکترونیک / تلفن همراه / گوشی هوشمند',
  groups: [{
    groupFa: 'مشخصات اصلی',
    attributes: [
      { code: 'brand', titleFa: 'برند', dataType: 'select', isRequired: true, isVariant: false, unitCode: null, unit: null, options: [{ code: 'acme', labelFa: 'آکمه', sortOrder: 0 }] },
      { code: 'weight', titleFa: 'وزن', dataType: 'number', isRequired: true, isVariant: false, unitCode: 'gram', unit: { code: 'gram', symbol: 'g' }, options: [] },
      { code: 'waterproof', titleFa: 'ضد آب', dataType: 'boolean', isRequired: false, isVariant: false, unitCode: null, unit: null, options: [] },
      { code: 'model', titleFa: 'مدل', dataType: 'text', isRequired: true, isVariant: false, unitCode: null, unit: null, options: [] },
    ],
  }],
};

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('taxonomy picker', () => {
  it('browses root, middle, and leaf levels and clears with a null selection', async () => {
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/taxonomy/tree') return mockResponse(tree);
      if (path === '/api/v1/taxonomy/categories/{key}/children') return mockResponse([{ slug: 'smartphones', titleFa: 'گوشی هوشمند', depth: 3 }]);
      return mockResponse([]);
    });
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderQuery(<TaxonomyPicker value="old-uuid" displayPath="مسیر قبلی" onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'تغییر' }));
    await user.click(await screen.findByRole('button', { name: 'الکترونیک' }));
    await user.click(screen.getByRole('button', { name: /تلفن همراه/ }));
    await user.click(await screen.findByRole('button', { name: 'گوشی هوشمند' }));
    expect(onChange).toHaveBeenCalledWith('smartphones', 'الکترونیک / تلفن همراه / گوشی هوشمند');

    fireEvent.click(screen.getByRole('button', { name: 'حذف اتصال' }));
    expect(onChange).toHaveBeenLastCalledWith(null, null);
  });

  it('debounces Persian leaf search and only requests the settled term', async () => {
    vi.useRealTimers();
    getMock.mockImplementation(async (path, init) => {
      if (path === '/api/v1/taxonomy/leaves') {
        const search = (init as { params?: { query?: { search?: string } } }).params?.query?.search;
        return mockResponse(search === 'گوشی' ? leaves : []);
      }
      return mockResponse(tree);
    });
    const user = userEvent.setup();
    renderQuery(<TaxonomyPicker value={null} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'انتخاب دسته‌بندی' }));
    const search = screen.getByRole('textbox', { name: 'جست‌وجوی فارسی دسته‌های نهایی' });
    await user.type(search, 'گوشی');
    expect(getMock).not.toHaveBeenCalledWith('/api/v1/taxonomy/leaves', expect.anything());
    await waitFor(() => expect(getMock).toHaveBeenCalledWith('/api/v1/taxonomy/leaves', expect.objectContaining({ params: { query: { search: 'گوشی' } } })));
    expect(await screen.findByText('گوشی هوشمند')).toBeInTheDocument();
  });
});

describe('taxonomy attributes', () => {
  it('renders typed controls accessibly, marks required fields, validates empty values, and clears to []', async () => {
    const onChange = vi.fn();
    getMock.mockResolvedValue(mockResponse(detail));
    const user = userEvent.setup();
    function ControlledAttributes() {
      const [values, setValues] = useState<Record<string, string | number | boolean>>({});
      return <TaxonomyAttributes leafSlug="smartphones" values={values} onChange={(next, types) => { onChange(next, types); setValues(next); }} />;
    }
    renderQuery(<ControlledAttributes />);

    const brandSelect = await screen.findByRole('combobox', { name: /برند/ });
    expect(brandSelect).toBeInTheDocument();
    expect(brandSelect).toHaveClass('text-input', 'text-base');
    // Tailwind's text-base is 1rem (16px), the mobile no-auto-zoom floor.
    expect(screen.getByRole('spinbutton', { name: /وزن/ })).toHaveAttribute('aria-required', 'true');
    expect(screen.getByText('g')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'ضد آب' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('textbox', { name: /مدل/ })).toHaveAttribute('aria-required', 'true');
    expect(screen.getAllByText('*')).toHaveLength(3);
    expect(screen.getAllByRole('alert')).toHaveLength(3);

    await user.selectOptions(screen.getByRole('combobox', { name: /برند/ }), 'acme');
    await user.type(screen.getByRole('spinbutton', { name: /وزن/ }), '250');
    await user.click(screen.getByRole('switch', { name: 'ضد آب' }));
    await user.type(screen.getByRole('textbox', { name: /مدل/ }), 'X1');
    expect(onChange).toHaveBeenLastCalledWith(
      { brand: 'acme', weight: 250, waterproof: true, model: 'X1' },
      expect.objectContaining({ model: 'text' }),
    );

    fireEvent.change(screen.getByRole('combobox', { name: /برند/ }), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(
      { weight: 250, waterproof: true, model: 'X1' },
      expect.objectContaining({ brand: 'select' }),
    );
  });
});

describe('taxonomy error and locale integration', () => {
  it('maps registered taxonomy codes to localized keys without exposing server details', () => {
    expect(PROBLEM_CODE_KEYS.taxonomy_not_found).toBe('errors.taxonomy_not_found');
    const error = { code: 'taxonomy_invalid_option_code', detail: 'internal database detail must stay hidden' };
    expect(problemMessage(error, (key) => key)).toBe('errors.taxonomy_invalid_option_code');
    expect(problemMessage({ code: 'unknown_taxonomy_code', title: 'raw title' }, () => 'generic')).toBe('generic');
    expect(problemMessage(error, (key) => key).toLowerCase()).not.toContain('internal database detail');
  });

  it('keeps v100 English and Persian keys in parity without shadowing base locale keys', () => {
    const paths = (value: unknown, prefix = ''): string[] => value && typeof value === 'object'
      ? Object.entries(value).flatMap(([key, child]) => paths(child, prefix ? `${prefix}.${key}` : key))
      : [prefix];
    expect(paths(taxonomyEn)).toEqual(paths(taxonomyFa));
    expect(Object.keys(taxonomyEn)).not.toEqual(expect.arrayContaining(Object.keys(baseEn)));
    expect(Object.keys(taxonomyEn)).not.toEqual(expect.arrayContaining(Object.keys(baseFa)));
    expect(i18n.getResource('en', 'translation', 'errors.taxonomy_not_found')).toBe(baseEn.errors.taxonomy_not_found);
    expect(i18n.getResource('fa', 'translation', 'errors.taxonomy_not_found')).toBe(baseFa.errors.taxonomy_not_found);
  });
});
