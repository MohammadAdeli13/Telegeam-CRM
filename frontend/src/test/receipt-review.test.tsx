import { DirectionProvider } from '@radix-ui/react-direction';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReceiptReviewPanel } from '@/features/merchant/ReceiptReviewPanel';
import { apiClient } from '@/shared/api/client';
import { formatOrderCode, formatOrderMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { components } from '@/types/api';

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const orderId = '11111111-1111-1111-1111-111111111111';
const order = {
  id: orderId,
  orderNumber: 1042,
  totalAmount: 900_000,
  currency: 'IRT',
  paymentMethod: 'CardToCard',
  paymentStatus: 'ReceiptSubmitted',
  status: 'Pending',
  receiptUrl: '/receipts/1042.jpg',
  receiptSubmittedAt: null,
  paymentRejectionReason: null,
} as unknown as components['schemas']['OrderDetailDto'];

function renderPanel() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <DirectionProvider dir="rtl">
      <QueryClientProvider client={queryClient}>
        <ReceiptReviewPanel tenantKey="tenant-a" orderId={orderId} order={order} />
      </QueryClientProvider>
    </DirectionProvider>,
  );
}

describe('ReceiptReviewPanel lightbox banner', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    vi.mocked(apiClient.GET).mockResolvedValue({
      data: { cardNumber: null, bankName: null, cardHolderName: null },
      response: new Response(),
    } as never);
  });

  it('shows the real order number and amount in the receipt lightbox', async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('button', { name: 'مشاهده تصویر فیش در اندازه کامل' }));

    const dialog = await screen.findByRole('dialog', { name: 'تصویر فیش واریزی' });
    const orderLabel = within(dialog).getByText('شماره سفارش');
    const amountLabel = within(dialog).getByText('مبلغ واریز');
    const banner = orderLabel.closest('dl');
    expect(banner).not.toBeNull();
    expect(banner).toContainElement(amountLabel);

    const code = banner?.querySelector('bdi[dir="ltr"]');
    expect(code).toHaveTextContent(`#${formatOrderCode(orderId, 1042, 'fa')}`);
    expect(code).toHaveClass('[unicode-bidi:isolate]');

    const amount = within(banner as HTMLElement).getByText(
      formatOrderMoney(900_000, 'IRT', 'IRT', 'fa'),
    );
    expect(amount).toHaveClass('tabular-nums');
    expect(amount.closest('dd')).not.toHaveAttribute('dir');
    expect(amount).not.toHaveAttribute('dir');
  });
});
