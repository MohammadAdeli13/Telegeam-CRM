import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaxonomyAttributes, TaxonomyPicker } from '@/features/merchant/TaxonomyFields';
import type { StructuredDraft } from '@/features/merchant/TaxonomyFields';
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

const ROOT_ID = '00000000-0000-4000-8000-000000000001';
const MIDDLE_ID = '00000000-0000-4000-8000-000000000002';
const LEAF_ID = '00000000-0000-4000-8000-000000000003';

const tree = [
  {
    id: ROOT_ID,
    slug: 'electronics',
    titleFa: 'الکترونیک',
    depth: 1,
    children: [{ id: MIDDLE_ID, slug: 'phones', titleFa: 'تلفن همراه', depth: 2 }],
  },
];
const leaves = [
  {
    id: LEAF_ID,
    slug: 'smartphones',
    titleFa: 'گوشی هوشمند',
    pathFa: 'الکترونیک / تلفن همراه / گوشی هوشمند',
    attributeCount: 5,
  },
];
const detail = {
  id: LEAF_ID,
  slug: 'smartphones',
  titleFa: 'گوشی هوشمند',
  pathFa: 'الکترونیک / تلفن همراه / گوشی هوشمند',
  allowCustomAttributes: false,
  groups: [
    {
      groupFa: 'مشخصات اصلی',
      attributes: [
        { code: 'brand', titleFa: 'برند', dataType: 'select', isRequired: true, isVariant: false, unitCode: null, unit: null, allowCustom: false, options: [{ code: 'acme', labelFa: 'آکمه', sortOrder: 0 }] },
        { code: 'weight', titleFa: 'وزن', dataType: 'number', isRequired: true, isVariant: false, unitCode: 'gram', unit: { code: 'gram', symbol: 'g' }, allowCustom: false, options: [] },
        { code: 'waterproof', titleFa: 'ضد آب', dataType: 'boolean', isRequired: false, isVariant: false, unitCode: null, unit: null, allowCustom: false, options: [] },
        { code: 'model', titleFa: 'مدل', dataType: 'text', isRequired: true, isVariant: false, unitCode: null, unit: null, allowCustom: false, options: [] },
      ],
    },
  ],
};

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('taxonomy picker', () => {
  it('browses root, middle and leaf and emits the server leaf id with the path', async () => {
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/taxonomy/tree') return mockResponse(tree);
      if (path === '/api/v1/taxonomy/categories/{key}/children') {
        return mockResponse([
          { id: LEAF_ID, slug: 'smartphones', titleFa: 'گوشی هوشمند', depth: 3, isLeaf: true, allowCustomAttributes: false },
        ]);
      }
      return mockResponse([]);
    });
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderQuery(<TaxonomyPicker value="old-uuid" displayPath="مسیر قبلی" onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'تغییر' }));
    await user.click(await screen.findByRole('button', { name: 'الکترونیک' }));
    await user.click(screen.getByRole('button', { name: /تلفن همراه/ }));
    await user.click(await screen.findByRole('button', { name: 'گوشی هوشمند' }));
    expect(onChange).toHaveBeenCalledWith({
      id: LEAF_ID,
      slug: 'smartphones',
      pathFa: 'الکترونیک › تلفن همراه › گوشی هوشمند',
    });
  });

  it('offers only a leaf from the children call as a pickable row', async () => {
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/taxonomy/tree') return mockResponse(tree);
      if (path === '/api/v1/taxonomy/categories/{key}/children') {
        return mockResponse([
          { id: MIDDLE_ID, slug: 'refurbished', titleFa: 'بازسازی‌شده', depth: 3, isLeaf: false, allowCustomAttributes: false },
          { id: LEAF_ID, slug: 'smartphones', titleFa: 'گوشی هوشمند', depth: 3, isLeaf: true, allowCustomAttributes: false },
        ]);
      }
      return mockResponse([]);
    });
    const user = userEvent.setup();
    renderQuery(<TaxonomyPicker value={null} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'انتخاب دسته‌بندی' }));
    await user.click(await screen.findByRole('button', { name: 'الکترونیک' }));
    await user.click(screen.getByRole('button', { name: /تلفن همراه/ }));
    expect(await screen.findByRole('button', { name: 'گوشی هوشمند' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'بازسازی‌شده' })).toBeNull();
  });

  it('debounces Persian leaf search and only requests the settled term', async () => {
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
    await waitFor(() =>
      expect(getMock).toHaveBeenCalledWith(
        '/api/v1/taxonomy/leaves',
        expect.objectContaining({ params: { query: { search: 'گوشی' } } }),
      ),
    );
    expect(await screen.findByText('گوشی هوشمند')).toBeInTheDocument();
  });

  it('emits the server id from a search pick — no client-side id derivation', async () => {
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/taxonomy/leaves') return mockResponse(leaves);
      return mockResponse(tree);
    });
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderQuery(<TaxonomyPicker value={null} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'انتخاب دسته‌بندی' }));
    await user.type(screen.getByRole('textbox', { name: 'جست‌وجوی فارسی دسته‌های نهایی' }), 'گوشی');
    await user.click(await screen.findByRole('button', { name: /گوشی هوشمند/ }));
    expect(onChange).toHaveBeenCalledWith({
      id: LEAF_ID,
      slug: 'smartphones',
      pathFa: 'الکترونیک / تلفن همراه / گوشی هوشمند',
    });
  });
});

describe('taxonomy attributes', () => {
  it('renders typed controls accessibly, marks required fields, and clears an empty slot', async () => {
    const onChange = vi.fn();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/taxonomy/leaves/{slug}') return mockResponse(detail);
      return mockResponse([]);
    });
    const user = userEvent.setup();
    function ControlledAttributes() {
      const [values, setValues] = useState<StructuredDraft>({});
      return (
        <TaxonomyAttributes
          leafSlug="smartphones"
          values={values}
          onChange={(next) => {
            onChange(next);
            setValues(next);
          }}
        />
      );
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
    expect(onChange).toHaveBeenLastCalledWith({
      brand: { optionCode: 'acme' },
      weight: { numberValue: 250 },
      waterproof: { booleanValue: true },
      model: { textValue: 'X1' },
    });

    await user.selectOptions(screen.getByRole('combobox', { name: /برند/ }), '');
    expect(onChange).toHaveBeenLastCalledWith({
      weight: { numberValue: 250 },
      waterproof: { booleanValue: true },
      model: { textValue: 'X1' },
    });
  });

  it('keeps a variant-axis attribute out of the single-value editor and shows the note', async () => {
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/taxonomy/leaves/{slug}') return mockResponse(detail);
      return mockResponse([]);
    });
    renderQuery(
      <TaxonomyAttributes
        leafSlug="smartphones"
        values={{}}
        variantAxisCodes={['model']}
        onChange={() => {}}
      />,
    );
    await screen.findByRole('combobox', { name: /برند/ });
    expect(screen.queryByRole('textbox', { name: /مدل/ })).toBeNull();
    expect(screen.getByText('این ویژگی در بخش تنوع محصول مدیریت می‌شود.')).toBeInTheDocument();
  });

  it('offers a free-text custom value on an allowCustom attribute', async () => {
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/taxonomy/leaves/{slug}') {
        return mockResponse({
          ...detail,
          groups: [
            {
              groupFa: 'مشخصات اصلی',
              attributes: [{ ...detail.groups[0]!.attributes[0]!, allowCustom: true, isRequired: false }],
            },
          ],
        });
      }
      return mockResponse([]);
    });
    const onChange = vi.fn();
    // The component is controlled: `values` drives the custom-text input, so the
    // harness has to echo every change back the way the product form does.
    function Harness() {
      const [values, setValues] = useState<StructuredDraft>({});
      return (
        <TaxonomyAttributes
          leafSlug="smartphones"
          values={values}
          onChange={(next) => {
            setValues(next);
            onChange(next);
          }}
        />
      );
    }
    const user = userEvent.setup();
    renderQuery(<Harness />);
    const select = await screen.findByRole('combobox', { name: /برند/ });
    const customOption = [...(select as HTMLSelectElement).options].find(
      (option) => option.value === '__custom__',
    );
    expect(customOption).toBeTruthy();
    await user.selectOptions(select, '__custom__');
    await user.type(await screen.findByRole('textbox', { name: 'مقدار سفارشی را وارد کنید' }), 'Brandless');
    expect(onChange).toHaveBeenLastCalledWith({ brand: { customText: 'Brandless' } });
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
    const paths = (value: unknown, prefix = ''): string[] =>
      value && typeof value === 'object'
        ? Object.entries(value).flatMap(([key, child]) => paths(child, prefix ? `${prefix}.${key}` : key))
        : [prefix];
    expect(paths(taxonomyEn)).toEqual(paths(taxonomyFa));
    expect(Object.keys(taxonomyEn)).not.toEqual(expect.arrayContaining(Object.keys(baseEn)));
    expect(Object.keys(taxonomyEn)).not.toEqual(expect.arrayContaining(Object.keys(baseFa)));
    expect(i18n.getResource('en', 'translation', 'errors.taxonomy_not_found')).toBe(baseEn.errors.taxonomy_not_found);
    expect(i18n.getResource('fa', 'translation', 'errors.taxonomy_not_found')).toBe(baseFa.errors.taxonomy_not_found);
  });
});
