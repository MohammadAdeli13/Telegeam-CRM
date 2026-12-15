import '@/shared/lib/i18n-v030c';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, extractProblemMessage, problemMessage } from '@/shared/api/client';
import { formatDate, formatMoney, formatNumber, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Check, Copy, Pencil, Plus, Tag, Trash2 } from '@/shared/ui/icons';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { EmptyState, ErrorState } from '@/shared/ui/state-views';
import { Switch } from '@/shared/ui/switch';
import { CouponFormSheet } from './CouponFormSheet';
import { COUPONS_PAGE_SIZE, couponsFamilyKey, useCouponsQuery, type CouponDto } from './coupons-api';

/**
 * The one summary a list row shows for the discount itself: «۲۵٪» for percent,
 * «۵۰٬۰۰۰ تومان» for fixed — rendered inside the row's isolated tabular <bdi>.
 */
function couponValueSummary(
  coupon: Pick<CouponDto, 'type' | 'value'>,
  currency: string,
  lang: string,
): string {
  if (coupon.type === 'fixed') {
    return formatMoney(coupon.value, currency, lang);
  }
  return `${formatNumber(coupon.value, lang, { maximumFractionDigits: 0 })}${
    lang.startsWith('fa') ? '٪' : '%'
  }`;
}

/**
 * The «کدهای تخفیف» tab (request §5.4/§5.6, ADR-0011): a paged list of coupon
 * rows — isolated code, type+value summary, usage, active badge, expiry — with
 * one-tap copy (clipboard + haptic + «کپی شد»), edit, activate/deactivate and a
 * confirmed delete. Server problems map through `t('errors.…')` and the raw
 * `detail` only travels in `data-error-detail`.
 */
export function MerchantCouponsTab({
  tenantKey,
  currency,
}: {
  tenantKey: string;
  currency: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const couponsQuery = useCouponsQuery({ tenantKey, page });
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<CouponDto | null>(null);
  const [deleting, setDeleting] = useState<CouponDto | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ message: string; detail: string } | null>(null);

  const coupons = couponsQuery.data?.items ?? [];
  const total = toNumber(couponsQuery.data?.total, 0);
  const pageSize = toNumber(couponsQuery.data?.pageSize, COUPONS_PAGE_SIZE);

  const invalidateCoupons = () => {
    void queryClient.invalidateQueries({ queryKey: couponsFamilyKey(tenantKey) });
  };

  const toggleMutation = useMutation({
    mutationFn: async (coupon: CouponDto) => {
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/coupons/{id}', {
        params: { path: { id: coupon.id } },
        body: { isActive: !coupon.isActive },
      });
      if (error || !data) {
        throw error ?? new Error('Coupon toggle failed');
      }
      return data;
    },
    onSuccess: (_data, coupon) => {
      triggerHaptic('success');
      setActionError(null);
      // The list row flips immediately; the server copy is revalidated behind it.
      queryClient.setQueriesData<{ items: CouponDto[] }>(
        { queryKey: couponsFamilyKey(tenantKey) },
        (current) =>
          current
            ? {
                ...current,
                items: current.items.map((row) =>
                  row.id === coupon.id ? { ...row, isActive: !coupon.isActive } : row,
                ),
              }
            : current,
      );
      invalidateCoupons();
    },
    onError: (error) => {
      triggerHaptic('error');
      setActionError({
        message: problemMessage(error, t),
        detail: extractProblemMessage(error, ''),
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (coupon: CouponDto) => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/coupons/{id}', {
        params: { path: { id: coupon.id } },
      });
      if (error) {
        throw error;
      }
      return true;
    },
    onSuccess: () => {
      triggerHaptic('success');
      setActionError(null);
      setDeleting(null);
      invalidateCoupons();
    },
    onError: (error) => {
      triggerHaptic('error');
      setActionError({
        message: problemMessage(error, t),
        detail: extractProblemMessage(error, ''),
      });
    },
  });

  const handleCopy = async (coupon: CouponDto) => {
    const ok = await copyTextToClipboard(coupon.code);
    if (ok) {
      triggerHaptic('success');
      setCopiedId(coupon.id);
      window.setTimeout(
        () => setCopiedId((current) => (current === coupon.id ? null : current)),
        2000,
      );
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-section-title text-foreground">{t('merchant.discounts.tabCoupons')}</h2>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setEditing(null);
            setSheetOpen(true);
          }}
          data-testid="coupon-create"
        >
          <Plus className="size-4" aria-hidden="true" />
          <span>{t('merchant.coupons.newCoupon')}</span>
        </Button>
      </div>

      {actionError ? (
        <p
          role="alert"
          data-testid="coupon-action-error"
          data-error-detail={actionError.detail}
          className="text-caption text-destructive"
        >
          {actionError.message}
        </p>
      ) : null}

      {couponsQuery.isLoading ? (
        <SkeletonGroup variant="row" count={2} />
      ) : couponsQuery.isError ? (
        <ErrorState onRetry={() => void couponsQuery.refetch()} />
      ) : coupons.length === 0 ? (
        <EmptyState
          icon={<Tag className="size-6" aria-hidden="true" />}
          title={t('merchant.coupons.empty')}
          description={t('merchant.coupons.emptyHint')}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setEditing(null);
                setSheetOpen(true);
              }}
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>{t('merchant.coupons.newCoupon')}</span>
            </Button>
          }
        />
      ) : (
        <>
          <ul className="space-y-3" data-testid="coupon-list">
            {coupons.map((coupon) => (
              <li
                key={coupon.id}
                className="space-y-2 rounded-control border border-border bg-card p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <bdi
                    dir="ltr"
                    className="min-w-0 truncate font-bold text-foreground [unicode-bidi:isolate]"
                  >
                    {coupon.code}
                  </bdi>
                  <Badge variant={coupon.isActive ? 'success' : 'secondary'} className="shrink-0">
                    {coupon.isActive
                      ? t('merchant.coupons.badgeActive')
                      : t('merchant.coupons.badgeInactive')}
                  </Badge>
                </div>

                {/* v0.3.0-c §2.5 — the two advanced conditions as readable
                    summary pills. The row wraps and each badge carries its full
                    sentence, so no user-facing copy is ever truncated. */}
                {coupon.applicableTagName || coupon.allowOnDiscountedProducts === false ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {coupon.applicableTagName ? (
                      <Badge variant="info" data-testid={`coupon-tag-badge-${coupon.id}`}>
                        {t('merchant.coupons.tagBadge', { tag: coupon.applicableTagName })}
                      </Badge>
                    ) : null}
                    {coupon.allowOnDiscountedProducts === false ? (
                      <Badge variant="warning" data-testid={`coupon-no-discount-badge-${coupon.id}`}>
                        {t('merchant.coupons.noDiscountedBadge')}
                      </Badge>
                    ) : null}
                  </div>
                ) : null}

                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
                  {/* The discount summary is one isolated money/percent run. */}
                  <bdi className="tabular-nums font-medium text-foreground">
                    {couponValueSummary(coupon, currency, lang)}
                  </bdi>
                  <span aria-hidden="true">·</span>
                  {/* §2.1 — a `dir="ltr"` isolate so the slash never re-orders, with the
                      RUN ORDER chosen per locale: fa paints limit-then-used left→right, which an RTL
                      reader reads as «۰ از ۲»; en paints used-then-limit («0 / 2»).
                      Each side is its own <bdi> so Persian/Arabic digits stay isolated. */}
                  <span
                    dir="ltr"
                    data-testid={`coupon-usage-${coupon.id}`}
                    className="inline-block whitespace-nowrap tabular-nums [unicode-bidi:isolate]"
                  >
                    {lang === 'fa' ? (
                      <>
                        <bdi>
                          {coupon.usageLimit === null || coupon.usageLimit === undefined
                            ? '∞'
                            : formatNumber(coupon.usageLimit, lang)}
                        </bdi>
                        {' / '}
                        <bdi>{formatNumber(coupon.usedCount, lang)}</bdi>
                      </>
                    ) : (
                      <>
                        <bdi>{formatNumber(coupon.usedCount, lang)}</bdi>
                        {' / '}
                        <bdi>
                          {coupon.usageLimit === null || coupon.usageLimit === undefined
                            ? '∞'
                            : formatNumber(coupon.usageLimit, lang)}
                        </bdi>
                      </>
                    )}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums whitespace-nowrap">
                    {coupon.expiresAt
                      ? t('merchant.coupons.expiresOn', {
                          date: formatDate(coupon.expiresAt, lang),
                        })
                      : t('merchant.coupons.noExpiry')}
                  </span>
                </p>

                <div className="flex items-center justify-end gap-1">
                  {copiedId === coupon.id ? (
                    <span
                      role="status"
                      className="me-auto text-caption text-success-foreground"
                    >
                      {t('merchant.coupons.copied')}
                    </span>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="shrink-0"
                    onClick={() => void handleCopy(coupon)}
                    aria-label={t('merchant.coupons.copyCode')}
                    data-testid={`coupon-copy-${coupon.code}`}
                  >
                    {copiedId === coupon.id ? (
                      <Check className="size-4 text-success-foreground" aria-hidden="true" />
                    ) : (
                      <Copy className="size-4" aria-hidden="true" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="shrink-0"
                    onClick={() => {
                      setEditing(coupon);
                      setSheetOpen(true);
                    }}
                    aria-label={t('merchant.coupons.editFor', { code: coupon.code })}
                    data-testid={`coupon-edit-${coupon.code}`}
                  >
                    <Pencil className="size-4" aria-hidden="true" />
                  </Button>
                  <Switch
                    checked={coupon.isActive}
                    onCheckedChange={() => toggleMutation.mutate(coupon)}
                    disabled={toggleMutation.isPending}
                    ariaLabel={t('merchant.coupons.toggleFor', { code: coupon.code })}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="shrink-0 text-destructive"
                    onClick={() => setDeleting(coupon)}
                    aria-label={t('merchant.coupons.deleteFor', { code: coupon.code })}
                    data-testid={`coupon-delete-${coupon.code}`}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>

          {page * pageSize < total ? (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => setPage((current) => current + 1)}
            >
              {t('common.loadMore')}
            </Button>
          ) : null}
        </>
      )}

      <CouponFormSheet
        open={sheetOpen}
        editing={editing}
        currency={currency}
        tenantKey={tenantKey}
        onClose={() => setSheetOpen(false)}
      />

      <ConfirmDialog
        open={deleting !== null}
        title={t('merchant.coupons.deleteTitle')}
        description={t('merchant.coupons.confirmDelete', { code: deleting?.code ?? '' })}
        confirmLabel={t('common.delete')}
        busy={deleteMutation.isPending}
        onConfirm={() => {
          if (deleting) {
            deleteMutation.mutate(deleting);
          }
        }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
