import '@/shared/lib/i18n-v030c';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, problemMessage, PROBLEM_CODE_KEYS } from '@/shared/api/client';
import { formatNumber, formatOrderCode } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { Label } from '@/shared/ui/label';
import { Select } from '@/shared/ui/select';
import { Textarea } from '@/shared/ui/textarea';
import type { OrderStatusValue } from '@/shared/ui/status-badge';
import type { components } from '@/types/api';
import { ORDER_STATUS_LIST } from './merchant-state';

type BulkResult = components['schemas']['BulkOrderStatusResultDto'];

/**
 * Every cache slice a bulk status write touches: the lists (and the per-status
 * count badges that hang off them), plus each affected order's own detail and
 * history so an already-open row shows the new status without a manual refresh.
 * Prefix keys cover the slices whose id we do not know (a page of results), the
 * per-id keys cover the rows this batch actually changed.
 */
function invalidateBulkOrderCaches(
  queryClient: QueryClient,
  tenantKey: string,
  orderIds: readonly string[],
): void {
  for (const slice of ['order-detail', 'order-history']) {
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, slice] });
    for (const orderId of orderIds) {
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, slice, orderId] });
    }
  }
  for (const slice of [
    'orders',
    'order-count',
    'order-total',
    'kpi-pending-orders',
    'recent-orders',
  ]) {
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, slice] });
  }
}

/** `errors.<code>` when the wire code is allow-listed, else the generic copy. */
function reasonLabel(code: string | null, translate: (key: string) => string): string {
  if (!code) {
    return translate('app.errorTitle');
  }
  const entry = Object.entries(PROBLEM_CODE_KEYS).find(([wire]) => wire === code);
  return entry ? translate(entry[1]) : translate('app.errorTitle');
}

export interface OrderBulkStatusDialogProps {
  open: boolean;
  tenantKey: string;
  orderIds: readonly string[];
  onClose: () => void;
  /** Fired once the server answered, so the page can prune the selection. */
  onApplied?: (result: BulkResult) => void;
}

/**
 * v0.3.0-c §3.2 — one target status for the whole selection.
 *
 * Lazy-loaded by `MerchantOrdersPage`. The result view is the only terminal state:
 * a partially failed batch keeps every rejected row (order number + localized
 * reason) on screen, so "12 updated, 3 rejected" can never be mistaken for a clean
 * success, and the summary is announced through `role="status"`.
 */
export function OrderBulkStatusDialog({
  open,
  tenantKey,
  orderIds,
  onClose,
  onApplied,
}: OrderBulkStatusDialogProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();

  const [targetStatus, setTargetStatus] = useState('');
  const [note, setNote] = useState('');
  const [result, setResult] = useState<BulkResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  // A reopened dialog always starts from the top, showing the last outcome only
  // for as long as the merchant is looking at it.
  useEffect(() => {
    if (!open) {
      setTargetStatus('');
      setNote('');
      setResult(null);
      setFailure(null);
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: async (status: OrderStatusValue): Promise<BulkResult> => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/orders/bulk-status', {
        body: {
          orderIds: [...orderIds],
          targetStatus: status,
          note: note.trim() ? note.trim() : null,
        },
      });
      if (error || !data) {
        throw error ?? new Error('bulk-status failed');
      }
      return data;
    },
    onSuccess: (data) => {
      setResult(data);
      setFailure(null);
      invalidateBulkOrderCaches(queryClient, tenantKey, orderIds);
      onApplied?.(data);
    },
    onError: (error) => {
      // A whole-request failure (403, a locked shop, an unreadable body) never
      // becomes a partial result; the codes stay inside the allow-list.
      setFailure(problemMessage(error, t));
    },
  });

  const rejected = result?.results.filter((row) => !row.succeeded) ?? [];
  const resolvedTarget = ORDER_STATUS_LIST.find((status) => status === targetStatus);
  const isCancel = resolvedTarget === 'Cancelled';

  return (
    <ModalDialog open={open} title={t('orders.bulk.statusTitle')} onClose={onClose}>
      {result ? (
        <div className="space-y-3">
          <p
            role="status"
            className="rounded-control border border-border bg-muted px-3 py-2 text-body text-foreground"
          >
            {t('orders.bulk.summary', {
              succeeded: formatNumber(result.succeededCount, lang),
              failed: formatNumber(result.failedCount, lang),
            })}
          </p>

          {rejected.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-label text-foreground">{t('orders.bulk.rejectedTitle')}</h3>
              <ul className="space-y-1.5">
                {rejected.map((row) => (
                  <li
                    key={row.orderId}
                    className="flex items-start justify-between gap-3 rounded-control border border-border px-3 py-2"
                  >
                    <bdi dir="ltr" className="tabular-nums text-body font-semibold text-foreground">
                      #{formatOrderCode(row.orderId, row.orderNumber, lang)}
                    </bdi>
                    <span className="text-end text-caption text-destructive">
                      {reasonLabel(row.errorCode, t)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <Button type="button" className="sticky bottom-0 min-h-11 w-full" onClick={onClose}>
            {t('orders.bulk.close')}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="bulk-target-status">{t('orders.bulk.statusTarget')}</Label>
            <Select
              id="bulk-target-status"
              value={targetStatus}
              onChange={(event) => setTargetStatus(event.target.value)}
            >
              <option value="" disabled>
                {t('orders.bulk.statusTarget')}
              </option>
              {ORDER_STATUS_LIST.map((status) => (
                <option key={status} value={status}>
                  {t(`orders.statuses.${status}`)}
                </option>
              ))}
            </Select>
          </div>

          {isCancel ? (
            <p role="alert" className="text-caption text-destructive">
              {t('orders.bulk.cancelWarning')}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="bulk-note">{t('orders.bulk.noteLabel')}</Label>
            <Textarea
              id="bulk-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={3}
              maxLength={500}
            />
          </div>

          {failure ? (
            <p role="alert" className="text-caption text-destructive">
              {failure}
            </p>
          ) : null}

          <div className="sticky bottom-0 flex items-center gap-2 bg-card pb-[max(0px,var(--app-safe-bottom))]">
            <Button type="button" variant="outline" className="min-h-11 flex-1 shrink-0" onClick={onClose}>
              {t('orders.bulk.close')}
            </Button>
            <Button
              type="button"
              className="min-h-11 flex-1 shrink-0"
              disabled={!resolvedTarget || mutation.isPending}
              onClick={() => {
                if (resolvedTarget) {
                  mutation.mutate(resolvedTarget);
                }
              }}
            >
              {t('orders.bulk.confirm')}
            </Button>
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
