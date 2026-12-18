import '@/shared/lib/i18n-v030c';
import '@/shared/lib/i18n-v040';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { formatNumber, formatOrderCode } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { Label } from '@/shared/ui/label';
import { SegmentedControl } from '@/shared/ui/segmented-control';
import { Select } from '@/shared/ui/select';
import { Textarea } from '@/shared/ui/textarea';
import type { OrderStatusValue } from '@/shared/ui/status-badge';
import type { components } from '@/types/api';
import { ORDER_STATUS_LIST } from './merchant-state';
import { orderOpsCodeMessage, orderOpsProblem } from './order-ops-copy';
import { useIdempotencyKey } from './idempotency-key';

type BulkResult = components['schemas']['BulkOrderStatusResultDto'];
type BulkPreview = components['schemas']['BulkOrderStatusPreviewDto'];
type PreviewItem = components['schemas']['BulkStatusPreviewItemDto'];
type BulkMode = 'atomic' | 'partial';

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

function asCount(value: number | string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The 409 body of an atomic rejection carries the report under `results`. */
function rejectedRows(error: unknown): PreviewItem[] | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const rows = (error as { results?: unknown }).results;
  if (!Array.isArray(rows)) {
    return null;
  }
  return rows.filter(
    (row): row is PreviewItem =>
      Boolean(row) && typeof row === 'object' && typeof (row as PreviewItem).orderId === 'string',
  );
}

export interface OrderBulkStatusDialogProps {
  open: boolean;
  tenantKey: string;
  orderIds: readonly string[];
  /** `orders.bulkAtomic` — adds the mode selector and the mandatory preview step. */
  atomicEnabled: boolean;
  /** Concurrency tokens of the loaded rows, keyed by order id (`expectedRowVersions`). */
  rowVersions?: Readonly<Record<string, number | string>>;
  /**
   * v0.8.0 §7.2 — preview-only mode for a member without `orders.manage`.
   *
   * The mandatory preview is a read: it writes nothing and the server answers it
   * for any member holding `orders.read`. Only the two commit buttons (and the note
   * field that exists to feed them) go away, so the page can offer «پیش‌نمایش» and
   * never paint a control whose click the API would refuse.
   */
  readOnly?: boolean;
  onClose: () => void;
  /** Fired once the server answered, so the page can prune the selection. */
  onApplied?: (result: BulkResult) => void;
}

/**
 * v0.3.0-c §3.2 + v0.4.0 §2.4 — one target status for the whole selection.
 *
 * Lazy-loaded by `MerchantOrdersPage`. The result view is a terminal state: a
 * partially failed batch keeps every rejected row (order number + localized
 * reason) on screen, so "12 updated, 3 rejected" can never be mistaken for a clean
 * success, and the summary is announced through `role="status"`.
 *
 * With `orders.bulkAtomic` on, the write is preceded by a *mandatory* preview:
 * the confirm button stays disabled in `atomic` mode while any row is invalid, the
 * preview is refetched whenever the payload changes, and the apply carries a
 * per-session `Idempotency-Key` so a retried submit replays the stored result
 * (`Idempotent-Replay: true`) instead of writing twice.
 */
export function OrderBulkStatusDialog({
  open,
  tenantKey,
  orderIds,
  atomicEnabled,
  rowVersions,
  readOnly = false,
  onClose,
  onApplied,
}: OrderBulkStatusDialogProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();

  const [targetStatus, setTargetStatus] = useState('');
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<BulkMode>('atomic');
  const [step, setStep] = useState<'form' | 'preview' | 'result'>('form');
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [replayed, setReplayed] = useState(false);
  const payloadKey = `${targetStatus}|${mode}|${note.trim()}|${orderIds.join(',')}`;
  const { idempotencyKey, resetIdempotencyKey } = useIdempotencyKey(payloadKey, atomicEnabled);

  // A reopened dialog always starts from the top, showing the last outcome only
  // for as long as the merchant is looking at it.
  useEffect(() => {
    if (!open) {
      setTargetStatus('');
      setNote('');
      setMode('atomic');
      setStep('form');
      setPreview(null);
      setResult(null);
      setFailure(null);
      setReplayed(false);
    }
  }, [open]);

  const previewMutation = useMutation({
    mutationFn: async (status: OrderStatusValue): Promise<BulkPreview> => {
      const { data, error } = await apiClient.POST(
        '/api/v1/merchant/orders/bulk-status/preview',
        { body: { orderIds: [...orderIds], targetStatus: status, mode } },
      );
      if (error || !data) {
        throw error ?? new Error('bulk-status preview failed');
      }
      return data;
    },
    onSuccess: (data) => {
      setPreview(data);
      setFailure(null);
      setStep('preview');
    },
    onError: (error) => {
      setFailure(orderOpsProblem(error, t));
    },
  });

  const mutation = useMutation({
    mutationFn: async (status: OrderStatusValue): Promise<{ data: BulkResult; replay: boolean }> => {
      const expected: Record<string, number | string> = {};
      if (atomicEnabled && rowVersions) {
        for (const orderId of orderIds) {
          const version = rowVersions[orderId];
          if (version !== undefined) {
            expected[orderId] = version;
          }
        }
      }
      const { data, error, response } = await apiClient.POST(
        '/api/v1/merchant/orders/bulk-status',
        {
          body: {
            orderIds: [...orderIds],
            targetStatus: status,
            note: note.trim() ? note.trim() : null,
            ...(atomicEnabled
              ? {
                  mode,
                  expectedRowVersions: Object.keys(expected).length > 0 ? expected : null,
                }
              : {}),
          },
          ...(atomicEnabled ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
        },
      );
      if (error || !data) {
        throw error ?? new Error('bulk-status failed');
      }
      return { data, replay: response?.headers.get('Idempotent-Replay') === 'true' };
    },
    onSuccess: ({ data, replay }) => {
      setResult(data);
      setReplayed(replay);
      setFailure(null);
      setStep('result');
      resetIdempotencyKey();
      invalidateBulkOrderCaches(queryClient, tenantKey, orderIds);
      onApplied?.(data);
    },
    onError: (error) => {
      // A whole-request failure (403, a locked shop, an unreadable body) never
      // becomes a partial result; the codes stay inside the allow-list.
      setFailure(orderOpsProblem(error, t));
      const report = mode === 'atomic' ? rejectedRows(error) : null;
      if (report && report.length > 0) {
        setPreview({ mode, items: report, invalidCount: report.length, totalCount: report.length });
        setStep('preview');
      }
    },
  });

  const rejected = result?.results.filter((row) => !row.succeeded) ?? [];
  const resolvedTarget = ORDER_STATUS_LIST.find((status) => status === targetStatus);
  const isCancel = resolvedTarget === 'Cancelled';
  const invalidCount = preview ? asCount(preview.invalidCount) : 0;
  const blockedByAtomic = atomicEnabled && mode === 'atomic' && invalidCount > 0;
  const busy = previewMutation.isPending || mutation.isPending;

  const statusLabel = (status: string | null) =>
    status ? t(`orders.statuses.${status}`) : t('orders.bulk.rejectedTitle');

  const summaryRow = (
    <p
      role="status"
      className="rounded-control border border-border bg-muted px-3 py-2 text-body text-foreground"
    >
      {result
        ? t('orders.bulk.summary', {
            succeeded: formatNumber(result.succeededCount, lang),
            failed: formatNumber(result.failedCount, lang),
          })
        : t('orders.bulk.preview.summary', {
            total: formatNumber(asCount(preview?.totalCount ?? 0), lang),
            invalid: formatNumber(invalidCount, lang),
          })}
    </p>
  );

  const statusForm = (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="bulk-target-status">{t('orders.bulk.statusTarget')}</Label>
        <Select
          id="bulk-target-status"
          value={targetStatus}
          onChange={(event) => {
            setTargetStatus(event.target.value);
            setPreview(null);
            if (step === 'preview') {
              setStep('form');
            }
          }}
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
    </>
  );

  return (
    <ModalDialog open={open} title={t('orders.bulk.statusTitle')} onClose={onClose}>
      {step === 'result' && result ? (
        <div className="space-y-3">
          {replayed ? (
            <p
              role="status"
              className="rounded-control border border-border bg-primary-soft px-3 py-2 text-caption text-primary-soft-foreground"
            >
              {t('orders.bulk.replay')}
            </p>
          ) : null}
          {summaryRow}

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
                      {orderOpsCodeMessage(row.errorCode, t)}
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
      ) : step === 'preview' && preview ? (
        <div className="space-y-3">
          {summaryRow}

          <div className="space-y-2">
            <h3 className="text-label text-foreground">{t('orders.bulk.preview.rowsTitle')}</h3>
            <ul className="space-y-1.5">
              {preview.items.map((row) => (
                <li
                  key={row.orderId}
                  className="space-y-1 rounded-control border border-border px-3 py-2"
                >
                  <div className="flex items-start justify-between gap-3">
                    <bdi dir="ltr" className="tabular-nums text-body font-semibold text-foreground">
                      #{formatOrderCode(row.orderId, row.orderNumber, lang)}
                    </bdi>
                    <span className="text-end text-caption text-muted-foreground">
                      <bdi dir="ltr">
                        {row.currentStatus
                          ? `${statusLabel(row.currentStatus)} → ${statusLabel(row.targetStatus)}`
                          : statusLabel(row.targetStatus)}
                      </bdi>
                    </span>
                  </div>
                  {row.errorCode ? (
                    <p className="text-caption text-destructive">
                      {orderOpsCodeMessage(row.errorCode, t)}
                    </p>
                  ) : null}
                  {row.stockEffect.length > 0 ? (
                    <ul className="space-y-0.5 text-caption text-muted-foreground">
                      <li className="font-semibold">{t('orders.bulk.preview.stockTitle')}</li>
                      {row.stockEffect.map((effect) => (
                        <li key={effect.productId}>
                          {t('orders.bulk.preview.stockLine', {
                            name: effect.productName,
                            delta: formatNumber(Number(effect.delta), lang),
                          })}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>

          {blockedByAtomic ? (
            <p role="alert" className="text-caption text-destructive">
              {t('orders.bulk.preview.blocked')}
            </p>
          ) : null}

          {failure ? (
            <p role="alert" className="text-caption text-destructive">
              {failure}
            </p>
          ) : null}

          <div className="sticky bottom-0 flex items-center gap-2 bg-card pb-[max(0px,var(--app-safe-bottom))]">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 flex-1 shrink-0"
              disabled={busy}
              onClick={() => setStep('form')}
            >
              {t('orders.bulk.preview.back')}
            </Button>
            {readOnly ? null : (
              <Button
                type="button"
                className="min-h-11 flex-1 shrink-0"
                disabled={!resolvedTarget || busy || blockedByAtomic}
                onClick={() => {
                  if (resolvedTarget) {
                    mutation.mutate(resolvedTarget);
                  }
                }}
              >
                {t('orders.bulk.preview.apply')}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {statusForm}

          {atomicEnabled ? (
            <div className="space-y-1.5">
              <span className="text-label text-foreground">{t('orders.bulk.mode.label')}</span>
              <SegmentedControl<BulkMode>
                ariaLabel={t('orders.bulk.mode.label')}
                value={mode}
                size="sm"
                onChange={(next) => {
                  setMode(next);
                  setPreview(null);
                }}
                options={[
                  { value: 'atomic', label: t('orders.bulk.mode.atomic') },
                  { value: 'partial', label: t('orders.bulk.mode.partial') },
                ]}
              />
              <p className="text-caption text-muted-foreground">
                {mode === 'atomic' ? t('orders.bulk.mode.atomicHint') : t('orders.bulk.mode.partialHint')}
              </p>
            </div>
          ) : null}

          {readOnly ? null : (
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
          )}

          {failure ? (
            <p role="alert" className="text-caption text-destructive">
              {failure}
            </p>
          ) : null}

          <div className="sticky bottom-0 flex items-center gap-2 bg-card pb-[max(0px,var(--app-safe-bottom))]">
            <Button type="button" variant="outline" className="min-h-11 flex-1 shrink-0" onClick={onClose}>
              {t('orders.bulk.close')}
            </Button>
            {/* §7.2 — in preview-only mode the sole remaining primary is the preview
                itself (atomic mode); without the flag there is no read to offer, so
                only «بستن» stays. The dialog is never opened that way. */}
            {readOnly && !atomicEnabled ? null : (
              <Button
                type="button"
                className="min-h-11 flex-1 shrink-0"
                disabled={!resolvedTarget || busy}
                onClick={() => {
                  if (!resolvedTarget) {
                    return;
                  }
                  if (atomicEnabled) {
                    previewMutation.mutate(resolvedTarget);
                  } else {
                    mutation.mutate(resolvedTarget);
                  }
                }}
              >
                {atomicEnabled ? t('orders.bulk.preview.action') : t('orders.bulk.confirm')}
              </Button>
            )}
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
