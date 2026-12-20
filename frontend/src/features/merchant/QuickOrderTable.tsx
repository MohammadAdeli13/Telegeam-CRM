import '@/shared/lib/i18n-v040';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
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
import { ChevronRight } from '@/shared/ui/icons';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import type { OrderStatusValue } from '@/shared/ui/status-badge';
import type { components, operations } from '@/types/api';
import { getNextOrderStatuses, invalidateOrderCaches, orderHasDeliveryAddress } from './merchant-state';
import { orderOpsProblem } from './order-ops-copy';
import '@/shared/lib/i18n-v070-merchant-a';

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

/**
 * v0.8.1 §B2 — a Latin customer name inside an RTL cell inherits the RTL flow,
 * so `truncate` puts the ellipsis on the LEFT ("…mad Adeli"). Pinning the cell
 * `dir="ltr"` + `[unicode-bidi:isolate]` moves the ellipsis to the Latin end, so
 * the START of the name survives ("Mohammad A…"). Persian names (any Arabic
 * script letter) keep the inherited RTL flow untouched.
 */
const RTL_SCRIPT = /[\u0590-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/;
const LATIN_SCRIPT = /[A-Za-z]/;

function isLatinOnlyName(value: string): boolean {
  return LATIN_SCRIPT.test(value) && !RTL_SCRIPT.test(value);
}

export interface QuickOrderTableProps {
  tenantKey: string;
  /** The page's already-serialized filter scope, fixed at `pageSize = 100`. */
  query: OrdersListQuery;
  /**
   * v0.8.0 §7.2 — `true` for a member without `orders.manage`: the grid keeps
   * every column and every read, drops the tracking editor, and leaves the status
   * select in the tree but inert so the cell keeps its shape.
   */
  readOnly?: boolean;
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
/**
 * The compact order list owns the narrow viewport. A media query (rather than
 * duplicating both trees and hiding one with `display: none`) keeps one set of
 * accessible controls in the DOM, so screen readers and keyboard order never
 * see a hidden desktop table alongside the mobile rows.
 */
function useCompactOrders(): boolean {
  const [compact, setCompact] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(max-width: 639px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width: 639px)');
    const sync = () => setCompact(media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, []);

  return compact;
}

export function QuickOrderTable({ tenantKey, query, readOnly = false, onOpenOrder }: QuickOrderTableProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const compact = useCompactOrders();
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
  // §5.1 — «رهگیری» is a delivery-only column. Rendered only when at least one row
  // ships: the address snapshot proves it, and an existing code proves it too (the DTO
  // does not always carry the address), so instant/digital orders never see the column.
  const showTrackingColumn = items.some(
    (row) => orderHasDeliveryAddress(row) || Boolean(row.trackingCode),
  );

  const openTracking = (row: OrderRow) => {
    setEditingId(row.id);
    setCarrier(row.carrierName ?? '');
    setTrackingCode(row.trackingCode ?? '');
    setNotice(null);
  };

  return (
    <section
      data-testid="quick-orders-surface"
      className="-mx-4 w-auto max-w-none min-w-0 space-y-2 overflow-x-clip px-4 sm:mx-0 sm:w-full sm:max-w-full sm:px-0"
      aria-label={t('orders.quick.table')}
    >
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
      ) : compact ? (
        /*
          v0.8.3 axis 1 — one integrated mobile list, not a stack of cards: a single
          bordered container holds a compact label header row plus the divided rows.
          Each row is exactly two direct children (line 1 identity, line 2 actions) so
          the audit's `row.children.length === 2` contract and the row height stay
          predictable; row padding lives on the two lines, never on the <li>.
        */
        <div className="w-full min-w-0 overflow-hidden rounded-card border border-border bg-card">
          <div
            data-testid="quick-order-mobile-header"
            className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2 text-[11px] font-medium text-muted-foreground"
          >
            <span className="min-w-0 truncate">
              {`${t('orders.quick.headerCode')} / ${t('orders.quick.headerCustomer')}`}
            </span>
            <span className="shrink-0 whitespace-nowrap">
              {`${t('orders.quick.headerDate')} / ${t('orders.quick.headerAmount')}`}
            </span>
          </div>
          <ul className="w-full min-w-0 divide-y divide-border" aria-label={t('orders.quick.table')}>
            {items.map((row) => {
              const next = getNextOrderStatuses(row.status);
              const customerName = row.customerDisplayName ?? t('orders.guestCustomer');
              const latinName = isLatinOnlyName(customerName);
              const orderCode = formatOrderCode(row.id, row.orderNumber, lang);
              return (
                <li
                  key={row.id}
                  data-testid="quick-order-mobile-row"
                  className="w-full min-w-0 p-0"
                >
                  <div
                    data-testid="quick-order-row-line-1"
                    className="flex min-w-0 items-center justify-between gap-2 px-3 pt-2.5"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <button
                        type="button"
                        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap px-0 tabular-nums text-label font-semibold text-primary-text underline-offset-2 hover:underline"
                        onClick={() => onOpenOrder?.(row.id)}
                      >
                        <bdi dir="ltr">#{orderCode}</bdi>
                      </button>
                      <span
                        data-testid="quick-order-customer"
                        dir={latinName ? 'ltr' : 'auto'}
                        className="min-w-0 flex-1 truncate text-sm text-foreground [unicode-bidi:isolate]"
                      >
                        {customerName}
                      </span>
                    </div>
                    <time
                      data-testid="quick-order-date"
                      className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground"
                      dateTime={row.placedAt}
                    >
                      {formatDate(row.placedAt, lang)}
                    </time>
                  </div>
                  <div
                    data-testid="quick-order-row-line-2"
                    className="mt-1.5 flex min-w-0 items-center justify-between gap-2 px-3 pb-2.5 pt-1.5"
                  >
                    <Label className="sr-only" htmlFor={`quick-status-mobile-${row.id}`}>
                      {t('orders.quick.colStatus')}
                    </Label>
                    <select
                      id={`quick-status-mobile-${row.id}`}
                      data-testid="quick-order-status"
                      aria-label={`${t('orders.quick.colStatus')} #${orderCode}`}
                      className={cn(
                        'w-auto min-w-[7.75rem] max-w-[9.75rem] min-h-[44px] whitespace-nowrap rounded-control border ps-2 pe-1 text-base',
                        STATUS_CONTROL_TONE[(row.status in STATUS_CONTROL_TONE ? row.status : 'Pending') as OrderStatusValue],
                      )}
                      value={row.status}
                      disabled={busy || next.length === 0 || readOnly}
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
                    <div className="flex shrink-0 items-center gap-2">
                      <bdi
                        data-testid="quick-order-amount"
                        className="whitespace-nowrap text-sm font-semibold tabular-nums"
                      >
                        {formatMoney(row.totalAmount, row.currency, lang)}
                      </bdi>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="size-11 shrink-0 px-0"
                        aria-label={`${t('orders.viewDetails')} #${orderCode}`}
                        onClick={() => onOpenOrder?.(row.id)}
                      >
                        <ChevronRight className="size-4 rtl:rotate-180" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
          <div className="max-h-[70dvh] w-full max-w-full min-w-0 overflow-auto overflow-x-auto overscroll-contain rounded-control border border-border">
          {/*
            v0.5.0 item 6 + v0.4.0 QA §5.1 — two sticky axes on one `<table>`:
              · the header row pins to the block start (`sticky top-0`, z-20);
              · the order-identity column pins to the inline start (`sticky start-0`,
                z-10 on body cells, z-30 on the corner cell).
            `border-separate` (instead of `collapse`) is what makes the pinning
            actually paint: with a collapsed border the browser is free to paint the
            row's background *after* the sticky cell, which let the neighbouring
            «سیفارش» text bleed through the order column while scrolling sideways.
            Every pinned surface is opaque `bg-card` and carries its own rules, and the
            container itself scrolls (`max-h-[70dvh]`) — an `overflow-x`-only box is
            still a scroll container on both axes, so without a bound height `sticky
            top-0` had nothing to stick to and the header scrolled away.
            `start-0`/`border-e` are logical: RTL pins right, LTR pins left.
          */}
          <table className="w-full min-w-[45rem] table-fixed border-separate border-spacing-0 text-caption">
            <caption className="sr-only">{t('orders.quick.table')}</caption>
            {/*
              Fixed column widths (the <col> elements own them, cells must not
              re-declare min-widths): the auto layout let the widest cell in a
              column — a long customer name, the widest status label — stretch
              that column and squeeze its neighbours, which is how rows grew
              uneven heights and the status select was sliced at the fold.
              Status now sits third, ahead of Date, so Order+Customer+Status
              (64+88+160px) always fit the 360px viewport's inner width (328px)
              and the actionable column is never the one peeking from the scroll
              edge. v0.8.1 §B2 — the status column grew from 8rem to 10rem: the
              8rem cell left the select 112px, which clipped «در انتظار تأیید»
              (16px Persian label + padding + the native affordance ≈ 130px).
            */}
            <colgroup>
              <col className="w-16" />
              <col className="w-[5.5rem]" />
              <col className="w-40" />
              <col className="w-24" />
              <col className="w-28" />
              <col className="w-[6.5rem]" />
              {showTrackingColumn ? <col className="w-44" /> : null}
            </colgroup>
            <thead className="sticky top-0 z-20 bg-card">
              <tr className="text-label text-muted-foreground">
                <th scope="col" className="sticky start-0 z-30 border-b border-e border-border bg-card px-2 py-2 text-start">{t('orders.quick.colOrder')}</th>
                <th scope="col" className="border-b border-border px-2 py-2 text-start">{t('orders.quick.colCustomer')}</th>
                <th scope="col" className="border-b border-border px-2 py-2 text-start">{t('orders.quick.colStatus')}</th>
                <th scope="col" className="border-b border-border px-2 py-2 text-start">{t('orders.quick.colDate')}</th>
                <th scope="col" className="border-b border-border px-2 py-2 text-start">{t('orders.quick.colPayment')}</th>
                <th scope="col" className="border-b border-border px-2 py-2 text-start">{t('orders.quick.colTotal')}</th>
                {showTrackingColumn ? (
                  <th scope="col" className="border-b border-border px-2 py-2 text-start">{t('orders.quick.colTracking')}</th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const next = getNextOrderStatuses(row.status);
                const isEditing = editingId === row.id;
                // §5.1 — a row is trackable when it has a destination *or* already carries
                // a code: without either, there is nothing to track and the cell says so.
                const trackable =
                  orderHasDeliveryAddress(row) || Boolean(row.trackingCode || row.carrierName);
                const customerName = row.customerDisplayName ?? t('orders.guestCustomer');
                const latinName = isLatinOnlyName(customerName);
                return (
                  <tr key={row.id} className="align-middle">
                    <td className="sticky start-0 z-10 border-t border-e border-border bg-card px-2 py-2">
                      <button
                        type="button"
                        className="inline-flex min-h-11 min-w-11 items-center justify-start whitespace-nowrap tabular-nums font-semibold text-primary-text underline-offset-2 hover:underline"
                        onClick={() => onOpenOrder?.(row.id)}
                      >
                        <bdi dir="ltr">#{formatOrderCode(row.id, row.orderNumber, lang)}</bdi>
                      </button>
                    </td>
                    <td
                      dir={latinName ? 'ltr' : undefined}
                      className={cn(
                        'min-w-0 truncate border-t border-border px-2 py-2 text-start',
                        latinName && '[unicode-bidi:isolate]',
                      )}
                    >
                      {customerName}
                    </td>
                    <td className="whitespace-nowrap border-t border-border px-2 py-2">
                      <Label className="sr-only" htmlFor={`quick-status-${row.id}`}>
                        {t('orders.quick.colStatus')}
                      </Label>
                      {/* The fixed 10rem status column (see the colgroup) + this
                          select's `min-w-28` keep the longest label («در انتظار
                          تأیید») on one readable line instead of clipping to «د ⌄». */}
                      <select
                        id={`quick-status-${row.id}`}
                        className={cn(
                          'min-h-11 w-full min-w-28 whitespace-nowrap rounded-control border ps-2 pe-1 text-base',
                          STATUS_CONTROL_TONE[(row.status in STATUS_CONTROL_TONE ? row.status : 'Pending') as OrderStatusValue],
                        )}
                        value={row.status}
                        disabled={busy || next.length === 0 || readOnly}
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
                    <td className="whitespace-nowrap border-t border-border px-2 py-2 tabular-nums">{formatDate(row.placedAt, lang)}</td>
                    <td className="overflow-hidden border-t border-border px-2 py-2">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="block truncate">{t(`orders.paymentMethods.${row.paymentMethod}`)}</span>
                        <span className="block truncate text-muted-foreground">
                          {t(`orders.paymentStatuses.${row.paymentStatus}`)}
                        </span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap border-t border-border px-2 py-2 tabular-nums">
                      <bdi>{formatMoney(row.totalAmount, row.currency, lang)}</bdi>
                    </td>
                    {showTrackingColumn ? (
                      <td className="border-t border-border px-2 py-2">
                        {!trackable ? (
                          <span className="text-muted-foreground">
                            —
                            <span className="sr-only">{t('merchant.orders.trackingNotRequired')}</span>
                          </span>
                        ) : isEditing ? (
                          <form
                            className="flex w-full min-w-0 flex-col gap-2"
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
                          // One line, never a stack: button + code/carrier side by
                          // side keeps this row the same height as every other
                          // row (the stacked layout made coded rows ~2x taller).
                          <div className="flex min-w-0 items-center gap-2">
                            {row.trackingCode || row.carrierName ? (
                              <span className="min-w-0 flex-1 tabular-nums" title={row.trackingCode ?? undefined}>
                                <bdi dir="ltr" className="block truncate">{row.trackingCode ?? '—'}</bdi>
                                {row.carrierName ? (
                                  <span className="block truncate text-muted-foreground">{row.carrierName}</span>
                                ) : null}
                              </span>
                            ) : null}
                            {readOnly ? null : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="min-h-11 shrink-0 px-2"
                              aria-label={t('orders.quick.editTracking', {
                                number: `#${formatOrderCode(row.id, row.orderNumber, lang)}`,
                              })}
                              onClick={() => openTracking(row)}
                            >
                              {/* With a code on file the button edits it; a blank row adds one. */}
                              {row.trackingCode || row.carrierName
                                ? t('merchant.orders.editTracking')
                                : t('orders.quick.colTracking')}
                            </Button>
                            )}
                          </div>
                        )}
                      </td>
                    ) : null}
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
