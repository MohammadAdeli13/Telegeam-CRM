import '@/shared/lib/i18n-v030c';
// v0.3.5-a copy (`orders.print.downloadFile.*`) rides the lazy `i18n-v035a` bundle.
import '@/shared/lib/i18n-v035a';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import '@/shared/lib/i18n-v070-merchant-a';
import { useTranslation } from 'react-i18next';
import { apiClient, problemMessage } from '@/shared/api/client';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { downloadFileViaBridge, isInsideTelegram, openTelegramLink } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { FilterChips, type FilterChipOption } from '@/shared/ui/filter-chips';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import type { components } from '@/types/api';
import {
  buildPrintDocument,
  type PrintDocType,
  type PrintLabels,
  type PrintPaper,
} from './print/print-document';
import {
  printHtmlDocument,
  readPrintDocumentFile,
  resolvePrintPalette,
  saveRemotePrintFile,
  type PrintDocumentFile,
  type PrintDocumentRequest,
} from './print/print-client';

type PrintData = components['schemas']['OrderPrintDataDto'];

/**
 * `POST /api/v1/merchant/orders/print-document` is authored by the backend lane inside
 * this same wave and is not in `contracts/openapi.json` yet, so the generated client has
 * no path for it. Narrowing the one call (instead of casting each argument) keeps the
 * rest of the file fully typed; drop this shim once `gen:api` picks the endpoint up.
 */
type PrintDocumentPost = (
  path: string,
  init: { body: PrintDocumentRequest },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;
const postPrintDocument = apiClient.POST as unknown as PrintDocumentPost;

/** The signed URL is single-use and short-lived; an expired link is its own message. */
class PrintFileExpiredError extends Error {}

type DownloadState = 'idle' | 'preparing' | 'started' | 'cancelled' | 'failed' | 'expired';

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
  const [printFailed, setPrintFailed] = useState(false);
  const [downloadState, setDownloadState] = useState<DownloadState>('idle');
  const [downloadFile, setDownloadFile] = useState<PrintDocumentFile | null>(null);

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
      // §5.3 — «جمع کالاها» / «رایگان» ride the additive optional labels, so the
      // builder keeps its old output for any caller that does not pass them.
      subtotalGoods: t('merchant.print.subtotalGoods'),
      free: t('merchant.print.free'),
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
    setPrintFailed(false);
    const ok = await printHtmlDocument(html);
    setBusy(false);
    if (!ok) {
      setPrintFailed(true);
    }
  };

  /**
   * F1-6 — one POST per user action, then the best available save path:
   *   1. Bot API 8.0 `downloadFile` (the client saves the signed URL itself),
   *   2. Telegram's in-app browser for older clients,
   *   3. a plain `<a download>` in a normal browser.
   * The Blob path is gone from the primary flow: the server renders the file, so nothing
   * is fabricated locally, and a failure is reported instead of silently doing nothing.
   */
  const downloadMutation = useMutation({
    mutationFn: async (): Promise<PrintDocumentFile> => {
      const { data, error, response } = await postPrintDocument(
        '/api/v1/merchant/orders/print-document',
        {
          body: {
            orderIds: [...orderIds],
            docType,
            paperSize: paper,
            lang,
          },
        },
      );
      if (response.status === 410) {
        throw new PrintFileExpiredError('print file expired');
      }
      if (error) {
        throw error;
      }
      const file = readPrintDocumentFile(data);
      if (!file) {
        throw new Error('print-document returned no download url');
      }
      return file;
    },
    retry: false,
  });

  const handleDownload = (): void => {
    if (!html || orderIds.length === 0 || downloadState === 'preparing') {
      return;
    }
    setDownloadState('preparing');
    setDownloadFile(null);
    downloadMutation.mutate(undefined, {
      onSuccess: (file) => {
        setDownloadFile(file);
        // Step 1 is a Telegram surface (Bot API 8.0 `downloadFile`): outside the Mini
        // App the call can only no-op, so the ladder starts at the browser anchor and
        // never touches the bridge or the in-app browser.
        if (!isInsideTelegram()) {
          setDownloadState(
            saveRemotePrintFile(file.downloadUrl, file.fileName) ? 'started' : 'failed',
          );
          return;
        }
        const bridged = downloadFileViaBridge(file.downloadUrl, file.fileName, (accepted) => {
          // The verdict arrives after the tap: a refusal keeps the dialog open with the
          // manual link instead of navigating without a gesture.
          setDownloadState(accepted ? 'started' : 'cancelled');
        });
        if (bridged) {
          // A client that never answers must not leave the button stuck on "preparing".
          window.setTimeout(() => {
            setDownloadState((current) => (current === 'preparing' ? 'cancelled' : current));
          }, 15_000);
          return;
        }
        openTelegramLink(file.downloadUrl);
        setDownloadState('started');
      },
      onError: (error) => {
        setDownloadState(error instanceof PrintFileExpiredError ? 'expired' : 'failed');
      },
    });
  };

  const downloadMessages: Record<Exclude<DownloadState, 'idle' | 'preparing'>, string> = {
    started: t('orders.print.downloadFile.started'),
    cancelled: t('orders.print.downloadFile.cancelled'),
    failed: t('orders.print.downloadFile.failed'),
    expired: t('orders.print.downloadFile.expired'),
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
            {/* A labelled count, not a bare «۱»: the naked number floated between the
                paper chips and the sheet and read as a stray badge. */}
            <p data-testid="print-order-count" className="text-caption tabular-nums text-muted-foreground">
              {t('merchant.print.orderCount', { count: formatNumber(orderCount, lang) })}
            </p>
            <iframe
              title={t('orders.print.title')}
              srcDoc={html}
              sandbox=""
              className="h-[45dvh] min-h-56 w-full rounded-control border border-border bg-card"
            />
          </div>
        ) : null}

        {printFailed ? (
          <p role="alert" className="text-caption text-destructive">
            {t('orders.print.printFailed')}
          </p>
        ) : null}

        {downloadState !== 'idle' && downloadState !== 'preparing' ? (
          <div role="status" aria-live="polite" className="space-y-1">
            <p
              className={
                downloadState === 'started'
                  ? 'text-caption text-muted-foreground'
                  : 'text-caption text-destructive'
              }
            >
              {downloadMessages[downloadState]}
            </p>
            {downloadFile && downloadState !== 'started' ? (
              <a
                href={downloadFile.downloadUrl}
                download={downloadFile.fileName}
                target="_blank"
                rel="noopener noreferrer"
                className="text-caption text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t('orders.print.downloadFile.openFallback')}
              </a>
            ) : null}
          </div>
        ) : null}

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 flex-1 shrink-0"
            disabled={!html || downloadState === 'preparing'}
            aria-busy={downloadState === 'preparing'}
            onClick={handleDownload}
          >
            {downloadState === 'preparing'
              ? t('orders.print.downloadFile.preparing')
              : t('orders.print.downloadFile.button')}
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
