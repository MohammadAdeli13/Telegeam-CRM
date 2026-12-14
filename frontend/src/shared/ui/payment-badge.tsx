import { useTranslation } from 'react-i18next';
import { Badge } from './badge';
import { StatusIcon } from './status-icon';
import type { StatusIconKey } from './status-icon-map';

export type PaymentStatusValue =
  | 'NotRequired'
  | 'AwaitingReceipt'
  | 'ReceiptSubmitted'
  | 'Verified'
  | 'Rejected';

const PAYMENT_META: Record<
  Exclude<PaymentStatusValue, 'NotRequired'>,
  {
    variant: 'warning' | 'default' | 'success' | 'destructive';
    statusKey: StatusIconKey;
  }
> = {
  AwaitingReceipt: { variant: 'warning', statusKey: 'payment.awaiting_receipt' },
  ReceiptSubmitted: { variant: 'default', statusKey: 'payment.receipt_submitted' },
  Verified: { variant: 'success', statusKey: 'payment.verified' },
  Rejected: { variant: 'destructive', statusKey: 'payment.rejected' },
};

export function PaymentStatusBadge({ status }: { status?: string | null }) {
  const { t } = useTranslation();
  if (!status || status === 'NotRequired' || !(status in PAYMENT_META)) {
    return null;
  }

  const key = status as Exclude<PaymentStatusValue, 'NotRequired'>;
  const meta = PAYMENT_META[key];

  return (
    <Badge variant={meta.variant} className="whitespace-nowrap">
      <StatusIcon statusKey={meta.statusKey} />
      <span>{t(`orders.paymentStatuses.${key}`)}</span>
    </Badge>
  );
}
