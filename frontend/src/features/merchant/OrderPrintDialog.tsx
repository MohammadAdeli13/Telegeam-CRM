import '@/shared/lib/i18n-v030c';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, problemMessage } from '@/shared/api/client';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { FilterChips, type FilterChipOption } from '@/shared/ui/filter-chips';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import type { components } from '@/types/api';
import {
  buildPrintDocument,
  printFileName,
  type PrintDocType,
  type PrintLabels,
  type PrintPaper,
} from './print/print-document';
import { downloadPrintFile, printHtmlDocument, resolvePrintPalette } from './print/print-client';

type PrintData = components['schemas']['OrderPrintDataDto'];

export interface OrderPrintDialogProps {
  open: boolean;
  tenantKey: string;
  orderIds: readonly string[];
  /** The shop's own currency — printed money never uses the wallet's currency. */
  shopCurrency: string;
  onClose: () => void;
}

/**
 * v0.3.0-c §3.3 — invoice / shipping-label preview, print and download.
 *
 * Lazy-loaded by `MerchantOrdersPage`. One `print-data` request carries the whole
 * selection (the server caps it at 50 ids, which the page enforces), and both the
 * preview and the printed/downloaded output are the exact same standalone HTML
 * string: no app chrome can reach the paper, and the file works inside a WebView
 * that has no print dialog of its own.
 */
export function OrderPrintDialog({
  open,
  tenantKey,
  orderIds,
  shopCurrency,
  onClose,
}: OrderPrintDialogProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);

  const [docType, setDocType] = useState<PrintDocType>('invoice');
  const [paper, setPaper] = useState<PrintPaper>('a4');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const idsKey = useMemo(() => [...orderIds].sort().join(','), [orderIds]);

  const printQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'order-print', idsKey],
    queryFn: async (): Promise<PrintData> => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/orders/print-data', {
        body: { orderIds: [...orderIds] },
      });
      if (error || !data) {
        throw error ?? new Error('print-data failed');
      }
      return data;
    },
    enabled: open && orderIds.length > 0,
    staleTime: 30_000,
  });

  const docTypeOptions: readonly FilterChipOption<PrintDocType>[] = [
    { value: 'invoice', label: t('orders.print.docInvoice') },
    { value: 'label', label: t('orders.print.docLabel') },
    { value: 'both', label: t('orders.print.docBoth') },
  ];
  const paperOptions: readonly FilterChipOption<PrintPaper>[] = [
    { value: 'a4', label: t('orders.print.paperA4') },
    { value: 'thermal', label: t('orders.print.paperThermal') },
  ];

  // Read once per mounted dialog: the four `--print-*` rows do not depend on the
  // document type or the paper, only on the theme that is live when it opens.
  const palette = useMemo(() => resolvePrintPalette(), []);

  const html = useMemo(() => {
    const data = printQuery.data;
    if (!data) {
      return '';
    }
    const labels: PrintLabels = {
      invoice: t('orders.print.docInvoice'),
      label: t('orders.print.docLabel'),
      sender: t('orders.print.sender'),
      recipient: t('orders.print.recipient'),
      buyer: t('orders.print.buyer'),
      address: t('orders.print.address'),
      phone: t('orders.print.phone'),
      postalCode: t('orders.print.postalCode'),
      orderNumber: t('orders.print.orderNumber'),
      orderDate: t('orders.print.orderDate'),
      items: t('orders.print.items'),
      itemCount: t('orders.print.itemCount'),
      shippingMethod: t('orders.print.shippingMethod'),
      trackingCode: t('orders.print.trackingCode'),
      subtotal: t('orders.print.subtotal'),
      discount: t('orders.print.discount'),
      couponCode: t('orders.print.couponCode'),
      shipping: t('orders.print.shipping'),
      total: t('orders.print.total'),
      customerNote: t('orders.print.customerNote'),
      quantity: t('orders.print.quantity'),
      unitPrice: t('orders.print.unitPrice'),
      lineTotal: t('orders.print.lineTotal'),
      product: t('orders.print.product'),
      empty: t('orders.print.empty'),
    };
    return buildPrintDocument(
      { shop: data.shop, orders: data.orders, docType, paper, language: lang, shopCurrency, labels },
      palette,
    );
  }, [printQuery.data, docType, paper, lang, shopCurrency, palette, t]);

  const handlePrint = async (): Promise<void> => {
    if (!html) {
      return;
    }
    setBusy(true);
    setFailed(false);
    const ok = await printHtmlDocument(html);
    setBusy(false);
    if (!ok) {
      setFailed(true);
    }
  };

  const handleDownload = (): void => {
    if (!html) {
      return;
    }
    setFailed(false);
    if (!downloadPrintFile(html, printFileName(docType, lang, new Date()))) {
      setFailed(true);
    }
  };

  const orderCount = printQuery.data?.orders.length ?? 0;
  const hasOrders = orderCount > 0;

  return (
    <ModalDialog open={open} title={t('orders.print.title')} onClose={onClose}>
      <div className="space-y-3">
        <FilterChips<PrintDocType>
          mode="single"
          ariaLabel={t('orders.print.docType')}
          options={docTypeOptions}
          selected={[docType]}
          onToggle={setDocType}
        />
        <FilterChips<PrintPaper>
          mode="single"
          ariaLabel={t('orders.print.paper')}
          options={paperOptions}
          selected={[paper]}
          onToggle={setPaper}
        />

        {printQuery.isLoading ? <SkeletonGroup variant="card" count={1} /> : null}

        {printQuery.isError ? (
          <p role="alert" className="text-caption text-destructive">
            {problemMessage(printQuery.error, t)}
          </p>
        ) : null}

        {!printQuery.isLoading && printQuery.data && !hasOrders ? (
          <p role="status" className="text-caption text-muted-foreground">
            {t('orders.print.empty')}
          </p>
        ) : null}

        {hasOrders && html ? (
          <div className="space-y-1.5">
            <p className="text-caption tabular-nums text-muted-foreground">
              {formatNumber(orderCount, lang)}
            </p>
            <iframe
              title={t('orders.print.title')}
              srcDoc={html}
              sandbox=""
              className="h-[45dvh] min-h-56 w-full rounded-control border border-border bg-card"
            />
          </div>
        ) : null}

        {failed ? (
          <p role="alert" className="text-caption text-destructive">
            {t('orders.print.printFailed')}
          </p>
        ) : null}

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 flex-1 shrink-0"
            disabled={!html}
            onClick={handleDownload}
          >
            {t('orders.print.download')}
          </Button>
          <Button
            type="button"
            className="min-h-11 flex-1 shrink-0"
            disabled={!html || busy}
            onClick={() => {
              void handlePrint();
            }}
          >
            {t('orders.print.print')}
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}
