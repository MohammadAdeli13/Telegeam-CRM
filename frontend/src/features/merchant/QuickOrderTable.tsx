import '@/shared/lib/i18n-v040';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import {
  formatDate,
  formatMoney,
  formatNumber,
  formatOrderCode,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import type { OrderStatusValue } from '@/shared/ui/status-badge';
import type { components, operations } from '@/types/api';
import { getNextOrderStatuses, invalidateOrderCaches } from './merchant-state';
import { orderOpsProblem } from './order-ops-copy';

type OrderRow = components['schemas']['OrderSummaryDto'];
type OrdersListQuery = NonNullable<operations['Merchant_Orders_List']['parameters']['query']>;

/**
 * v0.5.0 item 6 — the status cell used to stack a chip on top of the dropdown, so
 * every row printed its status twice and the row grew taller than the control
 * needed. The chip is gone; the dropdown itself carries the chip's tint (same
 * border/background/foreground trio as `Badge`), so colour still encodes the status.
 * Kept next to the table rather than in `status-badge` to keep this copy out of any
 * eagerly-loaded chunk.
 */
const STATUS_CONTROL_TONE: Record<OrderStatusValue, string> = {
  Pending: 'border-warning-foreground/40 bg-warning-soft text-warning-foreground',
  Confirmed: 'border-info-foreground/40 bg-info-soft text-info-foreground',
  Preparing: 'border-border bg-muted text-foreground',
  Shipped: 'border-info-foreground/40 bg-info-soft text-info-foreground',
  Delivered: 'border-success-foreground/40 bg-success-soft text-success-foreground',
  Cancelled: 'border-destructive-soft-foreground/40 bg-destructive-soft text-destructive-soft-foreground',
};

export interface QuickOrderTableProps {
  tenantKey: string;
  /** The page's already-serialized filter scope, fixed at `pageSize = 100`. */
  query: OrdersListQuery;
  /** Opens the full row detail (the page's expanded panel). */
  onOpenOrder?: (orderId: string) => void;
}

function conflictCode(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 'concurrency_conflict';
}

/**
 * v0.4.0 §2.5 — the compact order grid behind `orders.quickTable`.
 *
 * Same list endpoint, same scope, one page of up to 100 rows: this is a *denser
 * view*, not a second source of truth. Two inline writes live here —
 * `PATCH …/status` and `PATCH …/tracking` — and both carry the `rowVersion` the row
 * was rendered from, so an order that changed in another tab answers 409 instead of
 * overwriting. A 409 refreshes the row and says so; it never silently re-submits.
 *
 * The grid is a real `<table>` inside its own scroll container: the page itself
 * never scrolls sideways at 360 px, and the header stays put while the body scrolls.
 */
export function QuickOrderTable({ tenantKey, query, onOpenOrder }: QuickOrderTableProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [carrier, setCarrier] = useState('');
  const [trackingCode, setTrackingCode] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const quickKey = ['merchant', tenantKey, 'orders-quick', JSON.stringify(query)] as const;

  const listQuery = useQuery({
    queryKey: quickKey,
    queryFn: async (): Promise<{ items: OrderRow[]; total: number }> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/orders', {
        params: { query },
      });
      if (error || !data) {
        throw new Error('Failed to load orders');
      }
      return { items: data.items, total: toNumber(data.total) };
    },
    staleTime: 30_000,
    enabled: tenantKey !== 'none',
  });

  const refreshRow = (orderId: string) => {
    void queryClient.invalidateQueries({ queryKey: quickKey });
    invalidateOrderCaches(queryClient, tenantKey, orderId);
  };

  const statusMutation = useMutation({
    mutationFn: async (input: { orderId: string; status: OrderStatusValue; rowVersion: number | string }) => {
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/orders/{id}/status', {
        params: { path: { id: input.orderId } },
        body: { status: input.status, rowVersion: input.rowVersion },
      });
      if (error || !data) {
        throw error ?? new Error('status update failed');
      }
      return data;
    },
    onSuccess: (data, input) => {
      setNotice({ tone: 'ok', text: t('orders.quick.saved') });
      refreshRow(input.orderId);
      return data;
    },
    onError: (error, input) => {
      setNotice({ tone: 'error', text: orderOpsProblem(error, t) });
      if (conflictCode(error)) {
        setNotice({ tone: 'error', text: t('orders.quick.conflict') });
        refreshRow(input.orderId);
      }
    },
  });

  const trackingMutation = useMutation({
    mutationFn: async (input: {
      orderId: string;
      carrierName: string | null;
      trackingCode: string | null;
      rowVersion: number | string;
    }) => {
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/orders/{id}/tracking', {
        params: { path: { id: input.orderId } },
        body: {
          carrierName: input.carrierName,
          trackingCode: input.trackingCode,
          rowVersion: input.rowVersion,
        },
      });
      if (error || !data) {
        throw error ?? new Error('tracking update failed');
      }
      return data;
    },
    onSuccess: (_data, input) => {
      setEditingId(null);
      setNotice({ tone: 'ok', text: t('orders.quick.saved') });
      refreshRow(input.orderId);
    },
    onError: (error, input) => {
      setNotice({ tone: 'error', text: orderOpsProblem(error, t) });
      if (conflictCode(error)) {
        setNotice({ tone: 'error', text: t('orders.quick.conflict') });
        setEditingId(null);
        refreshRow(input.orderId);
      }
    },
  });

  const items = listQuery.data?.items ?? [];
  const busy = statusMutation.isPending || trackingMutation.isPending;

  const openTracking = (row: OrderRow) => {
    setEditingId(row.id);
    setCarrier(row.carrierName ?? '');
    setTrackingCode(row.trackingCode ?? '');
    setNotice(null);
  };

  return (
    <section className="space-y-2" aria-label={t('orders.quick.table')}>
      {notice ? (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'rounded-control border px-3 py-2 text-caption',
            notice.tone === 'error'
              ? 'border-destructive bg-destructive-soft text-destructive'
              : 'border-border bg-muted text-foreground',
          )}
        >
          {notice.text}
        </p>
      ) : null}

      {listQuery.isLoading ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t('app.loading')}
        </p>
      ) : listQuery.isError ? (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-caption text-destructive">
            {t('app.errorGeneric')}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 shrink-0"
            onClick={() => void listQuery.refetch()}
          >
            {t('common.retry')}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t('orders.empty')}
        </p>
      ) : (
        <div className="overflow-x-auto overscroll-x-contain rounded-control border border-border">
          {/*
            v0.5.0 item 6 — two sticky axes on one `<table>`:
              · the header row pins to the block start (`sticky top-0`);
              · the order-identity column pins to the inline start (`sticky start-0`).
            The corner cell gets the highest z-index so it stays above both the body
            cells that scroll under it and the header cells that scroll past it, and
            every pinned surface is opaque `bg-card` so rows never show through.
            `start-0` is logical: RTL pins right, LTR pins left.
          */}
          <table className="w-full min-w-[44rem] border-collapse text-caption">
            <caption className="sr-only">{t('orders.quick.table')}</caption>
            <thead className="sticky top-0 z-20 bg-card">
              <tr className="text-label text-muted-foreground">
                <th scope="col" className="sticky start-0 z-30 bg-card px-2 py-2 text-start">{t('orders.quick.colOrder')}</th>
                <th scope="col" className="px-2 py-2 text-start">{t('orders.quick.colCustomer')}</th>
                <th scope="col" className="px-2 py-2 text-start">{t('orders.quick.colDate')}</th>
                <th scope="col" className="px-2 py-2 text-start">{t('orders.quick.colStatus')}</th>
                <th scope="col" className="px-2 py-2 text-start">{t('orders.quick.colPayment')}</th>
                <th scope="col" className="px-2 py-2 text-start">{t('orders.quick.colTotal')}</th>
                <th scope="col" className="px-2 py-2 text-start">{t('orders.quick.colTracking')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const next = getNextOrderStatuses(row.status);
                const isEditing = editingId === row.id;
                return (
                  <tr key={row.id} className="border-t border-border align-top">
                    <td className="sticky start-0 z-10 bg-card px-2 py-2">
                      <button
                        type="button"
                        className="min-h-11 tabular-nums font-semibold text-primary-text underline-offset-2 hover:underline"
                        onClick={() => onOpenOrder?.(row.id)}
                      >
                        <bdi dir="ltr">#{formatOrderCode(row.id, row.orderNumber, lang)}</bdi>
                      </button>
                    </td>
                    <td className="max-w-40 truncate px-2 py-2">{row.customerDisplayName ?? t('orders.guestCustomer')}</td>
                    <td className="whitespace-nowrap px-2 py-2 tabular-nums">{formatDate(row.placedAt, lang)}</td>
                    <td className="px-2 py-2">
                      <Label className="sr-only" htmlFor={`quick-status-${row.id}`}>
                        {t('orders.quick.colStatus')}
                      </Label>
                      <select
                        id={`quick-status-${row.id}`}
                        className={cn(
                          'min-h-11 w-full rounded-control border ps-2 pe-1 text-base',
                          STATUS_CONTROL_TONE[(row.status in STATUS_CONTROL_TONE ? row.status : 'Pending') as OrderStatusValue],
                        )}
                        value={row.status}
                        disabled={busy || next.length === 0}
                        onChange={(event) =>
                          statusMutation.mutate({
                            orderId: row.id,
                            status: event.target.value as OrderStatusValue,
                            rowVersion: row.rowVersion,
                          })
                        }
                      >
                        <option value={row.status}>{t(`orders.statuses.${row.status}`)}</option>
                        {next.map((status) => (
                          <option key={status} value={status}>
                            {t(`orders.statuses.${status}`)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex flex-col gap-0.5">
                        <span>{t(`orders.paymentMethods.${row.paymentMethod}`)}</span>
                        <span className="text-muted-foreground">
                          {t(`orders.paymentStatuses.${row.paymentStatus}`)}
                        </span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 tabular-nums">
                      <bdi>{formatMoney(row.totalAmount, row.currency, lang)}</bdi>
                    </td>
                    <td className="px-2 py-2">
                      {isEditing ? (
                        <form
                          className="flex min-w-52 flex-col gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            trackingMutation.mutate({
                              orderId: row.id,
                              carrierName: carrier.trim() || null,
                              trackingCode: trackingCode.trim() || null,
                              rowVersion: row.rowVersion,
                            });
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              event.preventDefault();
                              setEditingId(null);
                            }
                          }}
                        >
                          <Label className="text-caption" htmlFor={`quick-carrier-${row.id}`}>
                            {t('orders.quick.carrier')}
                          </Label>
                          <Input
                            id={`quick-carrier-${row.id}`}
                            value={carrier}
                            maxLength={64}
                            className="min-h-11"
                            onChange={(event) => setCarrier(event.target.value)}
                          />
                          <Label className="text-caption" htmlFor={`quick-code-${row.id}`}>
                            {t('orders.quick.code')}
                          </Label>
                          <Input
                            id={`quick-code-${row.id}`}
                            value={trackingCode}
                            maxLength={64}
                            className="min-h-11"
                            onChange={(event) => setTrackingCode(event.target.value)}
                          />
                          <div className="flex items-center gap-2">
                            <Button type="submit" size="sm" className="min-h-11 shrink-0" disabled={busy}>
                              {t('orders.quick.save')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="min-h-11 shrink-0"
                              onClick={() => setEditingId(null)}
                            >
                              {t('common.cancel')}
                            </Button>
                          </div>
                        </form>
                      ) : (
                        <div className="flex flex-col items-start gap-1">
                          {row.trackingCode || row.carrierName ? (
                            <span className="tabular-nums">
                              <bdi dir="ltr">{row.trackingCode ?? '—'}</bdi>
                              {row.carrierName ? (
                                <span className="block text-muted-foreground">{row.carrierName}</span>
                              ) : null}
                            </span>
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="min-h-11 shrink-0"
                            aria-label={t('orders.quick.editTracking', {
                              number: `#${formatOrderCode(row.id, row.orderNumber, lang)}`,
                            })}
                            onClick={() => openTracking(row)}
                          >
                            {t('orders.quick.colTracking')}
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {listQuery.data ? (
        <p className="text-caption text-muted-foreground">
          {t('common.itemsCount', { count: formatNumber(listQuery.data.total, lang) })}
        </p>
      ) : null}
    </section>
  );
}
