import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { refinementMessages } from '@/features/merchant/refinement-messages';
import { CurrencyChangeWizard } from '@/features/merchant/CurrencyChangeWizard';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
vi.mock('@/shared/api/client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/shared/api/client')>()), apiClient: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } }));
function renderWizard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><CurrencyChangeWizard currentCurrency="IRT" role="MerchantOwner" onApplied={() => {}} onReloadShop={() => {}} /></QueryClientProvider>);
}
describe('refinement message contract', () => {
  it('has non-empty fa/en copy and matching interpolation placeholders for every key', () => {
    for (const [key, messages] of Object.entries(refinementMessages)) {
      expect(messages.fa.trim(), `${key}.fa`).not.toBe('');
      expect(messages.en.trim(), `${key}.en`).not.toBe('');
      const placeholders = (value: string) => [...value.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map((match) => match[1]).sort();
      expect(placeholders(messages.fa), `${key} interpolation`).toEqual(placeholders(messages.en));
    }
  });
});
describe('CurrencyChangeWizard failure copy', () => {
  const postMock = vi.mocked(apiClient.POST);
  beforeEach(() => { postMock.mockReset(); setAppLanguage('en', { explicit: false }); });
  it.each([
    [{ code: 'currency_change_failed', status: 422, detail: 'SQL secret text' }, 422, 'Currency change failed; shop prices were not saved.'],
    [{ code: 'unknown_error', status: 403, detail: 'internal secret' }, 403, 'Only the shop owner can change the shop currency.'],
    [{ code: 'unknown_error', status: 409, detail: 'database detail' }, 409, 'Shop data changed. Reload and try again.'],
    [{ code: 'unknown_error', status: 422, detail: 'database detail' }, 422, 'The conversion input is invalid. Check the rate and rounding step.'],
    [{ detail: 'private server detail' }, 503, 'The server could not complete the currency change. Try again.'],
    [{ status: 403 }, 503, 'The server could not complete the currency change. Try again.'],
    [{ status: 503 }, 403, 'Only the shop owner can change the shop currency.'],
  ])('maps safe user copy from HTTP status regardless of body status', async (problem, httpStatus, expected) => {
    const user = userEvent.setup();
    postMock.mockResolvedValue({ data: null, error: problem, response: new Response('', { status: httpStatus }) } as never);
    renderWizard(); await user.selectOptions(screen.getByLabelText('New currency'), 'IRR');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(/SQL secret|internal secret|database detail|private server detail/)).not.toBeInTheDocument();
  });
  it('maps a non-JSON gateway error using its HTTP status', async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValue({ data: null, error: '<html>gateway error</html>', response: new Response('<html>gateway error</html>', { status: 502 }) } as never);
    renderWizard(); await user.selectOptions(screen.getByLabelText('New currency'), 'IRR');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The server could not complete the currency change. Try again.');
    expect(document.body.textContent).not.toContain('gateway error');
  });
  it('maps a real network TypeError to network copy', async () => {
    const user = userEvent.setup(); postMock.mockRejectedValue(new TypeError('fetch failed'));
    renderWizard(); await user.selectOptions(screen.getByLabelText('New currency'), 'IRR');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The server could not be reached or the request timed out. Try again.');
  });
  it('distinguishes an aborted request from a network TypeError', async () => {
    const user = userEvent.setup();
    postMock.mockRejectedValue(new DOMException('aborted', 'AbortError'));
    renderWizard(); await user.selectOptions(screen.getByLabelText('New currency'), 'IRR');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The request was cancelled. Try again.');
  });
});
