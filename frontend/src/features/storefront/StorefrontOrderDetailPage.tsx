import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  CreditCard,
  ExternalLink,
  MapPin,
  RotateCcw,
  ShoppingBag,
  ShoppingCart,
  Truck,
  Upload,
  XCircle,
  type IconComponent,
} from '@/shared/ui/icons';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Link,
  useLocation,
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, problemMessage } from '@/shared/api/client';
import { readBuyerDigitalDeliveries } from '@/shared/api/digital';
import { DigitalDeliveryCard } from '@/features/storefront/DigitalDeliveryCard';
import { uploadOrderReceipt } from '@/shared/api/uploads';
import { isSupportedImageFile } from '@/shared/lib/image-file';
import { cn } from '@/shared/lib/cn';
import {
  formatCardNumberDisplay,
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatOrderCode,
  toNumber,
} from '@/shared/lib/format';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n-v070-storefront';
// v0.7.0 §2.9 — the variant snapshot on each order line.
import '@/shared/lib/i18n-v070-variants';
import { copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { LightboxImage } from '@/shared/ui/lightbox-image';
import { PaymentStatusBadge } from '@/shared/ui/payment-badge';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import { OrderStatusBadge } from '@/shared/ui/status-badge';
import type { components } from '@/types/api';
import { useReorderOrder } from './cart-context';

type StorefrontShop = components['schemas']['StorefrontShopDto'];

const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;

/**
 * The four customer-facing stages, mapped onto the order statuses the API already emits
 * (`Pending`, `Confirmed`, `Preparing`, `Shipped`, `Delivered`, `Cancelled`). Both
 * `Confirmed` and `Preparing` are "accepted and being prepared" from the shopper's point
 * of view, so they share one stage.
 */
const STAGES = ['placed', 'processing', 'shipped', 'delivered'] as const;
type StageKey = (typeof STAGES)[number];

const STAGE_INDEX: Record<string, number> = {
  Pending: 0,
  Confirmed: 1,
  Preparing: 1,
  Shipped: 2,
  Delivered: 3,
};

const STAGE_LABEL_KEY: Record<StageKey, string> = {
  placed: 'orders.stagePlaced',
  processing: 'orders.stageProcessing',
  shipped: 'orders.stageShipped',
  delivered: 'orders.stageDelivered',
};

function stageIndexFor(status: string): number {
  return STAGE_INDEX[status] ?? 0;
}

/** One card shell: `h2` + optional leading icon + optional trailing badge. */
function SectionCard({
  title,
  icon: Icon,
  tone,
  badge,
  children,
}: {
  title: string;
  icon?: IconComponent;
  tone?: 'primary' | 'success' | 'destructive';
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card
      className={cn(
        'space-y-3',
        tone === 'primary' && 'border-primary/30',
        tone === 'success' && 'border-success-foreground/30',
        tone === 'destructive' && 'border-destructive/30',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {Icon ? (
            <Icon
              className={cn(
                'size-4',
                tone === 'primary' && 'text-primary-text',
                tone === 'success' && 'text-success-foreground',
                tone === 'destructive' && 'text-destructive',
                !tone && 'text-muted-foreground',
              )}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ) : null}
          <h2 className="text-section-title text-start text-foreground">{title}</h2>
        </div>
        {badge}
      </div>
      {children}
    </Card>
  );
}

export function StorefrontOrderDetailPage() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { shopSlug = '', orderId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const shop = useOutletContext<StorefrontShop>();
  const { status: authStatus } = useAuth();
  const timelineId = useId();
  const { status: reorderStatus, reorder } = useReorderOrder();

  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [cardCopied, setCardCopied] = useState(false);
  const [trackingCopied, setTrackingCopied] = useState(false);

  const lang = normalizeLanguage(i18n.language);
  const isRtl = getDirection(lang) === 'rtl';
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const isAuthenticated = authStatus === 'authenticated';
  const justPlaced = searchParams.get('placed') === '1';

  const orderQuery = useQuery({
    queryKey: ['storefront-order-detail', shopSlug, orderId],
    staleTime: 0,
    refetchOnWindowFocus: true,
    enabled: isAuthenticated && Boolean(shopSlug && orderId),
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET(
        '/api/v1/storefront/{shopSlug}/orders/{id}',
        { params: { path: { shopSlug, id: orderId } } },
      );
      if (response.status === 404) {
        return null;
      }
      if (error || !data) {
        throw new Error('Failed to load order');
      }
      return data;
    },
  });

  const receiptMutation = useMutation({
    mutationFn: async () => {
      if (!receiptFile) {
        throw new Error('No file selected');
      }
      const res = await uploadOrderReceipt(shopSlug, orderId, receiptFile);
      if (res.error || !res.data) {
        throw res.error ?? new Error('Upload failed');
      }
      return res.data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      setReceiptFile(null);
      setReceiptError(null);
      void queryClient.invalidateQueries({
        queryKey: ['storefront-order-detail', shopSlug, orderId],
      });
      void queryClient.invalidateQueries({ queryKey: ['storefront-orders', shopSlug] });
    },
    onError: (err) => {
      triggerHaptic('error');
      setReceiptError(problemMessage(err, t));
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await apiClient.POST(
        '/api/v1/storefront/{shopSlug}/orders/{id}/cancel',
        {
          params: { path: { shopSlug, id: orderId } },
          body: { reason: cancelReason.trim() || null },
        },
      );
      if (error || !data) {
        throw error ?? new Error('Cancel failed');
      }
      return data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      setShowCancelDialog(false);
      setCancelReason('');
      setErrorMsg(null);
      void queryClient.invalidateQueries({
        queryKey: ['storefront-order-detail', shopSlug, orderId],
      });
      void queryClient.invalidateQueries({ queryKey: ['storefront-orders', shopSlug] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-products', shopSlug] });
    },
    onError: (err) => {
      triggerHaptic('error');
      setErrorMsg(problemMessage(err, t));
    },
  });

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-lg py-4">
        <EmptyState
          icon={<ShoppingBag className="size-6" aria-hidden="true" />}
          title={t('storefront.myOrdersTitle')}
          description={t('storefront.myOrdersLoginRequired')}
          action={
            <Button asChild>
              <Link to="/auth">{t('storefront.goToSignIn')}</Link>
            </Button>
          }
        />
      </div>
    );
  }

  if (orderQuery.isLoading) {
    return <LoadingState rows={3} />;
  }

  if (orderQuery.isError) {
    return <ErrorState onRetry={() => void orderQuery.refetch()} />;
  }

  const order = orderQuery.data;
  if (!order) {
    return (
      <div className="mx-auto max-w-lg py-6">
        <ErrorState
          title={t('storefront.orderNotFoundTitle')}
          message={t('storefront.orderNotFoundDesc')}
          action={
            <Button asChild variant="outline">
              <Link to={`/s/${shopSlug}/orders`}>{t('storefront.backToOrders')}</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const orderCode = formatOrderCode(order.id, order.orderNumber, lang);
  // `orders.orderNumber` is `"سفارش #{{id}}"` / `"Order #{{id}}"`, so its trailing `#`
  // belongs to the code and not to the label word. Strip it here (no new i18n key) so the
  // hash can live *inside* the LTR isolate together with the digits — that is the only
  // thing that keeps `#` attached to the number on the correct side in RTL.
  //
  // The accessible name is a separate concern: an `aria-label` replaces the element text
  // in the accessible-name computation, so anything stripped from the visible label must
  // be restored there. `orders.orderNumber` with the real code keeps the hash glued to the
  // digits in both locales — the name the e2e locator and screen readers use.
  const orderNumberLabel = t('orders.orderNumber', { id: '' })
    .replace(/#\s*$/, '')
    .trim();
  const orderNumberAccessibleName = t('orders.orderNumber', { id: orderCode });
  const isCardToCard = order.paymentMethod === 'CardToCard';
  const needsReceipt =
    isCardToCard &&
    order.status === 'Pending' &&
    (order.paymentStatus === 'AwaitingReceipt' || order.paymentStatus === 'Rejected');

  // W4-2 — the cart submits the order and the receipt together; when the upload half
  // failed it navigates here with this flag. The hint disappears once a receipt lands
  // (then `needsReceipt` is false) and the existing block below is the recovery path.
  const receiptUploadFailed =
    needsReceipt &&
    (location.state as { receiptUploadFailed?: boolean } | null)?.receiptUploadFailed === true;

  const canCancel =
    order.status === 'Pending' ||
    (order.status === 'Confirmed' &&
      !shop.requireOrderApproval &&
      order.paymentStatus !== 'Verified');

  const reachedStage = stageIndexFor(order.status);
  const cancelled = order.status === 'Cancelled';

  const handleReceiptFileChange = (file: File | null) => {
    setReceiptError(null);
    if (!file) {
      setReceiptFile(null);
      return;
    }
    if (!isSupportedImageFile(file)) {
      setReceiptError(t('merchant.catalog.invalidFileType'));
      setReceiptFile(null);
      return;
    }
    if (file.size > MAX_RECEIPT_BYTES) {
      setReceiptError(t('merchant.catalog.fileTooLarge'));
      setReceiptFile(null);
      return;
    }
    setReceiptFile(file);
  };

  const handleReceiptSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!receiptFile) {
      return;
    }
    receiptMutation.mutate();
  };

  const handleCopyCard = async () => {
    if (!shop.cardNumber) {
      return;
    }
    const digits = shop.cardNumber.replace(/\D/g, '');
    const ok = await copyTextToClipboard(digits || shop.cardNumber);
    if (ok) {
      triggerHaptic('success');
      setCardCopied(true);
      window.setTimeout(() => setCardCopied(false), 2000);
    }
  };

  const handleCopyTracking = async () => {
    if (!order.trackingCode) {
      return;
    }
    const ok = await copyTextToClipboard(order.trackingCode);
    if (ok) {
      triggerHaptic('success');
      setTrackingCopied(true);
      window.setTimeout(() => setTrackingCopied(false), 2000);
    }
  };

  const shippingFee = toNumber(order.shippingAmount, 0);
  const subtotalFee = toNumber(order.subtotalAmount, 0);

  // D-W2 — the detail surface already carries the item lines, so no extra GET is needed.
  const reorderBusy = reorderStatus?.phase === 'busy';
  const handleReorder = () => {
    void reorder(order.id, async () =>
      order.items.map((item) => ({
        productId: item.productId,
        quantity: toNumber(item.quantity, 0),
        // §3.3 — a variant line is repeated as the same option, never as the plain product.
        variantId: item.variantId ?? null,
        variantOptions: item.variantOptions?.map(({ name, value }) => ({ name, value })),
      })),
    );
  };

  return (
    <div className="space-y-4">
      <Button asChild variant="ghost" size="sm" className="px-2">
        <Link to={`/s/${shopSlug}/orders`}>
          <BackIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
          <span>{t('storefront.backToOrders')}</span>
        </Link>
      </Button>

      {justPlaced ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-control border border-success-foreground/40 bg-success-soft px-4 py-3 text-sm font-medium text-success-foreground"
        >
          <CheckCircle2 className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span>{t('storefront.orderPlacedBanner')}</span>
        </div>
      ) : null}

      {/* Summary header — `formatOrderCode` is the only order-number formatter. */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1
              className="tabular-nums text-page-title text-foreground"
              aria-label={orderNumberAccessibleName}
            >
              {orderNumberLabel}{' '}
              {/* Hash + digits are one isolated LTR run — the Orders-list pattern. */}
              <bdi dir="ltr" className="inline-block tabular-nums [unicode-bidi:isolate]">
                {t('orders.orderCode', { code: orderCode })}
              </bdi>
            </h1>
            <p className="tabular-nums text-caption text-muted-foreground">
              {formatDateTime(order.placedAt, lang)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <OrderStatusBadge status={order.status} />
            <PaymentStatusBadge status={order.paymentStatus} />
          </div>
        </div>

        <dl className="space-y-1.5 border-t border-border pt-3 text-xs">
          {order.shippingMethodNameSnapshot ? (
            <>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">{t('orders.subtotal')}</dt>
                <dd className="tabular-nums text-foreground">
                  {formatMoney(
                    subtotalFee > 0 ? subtotalFee : order.totalAmount,
                    order.currency,
                    lang,
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">{t('orders.shippingCost')}</dt>
                <dd className="tabular-nums text-foreground">
                  {order.isShippingPayAtDestination
                    ? t('orders.payAtDestination')
                    : shippingFee === 0
                      ? t('orders.shippingFree')
                      : formatMoney(shippingFee, order.currency, lang)}
                </dd>
              </div>
            </>
          ) : null}
          {order.couponCode ? (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">{t('orders.coupon')}</dt>
              <dd className="tabular-nums text-foreground">
                <bdi dir="ltr" className="font-medium [unicode-bidi:isolate]">
                  {order.couponCode}
                </bdi>{' '}
                <bdi className="font-medium text-success-foreground">
                  −{formatMoney(toNumber(order.couponDiscountAmount), order.currency, lang)}
                </bdi>
              </dd>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3 pt-1 text-sm">
            <dt className="text-muted-foreground">{t('orders.total')}</dt>
            <dd className="tabular-nums text-lg font-bold text-primary-text">
              {formatMoney(order.totalAmount, order.currency, lang)}
            </dd>
          </div>
        </dl>

        {order.note ? (
          <div className="border-t border-border pt-3">
            <p className="text-caption font-medium text-muted-foreground">{t('orders.note')}</p>
            <p className="mt-1 text-sm text-foreground">{order.note}</p>
          </div>
        ) : null}
      </Card>

      {/* Order progress: placed → confirmed/processing → shipped → delivered. */}
      <Card className="space-y-3">
        <h2 id={timelineId} className="text-section-title text-start text-foreground">
          {t('orders.trackingTimelineTitle')}
        </h2>

        <ol aria-labelledby={timelineId} className="relative space-y-1">
          <span aria-hidden="true" className="absolute inset-y-2 start-3 w-px bg-border" />
          {STAGES.map((stage, index) => {
            const done = !cancelled && index < reachedStage;
            const current = !cancelled && index === reachedStage;
            return (
              <li
                key={stage}
                aria-current={current ? 'step' : undefined}
                data-stage={stage}
                data-stage-state={done ? 'done' : current ? 'current' : 'upcoming'}
                className="relative flex items-start gap-3 py-1.5"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'z-10 flex size-6 shrink-0 items-center justify-center rounded-full border-2 bg-card',
                    done
                      ? 'border-success-foreground text-success-foreground'
                      : current
                        ? 'border-primary text-primary-text'
                        : 'border-border text-muted-foreground',
                  )}
                >
                  {done ? (
                    <Check className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  ) : null}
                </span>
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      'text-sm',
                      done || current
                        ? 'font-semibold text-foreground'
                        : 'font-medium text-muted-foreground',
                    )}
                  >
                    {t(STAGE_LABEL_KEY[stage])}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {done
                      ? t('orders.stageDone')
                      : current
                        ? t('orders.stageCurrent')
                        : t('orders.stagePending')}
                  </p>
                </div>
                {current ? <Badge variant="default">{t('orders.stageCurrent')}</Badge> : null}
              </li>
            );
          })}

          {cancelled ? (
            <li
              data-stage="cancelled"
              data-stage-state="cancelled"
              aria-current="step"
              className="relative flex items-start gap-3 py-1.5"
            >
              <span
                aria-hidden="true"
                className="z-10 flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-destructive bg-card text-destructive"
              >
                <XCircle className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground">
                  {t('orders.statuses.Cancelled')}
                </p>
              </div>
            </li>
          ) : null}
        </ol>
      </Card>

      {/* Card-to-Card payment details & receipt upload (the payment deadline badge is
          gone in v0.5.0 — orders are no longer auto-cancelled on a timer). */}
      {isCardToCard ? (
        <SectionCard
          title={t('storefront.checkout.cardDetailsTitle')}
          icon={CreditCard}
          tone="primary"
        >
          {order.paymentStatus === 'Rejected' && order.paymentRejectionReason ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-control border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive-soft-foreground"
            >
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <div>
                <p className="font-semibold">{t('orders.rejectionReasonTitle')}</p>
                <p className="mt-0.5">{order.paymentRejectionReason}</p>
              </div>
            </div>
          ) : null}

          {needsReceipt && shop.cardNumber ? (
            <div className="space-y-2 rounded-control border border-border bg-background p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-caption text-muted-foreground">
                    {t('storefront.checkout.cardNumberLabel')}
                  </p>
                  <bdi
                    className="tabular-nums text-base font-bold tracking-wider text-foreground"
                    dir="ltr"
                  >
                    {formatCardNumberDisplay(shop.cardNumber)}
                  </bdi>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopyCard()}
                  aria-label={t('storefront.checkout.copyCardNumber')}
                >
                  {cardCopied ? (
                    <Check
                      className="size-4 text-success-foreground"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>
                    {cardCopied
                      ? t('storefront.checkout.cardCopied')
                      : t('storefront.checkout.copyCardNumber')}
                  </span>
                </Button>
              </div>

              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {shop.cardHolderName ? (
                  <span>
                    {t('storefront.checkout.cardHolderLabel')}:{' '}
                    <strong className="text-foreground">{shop.cardHolderName}</strong>
                  </span>
                ) : null}
                {shop.bankName ? (
                  <span>
                    {t('storefront.checkout.bankNameLabel')}:{' '}
                    <strong className="text-foreground">{shop.bankName}</strong>
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          {receiptUploadFailed ? (
            <p
              role="alert"
              className="rounded-control border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive-soft-foreground"
            >
              {t('storefront.receiptUploadFailedHint')}
            </p>
          ) : null}

          {needsReceipt ? (
            <form onSubmit={handleReceiptSubmit} className="space-y-3 border-t border-border pt-3">
              <div>
                <p className="text-sm font-semibold text-foreground">
                  {order.paymentStatus === 'Rejected'
                    ? t('storefront.checkout.reuploadReceiptTitle')
                    : t('storefront.checkout.uploadReceiptTitle')}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('storefront.checkout.uploadReceiptDesc')}
                </p>
              </div>

              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                onClick={(event) => {
                  // Reset on open, never in `onChange` (an invalidated content://
                  // URI is what surfaces as a generic network error on Android).
                  event.currentTarget.value = '';
                }}
                onChange={(e) => handleReceiptFileChange(e.target.files?.[0] ?? null)}
                className="block w-full cursor-pointer text-xs text-muted-foreground file:me-3 file:min-h-11 file:cursor-pointer file:rounded-control file:border-0 file:bg-muted file:px-3 file:text-xs file:font-medium file:text-foreground"
              />

              {receiptError ? (
                <p role="alert" className="text-caption text-destructive-soft-foreground">
                  {receiptError}
                </p>
              ) : null}

              <Button
                type="submit"
                disabled={!receiptFile || receiptMutation.isPending}
                className="w-full"
              >
                <Upload className="size-4" strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {receiptMutation.isPending
                    ? t('storefront.checkout.uploadingReceipt')
                    : t('storefront.checkout.uploadReceiptCta')}
                </span>
              </Button>
            </form>
          ) : null}

          {order.paymentStatus === 'ReceiptSubmitted' ? (
            <p
              role="status"
              className="rounded-control border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-primary-text"
            >
              {t('storefront.checkout.receiptSubmittedBanner')}
            </p>
          ) : null}

          {order.receiptUrl ? (
            <div className="space-y-2 border-t border-border pt-3">
              {/* ADR-0004 Q-D3 defaults this zoom to the merchant, but TASKS row 2.6
               * explicitly allows the customer-side zoom: the shopper must be able
               * to check that their own receipt is readable. */}
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('selection');
                  setReceiptOpen(true);
                }}
                aria-label={t('orders.zoomReceipt')}
                className="block w-full cursor-pointer overflow-hidden rounded-control border border-border bg-muted"
              >
                <img
                  src={order.receiptUrl}
                  alt={t('orders.receiptImageAlt')}
                  className="max-h-60 w-full object-contain"
                />
              </button>
              <Button asChild variant="outline" size="sm" className="w-full">
                <a href={order.receiptUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  <span>{t('orders.viewReceipt')}</span>
                </a>
              </Button>
            </div>
          ) : null}
        </SectionCard>
      ) : null}

      {/* Shipment tracking — one-tap copy of the postal tracking code. */}
      {order.carrierName || order.trackingCode ? (
        <SectionCard title={t('orders.trackingTitle')} icon={Truck} tone="success">
          <div className="space-y-1.5 text-xs">
            {order.carrierName ? (
              <p className="text-foreground">
                <span className="text-muted-foreground">{t('orders.carrierLabel')}: </span>
                <span className="font-semibold">{order.carrierName}</span>
              </p>
            ) : null}
            {order.trackingCode ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-background px-3 py-2">
                <bdi
                  className="tabular-nums font-bold text-foreground [unicode-bidi:isolate]"
                  dir="ltr"
                >
                  {order.trackingCode}
                </bdi>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopyTracking()}
                  aria-label={t('orders.copyTrackingCode')}
                >
                  {trackingCopied ? (
                    <Check
                      className="size-4 text-success-foreground"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>
                    {trackingCopied ? t('orders.trackingCopied') : t('orders.copyTrackingCode')}
                  </span>
                </Button>
                <span role="status" className="sr-only">
                  {trackingCopied ? t('orders.trackingCopied') : ''}
                </span>
              </div>
            ) : null}
            {order.shippedAt ? (
              <p className="tabular-nums text-muted-foreground">
                {formatDateTime(order.shippedAt, lang)}
              </p>
            ) : null}
          </div>
        </SectionCard>
      ) : null}

      {/* Delivery & shipping info */}
      {order.shippingMethodNameSnapshot || order.shippingAddressSnapshot ? (
        <SectionCard title={t('orders.shippingInfoTitle')} icon={MapPin}>
          <div className="space-y-1 text-xs">
            {order.shippingMethodNameSnapshot ? (
              <p className="text-foreground">
                <span className="text-muted-foreground">{t('orders.shippingMethodLabel')}: </span>
                <span className="font-medium">{order.shippingMethodNameSnapshot}</span>
              </p>
            ) : null}
            {order.recipientName || order.recipientPhone ? (
              <p className="text-foreground">
                <span className="text-muted-foreground">{t('orders.recipientLabel')}: </span>
                <span>{order.recipientName}</span>
                {order.recipientPhone ? (
                  <bdi className="tabular-nums ms-2 [unicode-bidi:isolate]" dir="ltr">
                    {order.recipientPhone}
                  </bdi>
                ) : null}
              </p>
            ) : null}
            {order.shippingAddressSnapshot ? (
              <p className="min-w-0 break-words text-foreground">
                <span className="text-muted-foreground">{t('orders.addressLabel')}: </span>
                <span>{order.shippingAddressSnapshot}</span>
              </p>
            ) : null}
            {order.shippingPostalCode ? (
              <p className="tabular-nums text-muted-foreground">
                {t('orders.postalCodeLabel')}:{' '}
                <bdi dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                  {order.shippingPostalCode}
                </bdi>
              </p>
            ) : null}
          </div>
        </SectionCard>
      ) : null}

      {/* Order items */}
      <SectionCard title={t('orders.itemsTitle')}>
        <ul className="divide-y divide-border">
          {order.items.map((item) => {
            const variantCaption =
              item.variantOptions && item.variantOptions.length > 0
                ? item.variantOptions.map((option) => option.value).join(' / ')
                : (item.variantLabel ?? null);
            return (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{item.productNameSnapshot}</p>
                  {variantCaption ? (
                    <p
                      data-testid="order-item-variant"
                      className="truncate text-xs text-muted-foreground"
                    >
                      {t('storefront.variantLinePrefix', { label: variantCaption })}
                    </p>
                  ) : null}
                  <p className="tabular-nums text-xs text-muted-foreground">
                    {t('orders.quantity', { count: formatNumber(toNumber(item.quantity), lang) })} ×{' '}
                    {formatMoney(item.unitPrice, order.currency, lang)}
                  </p>
                </div>
                <span className="tabular-nums shrink-0 font-semibold text-foreground">
                  {formatMoney(item.lineTotal, order.currency, lang)}
                </span>
              </li>
            );
          })}
        </ul>
      </SectionCard>

      {/* v0.6.0 F2a — «اقلام تحویل‌شده». The card is a no-op unless the API returned
          Delivered rows for this buyer's own order (§5.1), so a physical-only order is
          byte-identical to before. */}
      <DigitalDeliveryCard
        shopSlug={shopSlug}
        orderId={order.id}
        deliveries={readBuyerDigitalDeliveries(order)}
      />

      <div className="space-y-2">
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          disabled={reorderBusy || order.items.length === 0}
          onClick={handleReorder}
        >
          <RotateCcw className="size-4" strokeWidth={1.75} aria-hidden="true" />
          <span>
            {reorderBusy ? t('storefront.repeatOrderBusy') : t('storefront.repeatOrder')}
          </span>
        </Button>

        {reorderStatus?.phase === 'done' ? (
          <div
            role="status"
            className="space-y-2 rounded-control border border-border bg-card p-3 text-caption"
          >
            {reorderStatus.added > 0 ? (
              <p className="text-success-foreground">
                {t('storefront.repeatOrderSuccess', {
                  count: formatNumber(reorderStatus.added, lang),
                })}
              </p>
            ) : null}
            {reorderStatus.skipped > 0 ? (
              <p className="text-warning-foreground">
                {t('storefront.repeatOrderSkipped', {
                  count: formatNumber(reorderStatus.skipped, lang),
                })}
              </p>
            ) : null}
            <Button asChild variant="outline" size="sm" className="w-full">
              <Link to={`/s/${shopSlug}/cart`}>
                <ShoppingCart className="size-4" strokeWidth={1.75} aria-hidden="true" />
                <span>{t('storefront.viewCart')}</span>
              </Link>
            </Button>
          </div>
        ) : reorderStatus?.phase === 'failed' ? (
          <p
            role="alert"
            className="rounded-control border border-destructive/40 bg-destructive/10 p-3 text-caption text-destructive-soft-foreground"
          >
            {problemMessage(reorderStatus.error, t, 'storefront.repeatOrderFailed')}
          </p>
        ) : null}
      </div>

      {/* Customer cancel action — the dialog is the only mutation gate (A7). */}
      {canCancel ? (
        <>
          <Button
            type="button"
            variant="destructive"
            className="w-full"
            onClick={() => {
              triggerHaptic('warning');
              setShowCancelDialog(true);
            }}
          >
            <XCircle className="size-4" strokeWidth={1.75} aria-hidden="true" />
            <span>{t('storefront.cancelOrderButton')}</span>
          </Button>

          <ConfirmDialog
            open={showCancelDialog}
            title={t('storefront.cancelOrderConfirmTitle')}
            description={
              order.status === 'Confirmed'
                ? t('storefront.checkout.cancelOrderConfirmAutoDesc')
                : t('storefront.cancelOrderConfirmDesc')
            }
            confirmLabel={t('storefront.cancelOrderButton')}
            variant="destructive"
            busy={cancelMutation.isPending}
            onConfirm={() => cancelMutation.mutate()}
            onCancel={() => setShowCancelDialog(false)}
          >
            <div className="space-y-1.5">
              <Label htmlFor="cancel-reason">{t('storefront.cancelReasonLabel')}</Label>
              <Input
                id="cancel-reason"
                inputMode="text"
                autoComplete="off"
                maxLength={500}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={t('storefront.cancelReasonPlaceholder')}
              />
            </div>

            {errorMsg ? (
              <p role="alert" className="text-caption text-destructive-soft-foreground">
                {errorMsg}
              </p>
            ) : null}
          </ConfirmDialog>
        </>
      ) : null}

      {/* Append-only audit trail of every transition. */}
      {order.statusHistory.length > 0 ? (
        <Card className="space-y-2.5">
          <details className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2">
              <h2 className="text-section-title text-start text-foreground">
                {t('storefront.orderDetail.historyTitle')}
              </h2>
              <span className="flex shrink-0 items-center gap-2">
                <span className="tabular-nums text-caption text-muted-foreground">
                  {formatNumber(order.statusHistory.length, lang)}
                </span>
                {/* 3.4 — same disclosure affordance as the merchant panel: the row is
                    collapsible, and nothing said so. */}
                <ChevronDown
                  className="size-4 text-muted-foreground transition-transform duration-[250ms] ease-out group-open:rotate-180 motion-reduce:transition-none"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </span>
            </summary>

            <ol className="mt-2 space-y-2">
              {order.statusHistory.map((entry) => {
                // The creation event has no previous status, and the API omits null-valued
                // properties (`DefaultIgnoreCondition = WhenWritingNull`), so it arrives
                // with `fromStatus` missing entirely. `== null` covers null and undefined;
                // this is the single place that decision is made.
                const isCreationEvent = entry.fromStatus == null;
                const noteText = isCreationEvent
                  ? t('orders.orderPlacedEvent')
                  : entry.reason === 'auto_confirmed'
                    ? t('orders.autoConfirmedEvent')
                    : entry.reason === 'payment_verified'
                      ? t('orders.paymentVerifiedEvent')
                      : entry.reason === 'payment_expired'
                        ? t('orders.paymentExpiredEvent')
                        : entry.reason && entry.reason !== 'Order placed.'
                          ? entry.reason
                          : null;

                return (
                  <li
                    key={entry.id}
                    className="rounded-control border border-border bg-background px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <OrderStatusBadge status={entry.toStatus} />
                      <span className="tabular-nums text-muted-foreground">
                        {formatDate(entry.occurredAt, lang)}
                      </span>
                    </div>
                    {noteText ? <p className="mt-1 text-foreground">{noteText}</p> : null}
                  </li>
                );
              })}
            </ol>
          </details>
        </Card>
      ) : null}

      <LightboxImage
        open={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        images={
          order.receiptUrl ? [{ src: order.receiptUrl, alt: t('orders.receiptImageAlt') }] : []
        }
        title={t('orders.receiptImageAlt')}
      />
    </div>
  );
}
