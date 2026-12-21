import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getDigitalConfig, digitalProblemKey, retryOrderDigitalDelivery } from '@/shared/api/digital';
import { formatNumber } from '@/shared/lib/format';
import '@/shared/lib/i18n-v060';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Package, RefreshCw } from '@/shared/ui/icons';

/** `Verified` and the pay-on-delivery / no-payment path are the delivery gate. */
const DELIVERABLE_PAYMENT = new Set(['Verified', 'NotRequired']);

/**
 * The merchant's digital-delivery card on an order.
 *
 * §5.1 / B2 boundary: the **buyer** DTO carries `digitalDeliveries`; the merchant
 * order DTO does not, and §8.2 has no merchant route that returns a per-item
 * delivery status (`OrderDetailDto.DigitalDeliveries` is deliberately null on
 * merchant responses). So this card renders **no per-item status at all** — it only
 * uses the products' configs to decide whether the order's basket is digital, then
 * shows the one answer the server actually gives: the retry result
 * (`{ retried, delivered, outOfStock }`). Rendering a status per line would be a lie
 * about server state, and rendering a code value would break DTO isolation.
 */
export function OrderDigitalCard({
  tenantKey,
  orderId,
  items,
  paymentStatus,
  readOnly = false,
}: {
  tenantKey: string;
  orderId: string;
  items: { productId: string; productNameSnapshot: string; quantity: number; variantId?: string | null; variantLabel?: string | null }[];
  paymentStatus: string;
  /**
   * v0.8.0 §7.2 — a member without `orders.manage` still sees that the basket is
   * digital and what the delivery gate is; the retry button is the only write on
   * this card and is not painted for him.
   */
  readOnly?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const [result, setResult] = useState<{ retried: number; delivered: number; outOfStock: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const digitalTargets = [...new Map(items.map((item) => [`${item.productId}:${item.variantId ?? ''}`, item])).values()];

  const configQueries = useQueries({
    queries: digitalTargets.map((item) => ({
      queryKey: item.variantId
        ? ['merchant', tenantKey, 'digital-config', item.productId, item.variantId]
        : ['merchant', tenantKey, 'digital-config', item.productId],
      staleTime: 5 * 60_000,
      retry: false,
      queryFn: async () => {
        const response = await getDigitalConfig(item.productId, item.variantId ?? undefined);
        if (response.error || !response.data) {
          throw response.error ?? new Error('digital config failed');
        }
        return response.data;
      },
    })),
  });

  const configs = new Map<string, NonNullable<(typeof configQueries)[number]['data']>>();
  digitalTargets.forEach((item, index) => {
    const data = configQueries[index]?.data;
    if (data) {
      configs.set(`${item.productId}:${item.variantId ?? ''}`, data);
    }
  });

  const digitalItems = items.filter((item) => configs.get(`${item.productId}:${item.variantId ?? ''}`)?.enabled);
  const loading = configQueries.some((query) => query.isPending);

  const retryMutation = useMutation({
    mutationFn: async () => {
      const response = await retryOrderDigitalDelivery(orderId);
      if (response.error || !response.data) {
        throw response.error ?? new Error('digital retry failed');
      }
      return response.data;
    },
    onSuccess: (data) => {
      triggerHaptic(data.delivered > 0 ? 'success' : 'warning');
      setFailure(null);
      setResult(data);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'order-detail', orderId] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'digital-config'] });
    },
    onError: (error) => {
      triggerHaptic('error');
      setResult(null);
      setFailure(digitalProblemKey(error, 'merchant'));
    },
  });

  if (loading || digitalItems.length === 0) {
    return null;
  }

  const deliverable = DELIVERABLE_PAYMENT.has(paymentStatus);

  return (
    <div
      className="space-y-2 rounded-control border border-info-foreground/30 bg-background p-3"
      data-testid="order-digital-card"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Package className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          {t('merchant.digital.orderTitle')}
        </h3>
        {!deliverable ? (
          <Badge variant="warning" className="whitespace-nowrap">
            {t('merchant.digital.orderStatusPending')}
          </Badge>
        ) : null}
      </div>

      {!deliverable ? (
        <p className="text-caption text-muted-foreground">{t('merchant.digital.orderAwaitingPayment')}</p>
      ) : null}

      <ul className="space-y-1 text-caption text-muted-foreground">
        {digitalItems.map((item) => (
          <li key={`${item.productId}:${item.variantId ?? ''}`}>
            {item.productNameSnapshot}
            {item.variantLabel ? ` · ${item.variantLabel}` : ''}
            {' · '}
            <bdi>{formatNumber(item.quantity, lang)}</bdi>
          </li>
        ))}
      </ul>

      {readOnly ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          disabled={!deliverable || retryMutation.isPending}
          onClick={() => retryMutation.mutate()}
        >
          <RefreshCw
            className={retryMutation.isPending ? 'size-4 animate-spin' : 'size-4'}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          {retryMutation.isPending ? t('merchant.digital.orderRetrying') : t('merchant.digital.orderRetry')}
        </Button>
      )}

      {failure ? (
        <p role="status" className="text-caption text-destructive-soft-foreground">
          {t(failure)}
        </p>
      ) : null}
      {result ? (
        <p role="status" className="text-caption tabular-nums text-foreground">
          {result.retried === 0 ? (
            t('merchant.digital.orderRetryNothing')
          ) : (
            <>
              {t('merchant.digital.orderRetryDelivered')} <bdi>{formatNumber(result.delivered, lang)}</bdi>
              {' · '}
              {t('merchant.digital.orderRetryOutOfStock')} <bdi>{formatNumber(result.outOfStock, lang)}</bdi>
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}
