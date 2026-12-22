import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VariantBulkBuilder } from '@/features/merchant/VariantBulkBuilder';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: { ...actual.apiClient, GET: vi.fn(), POST: vi.fn() },
  };
});

const values = (prefix: string) => Array.from({ length: 100 }, (_, index) => `${prefix}${index}`);

describe('VariantBulkBuilder bounded Cartesian generation', () => {
  it('caps three 100-value axes before preview or submission can materialize the million combinations', () => {
    setAppLanguage('en', { explicit: true });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <VariantBulkBuilder
          open
          productId="product-1"
          tenantKey="tenant-1"
          existingCount={0}
          onClose={() => undefined}
          onCreated={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('Option name'), { target: { value: 'Axis A' } });
    fireEvent.change(screen.getByLabelText('Option values'), { target: { value: values('a').join(', ') } });
    fireEvent.click(screen.getByRole('button', { name: 'Add option' }));
    const names = screen.getAllByLabelText('Option name');
    fireEvent.change(names[1]!, { target: { value: 'Axis B' } });
    const valueInputs = screen.getAllByLabelText('Option values');
    fireEvent.change(valueInputs[1]!, { target: { value: values('b').join(', ') } });
    fireEvent.click(screen.getByRole('button', { name: 'Add option' }));
    const finalNames = screen.getAllByLabelText('Option name');
    fireEvent.change(finalNames[2]!, { target: { value: 'Axis C' } });
    const finalValues = screen.getAllByLabelText('Option values');
    fireEvent.change(finalValues[2]!, { target: { value: values('c').join(', ') } });

    const previewHeading = screen.getByRole('heading', { name: 'Preview' });
    const previewSection = previewHeading.closest('section');
    expect(previewSection).not.toBeNull();
    expect(within(previewSection!).getByText('101 variants will be created')).toBeInTheDocument();
    expect(previewSection!.querySelectorAll('ol > li')).toHaveLength(100);
    const submit = screen.getByRole('button', { name: /Create/ });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(vi.mocked(apiClient.POST)).not.toHaveBeenCalled();
  });

  it('loads standard axes and sends taxonomy codes in preset bulk mode', async () => {
    setAppLanguage('en', { explicit: true });
    vi.mocked(apiClient.GET).mockImplementation(async () => ({
      data: { axes: [{ attributeCode: 'color', titleFa: 'رنگ', unitCode: null, options: [{ code: 'red', labelFa: 'قرمز', sortOrder: 0 }] }] },
      response: new Response(),
    }) as never);
    vi.mocked(apiClient.POST).mockImplementation(async () => ({ data: {}, response: new Response() }) as never);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <VariantBulkBuilder open productId="product-1" tenantKey="tenant-1" existingCount={0} onClose={() => undefined} onCreated={() => undefined} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Load standard variant axes' }));
    await waitFor(() => expect(vi.mocked(apiClient.GET)).toHaveBeenCalledWith(
      '/api/v1/merchant/products/{id}/variants/preset-axes',
      { params: { path: { id: 'product-1' } } },
    ));
    fireEvent.click(screen.getByRole('button', { name: /Create/ }));

    await waitFor(() => expect(vi.mocked(apiClient.POST)).toHaveBeenCalledWith(
      '/api/v1/merchant/products/{id}/variants/bulk',
      expect.objectContaining({
        body: expect.objectContaining({
          presetAxes: true,
          variants: [expect.objectContaining({ options: [expect.objectContaining({ attributeCode: 'color', optionCode: 'red' })] })],
        }),
      }),
    ));
  });
  it('retains Cartesian order for valid matrices and includes existing variants in the limit', () => {
    setAppLanguage('en', { explicit: true });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <VariantBulkBuilder
          open
          productId="product-1"
          tenantKey="tenant-1"
          existingCount={96}
          onClose={() => undefined}
          onCreated={() => undefined}
        />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText('Option name'), { target: { value: 'Color' } });
    fireEvent.change(screen.getByLabelText('Option values'), { target: { value: 'Red, Blue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add option' }));
    const names = screen.getAllByLabelText('Option name');
    fireEvent.change(names[1]!, { target: { value: 'Size' } });
    const valueInputs = screen.getAllByLabelText('Option values');
    fireEvent.change(valueInputs[1]!, { target: { value: 'S, M' } });

    const preview = screen.getByRole('heading', { name: 'Preview' }).closest('section');
    expect(preview).not.toBeNull();
    expect(within(preview!).getByText('4 variants will be created')).toBeInTheDocument();
    expect(Array.from(preview!.querySelectorAll('ol > li'), (item) => item.textContent)).toEqual([
      'Red / S', 'Red / M', 'Blue / S', 'Blue / M',
    ]);
    expect(screen.getByRole('button', { name: /Create/ })).toBeEnabled();
  });
});
