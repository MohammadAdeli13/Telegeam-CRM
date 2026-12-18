import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { shopProfileQueryKey } from './shop-query';
import { AlertTriangle, Check, CheckCircle2, Copy, CreditCard, XCircle, ZoomIn } from '@/shared/ui/icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invalidateOrderCaches } from '@/features/merchant/merchant-state';
import { apiClient, problemMessage } from '@/shared/api/client';
import {
  formatCardNumberDisplay,
  formatDateTime,
  formatMoney,
  formatOrderCode,
  formatOrderMoney,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { LightboxImage } from '@/shared/ui/lightbox-image';
import { PaymentStatusBadge } from '@/shared/ui/payment-badge';
import type { components } from '@/types/api';

type OrderDetail = components['schemas']['OrderDetailDto'];

/**
 * W7-9 / W7-11 — the card-to-card receipt review block, one component for both
 * surfaces: the orders-page detail region and the dashboard «بررسی فیش» modal.
 *
 * It owns the whole review: the bank-verification banner (order number and
 * amount as two identical start-aligned label/value columns — the `#code` is an
 * isolated `<bdi dir="ltr">` run, never a `dir`-flipped block that jumps to the
 * opposite edge), the payment header with its status badge, the receipt
 * thumbnail that opens the lightbox, the stored rejection reason, and the
 * approve / reject-with-reason buttons behind one
 * `POST /merchant/orders/{id}/payment-decision` mutation. A successful decision
 * invalidates every order-derived slice and calls `onDecided` so the caller can
 * close its own surface (the dashboard modal).
 *
 * A non-card-to-card order renders nothing: the caller keeps its own layout.
 */
export function ReceiptReviewPanel({
  tenantKey,
  orderId,
  order,
  readOnly = false,
  onDecided,
}: {
  tenantKey: string;
  orderId: string;
  order: OrderDetail;
  /**
   * v0.8.0 §7.2 — a member without `orders.manage` may read the receipt (banner,
   * summary, thumbnail, the stored rejection reason, the amount copy) but the
   * approve / reject pair and the reason field it feeds are not painted at all,
   * rather than painted and refused by the API.
   */
  readOnly?: boolean;
  onDecided?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);

  const [rejectReason, setRejectReason] = useState('');
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  // Wave 10 B-3 — one-tap «کپی مبلغ» on the receipt summary card.
  const [amountCopyState, setAmountCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  /**
   * Wave 10 B-3 (review fix) — the destination card belongs in a reconciliation
   * view: the merchant must be able to read the number the money had to reach.
   *
   * It shares the `shopProfileQueryKey` identity with the settings page on
   * purpose: that is the key the shop PATCH invalidates, so a merchant who changes
   * the card and then opens a receipt can never be shown the old number. The query
   * only runs for a card-to-card order, an error stays an error (React Query retries
   * and the row simply does not render), and a shop without a card number renders
   * no row at all rather than an empty frame.
   */
  const shopCardQuery = useQuery({
    queryKey: shopProfileQueryKey(tenantKey),
    enabled: order.paymentMethod === 'CardToCard',
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/shop');
      if (error || !data) {
        throw new Error('Failed to load the shop profile');
      }
      return data;
    },
    select: (shop) =>
      shop.cardNumber
        ? {
            cardNumber: shop.cardNumber,
            bankName: shop.bankName ?? null,
            cardHolderName: shop.cardHolderName ?? null,
          }
        : null,
  });
  const shopCard = shopCardQuery.data ?? null;

  const handleCopyAmount = async () => {
    // ASCII digits without grouping: the clipboard payload must paste straight into a
    // banking app's amount field, which does not accept Persian numerals.
    const ok = await copyTextToClipboard(String(Math.round(toNumber(order.totalAmount))));
    triggerHaptic(ok ? 'success' : 'error');
    setAmountCopyState(ok ? 'copied' : 'failed');
    if (ok) {
      window.setTimeout(() => setAmountCopyState('idle'), 2200);
    }
  };

  const paymentDecisionMutation = useMutation({
    mutationFn: async (approve: boolean) => {
      const { data, error } = await apiClient.POST(
        '/api/v1/merchant/orders/{id}/payment-decision',
        {
          params: { path: { id: orderId } },
          body: {
            approve,
            reason: approve ? null : rejectReason.trim() || null,
          },
        },
      );
      if (error || !data) {
        throw error ?? new Error('Payment decision failed');
      }
      return data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      setRejectReason('');
      setPaymentError(null);
      invalidateOrderCaches(queryClient, tenantKey, orderId);
      onDecided?.();
    },
    onError: (err) => {
      triggerHaptic('error');
      setPaymentError(problemMessage(err, t));
    },
  });

  if (order.paymentMethod !== 'CardToCard') {
    return null;
  }

  // Receipt that the merchant still has to check against the bank.
  const awaitingBankReview = order.paymentStatus === 'ReceiptSubmitted';
  const receiptImages = order.receiptUrl
    ? [{ src: order.receiptUrl, alt: t('orders.receiptImageAlt') }]
    : [];

  return (
    <div className="space-y-3">
      {/* Bank-verification banner: the merchant must match this amount in the bank. */}
      {awaitingBankReview ? (
        <div
          role="status"
          className="space-y-2 rounded-control border border-warning-foreground/40 bg-warning-soft p-3 text-warning-foreground"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="text-caption font-semibold">{t('orders.fakeReceiptWarning')}</p>
          </div>
          {/* W6-5 + W7-9 — two balanced columns plus one full-width timestamp: each
              label/value pair is one start-aligned block, so no value escapes to the
              opposite edge in either direction. */}
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <div className="min-w-0 space-y-0.5">
              <dt className="whitespace-nowrap">{t('orders.bankVerificationAmountLabel')}</dt>
              <dd className="text-sm font-bold text-foreground">
                <bdi className="tabular-nums">
                  {formatMoney(order.totalAmount, order.currency, lang)}
                </bdi>
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="whitespace-nowrap">{t('orders.bankVerificationOrderRefLabel')}</dt>
              <dd className="text-sm font-bold text-foreground">
                <bdi dir="ltr" className="tabular-nums">
                  #{formatOrderCode(order.id, order.orderNumber, lang)}
                </bdi>
              </dd>
            </div>
            {order.receiptSubmittedAt ? (
              <div className="col-span-2 min-w-0 space-y-0.5">
                <dt className="whitespace-nowrap">{t('orders.receiptSubmittedAtLabel')}</dt>
                <dd className="tabular-nums whitespace-nowrap font-semibold text-foreground">
                  {formatDateTime(order.receiptSubmittedAt, lang)}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}

      {/* Card-to-Card receipt review: the thumbnail opens the full-screen lightbox. */}
      <div className="space-y-3 rounded-control border border-primary/30 bg-background p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CreditCard className="size-4 text-primary-text" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">
              {t('orders.paymentTitle')} ({t('orders.paymentMethods.CardToCard')})
            </h3>
          </div>
          <PaymentStatusBadge status={order.paymentStatus} />
        </div>

        {/* Wave 10 B-3 — the receipt summary card: the order reference, the exact
            amount to match in the bank (one-tap copy) and, when the shop has one, the
            destination card the money had to reach. */}
        <div className="space-y-2 rounded-control border border-border bg-muted p-3">
          <h3 className="text-label text-foreground">{t('orders.receiptSummaryTitle')}</h3>

          <div className="flex items-end justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <p className="text-caption text-muted-foreground">
                {t('orders.bankVerificationOrderRefLabel')}
              </p>
              <p className="text-sm font-bold text-foreground">
                <bdi
                  dir="ltr"
                  className="inline-block tabular-nums [unicode-bidi:isolate]"
                >
                  #{formatOrderCode(order.id, order.orderNumber, lang)}
                </bdi>
              </p>
            </div>

            <div className="min-w-0 space-y-0.5 text-end">
              <p className="text-caption text-muted-foreground">
                {t('orders.bankVerificationAmountLabel')}
              </p>
              <p className="text-sm font-bold text-foreground">
                <bdi className="tabular-nums">{formatMoney(order.totalAmount, order.currency, lang)}</bdi>
              </p>
            </div>
          </div>

          {shopCard ? (
            <div className="space-y-0.5 border-t border-border pt-2">
              <p className="text-caption text-muted-foreground">
                {t('orders.bankVerificationDestinationLabel')}
              </p>
              <p
                dir="ltr"
                className="text-start text-sm font-bold tabular-nums text-foreground [unicode-bidi:isolate]"
              >
                {formatCardNumberDisplay(shopCard.cardNumber)}
              </p>
              {shopCard.bankName || shopCard.cardHolderName ? (
                <p className="truncate text-caption text-muted-foreground">
                  {[shopCard.bankName, shopCard.cardHolderName].filter(Boolean).join(' · ')}
                </p>
              ) : null}
            </div>
          ) : null}

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => void handleCopyAmount()}
          >
            {amountCopyState === 'copied' ? (
              <Check className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <Copy className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span>{amountCopyState === 'copied' ? t('orders.amountCopied') : t('orders.copyAmount')}</span>
          </Button>
          <span className="sr-only" aria-live="polite">
            {amountCopyState === 'copied' ? t('orders.amountCopied') : ''}
          </span>
          {amountCopyState === 'failed' ? (
            <p className="text-caption text-destructive-soft-foreground">{t('merchant.copyFailed')}</p>
          ) : null}
        </div>

        {order.receiptUrl ? (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('selection');
                setReceiptOpen(true);
              }}
              aria-label={t('orders.zoomReceipt')}
              className="block min-h-11 w-full cursor-pointer overflow-hidden rounded-control border border-input bg-muted"
            >
              <img
                src={order.receiptUrl}
                alt={t('orders.receiptImageAlt')}
                className="max-h-64 w-full object-contain"
              />
            </button>
            <p className="text-caption flex items-center gap-1.5 text-muted-foreground">
              <ZoomIn className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('orders.tapToZoomReceipt')}</span>
            </p>
          </div>
        ) : null}

        {order.paymentStatus === 'Rejected' && order.paymentRejectionReason ? (
          <p className="rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <strong>{t('orders.rejectionReasonTitle')}:</strong> {order.paymentRejectionReason}
          </p>
        ) : null}

        {!readOnly && order.status === 'Pending' && order.paymentStatus === 'ReceiptSubmitted' ? (
          <div className="space-y-3 border-t border-border pt-3">
            <div className="space-y-1">
              <Label htmlFor="payment-reject-reason">{t('orders.rejectReasonLabel')}</Label>
              <Input
                id="payment-reject-reason"
                maxLength={500}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder={t('orders.rejectReasonPlaceholder')}
              />
            </div>

            {paymentError ? (
              <p role="status" className="text-xs text-destructive">
                {paymentError}
              </p>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                disabled={paymentDecisionMutation.isPending}
                onClick={() => paymentDecisionMutation.mutate(true)}
              >
                <CheckCircle2 className="size-4" aria-hidden="true" />
                <span>
                  {paymentDecisionMutation.isPending
                    ? t('orders.paymentDecisionBusy')
                    : t('orders.approvePayment')}
                </span>
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={paymentDecisionMutation.isPending}
                onClick={() => paymentDecisionMutation.mutate(false)}
              >
                <XCircle className="size-4" aria-hidden="true" />
                <span>{t('orders.rejectPayment')}</span>
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <LightboxImage
        open={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        images={receiptImages}
        title={t('orders.receiptImageAlt')}
        topBanner={
          <dl className="grid grid-cols-2 gap-2 rounded-control border border-border bg-card px-3 py-2 text-caption text-foreground">
            <div className="min-w-0 space-y-0.5">
              <dt>{t('orders.bankVerificationOrderRefLabel')}</dt>
              <dd className="font-semibold tabular-nums">
                <bdi dir="ltr" className="[unicode-bidi:isolate]">
                  #{formatOrderCode(order.id, order.orderNumber, lang)}
                </bdi>
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt>{t('orders.bankVerificationAmountLabel')}</dt>
              <dd className="font-semibold tabular-nums">
                {formatOrderMoney(order.totalAmount, order.currency, order.currency, lang)}
              </dd>
            </div>
          </dl>
        }
      />
    </div>
  );
}
