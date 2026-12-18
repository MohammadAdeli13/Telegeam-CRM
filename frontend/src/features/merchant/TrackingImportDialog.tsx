import '@/shared/lib/i18n-v040';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { Upload, X } from '@/shared/ui/icons';
import { SegmentedControl } from '@/shared/ui/segmented-control';
import type { components } from '@/types/api';
import { useIdempotencyKey } from './idempotency-key';
import { orderOpsCodeMessage, orderOpsProblem } from './order-ops-copy';

type ImportPreview = components['schemas']['TrackingImportPreviewDto'];
type ImportResult = components['schemas']['TrackingImportResultDto'];
type ImportRow = components['schemas']['TrackingImportRowDto'];
type ImportMode = 'partial' | 'atomic';

/** Server-side cap (contract §2.5): the client refuses the upload before it leaves. */
const MAX_IMPORT_BYTES = 1_048_576;
const ALLOWED_EXTENSIONS = ['.csv', '.xlsx'];

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

/** The preview reports a boolean + a code; the table shows the class it implies. */
function matchClass(row: ImportRow): 'matched' | 'notFound' | 'ambiguous' | 'duplicate' | 'invalid' {
  if (row.match && !row.errorCode) {
    return 'matched';
  }
  switch (row.errorCode) {
    case 'order_not_found':
      return 'notFound';
    case 'ambiguous_order':
      return 'ambiguous';
    case 'duplicate_in_file':
      return 'duplicate';
    default:
      return 'invalid';
  }
}

const CLASS_KEY: Record<ReturnType<typeof matchClass>, string> = {
  matched: 'orders.import.classMatched',
  notFound: 'orders.import.classNotFound',
  ambiguous: 'orders.import.classAmbiguous',
  duplicate: 'orders.import.classDuplicate',
  invalid: 'orders.import.classInvalid',
};

export interface TrackingImportDialogProps {
  open: boolean;
  tenantKey: string;
  onClose: () => void;
  /**
   * v0.8.0 §7.2 — preview-only mode for a member without `orders.manage`. The
   * preview writes nothing and stays reachable; the apply (and its idempotency
   * key) is not painted, so the dialog cannot close on a refused write.
   */
  readOnly?: boolean;
  /** Fired after an apply so the page can refresh the list once. */
  onApplied?: (result: ImportResult) => void;
}

/**
 * v0.4.0 §2.5 — CSV/XLSX tracking import, behind `orders.trackingImport`.
 *
 * Two calls, both multipart, both same-origin through the typed client: a preview that
 * writes nothing, then an apply that carries a per-payload `Idempotency-Key`. A replay
 * (`Idempotent-Replay: true`) renders the stored result with a banner instead of
 * sending the file twice, and a 409 `tracking_import_rejected` renders the full
 * per-row report — never a bare "failed".
 *
 * The file is checked here (≤ 1 MiB, `.csv`/`.xlsx`) so an oversized upload never
 * starts; the server stays authoritative on rows, codes and status eligibility.
 */
export function TrackingImportDialog({
  open,
  tenantKey,
  onClose,
  readOnly = false,
  onApplied,
}: TrackingImportDialogProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ImportMode>('partial');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [replayed, setReplayed] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { idempotencyKey, resetIdempotencyKey } = useIdempotencyKey(
    `${mode}|${file?.name ?? ''}|${file?.size ?? 0}|${file?.lastModified ?? 0}`,
    true,
  );

  const reset = () => {
    setFile(null);
    setPreview(null);
    setResult(null);
    setFailure(null);
    setReplayed(false);
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  const previewMutation = useMutation({
    mutationFn: async (chosen: File): Promise<ImportPreview> => {
      const form = new FormData();
      form.append('file', chosen, chosen.name);
      // openapi-fetch sends a `FormData` body untouched (no JSON encoding, no
      // `Content-Type`), so the browser writes the multipart boundary. The generated
      // body type describes the JSON representation, hence the narrowing.
      const { data, error } = await apiClient.POST(
        '/api/v1/merchant/orders/tracking-import/preview',
        { body: form as unknown as { file?: string } },
      );
      if (error || !data) {
        throw error ?? new Error('tracking-import preview failed');
      }
      return data;
    },
    onSuccess: (data) => {
      setPreview(data);
      setFailure(null);
    },
    onError: (error) => {
      setFailure(orderOpsProblem(error, t));
    },
  });

  const applyMutation = useMutation({
    mutationFn: async (chosen: File): Promise<{ data: ImportResult; replay: boolean }> => {
      const form = new FormData();
      form.append('file', chosen, chosen.name);
      const { data, error, response } = await apiClient.POST(
        '/api/v1/merchant/orders/tracking-import',
        {
          params: { query: { mode } },
          body: form as unknown as { file?: string },
          headers: { 'Idempotency-Key': idempotencyKey },
        },
      );
      if (error || !data) {
        throw error ?? new Error('tracking-import failed');
      }
      return { data, replay: response?.headers.get('Idempotent-Replay') === 'true' };
    },
    onSuccess: ({ data, replay }) => {
      setResult(data);
      setReplayed(replay);
      setFailure(null);
      resetIdempotencyKey();
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'orders'] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'orders-quick'] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'order-count'] });
      onApplied?.(data);
    },
    onError: (error) => {
      setFailure(orderOpsProblem(error, t));
    },
  });

  const onPick = (chosen: File | null) => {
    setResult(null);
    setPreview(null);
    setFailure(null);
    setReplayed(false);
    if (!chosen) {
      setFile(null);
      return;
    }
    const extension = extensionOf(chosen.name);
    if (!ALLOWED_EXTENSIONS.includes(extension)) {
      setFile(null);
      setFailure(t('orders.import.badType'));
      return;
    }
    if (chosen.size > MAX_IMPORT_BYTES) {
      setFile(null);
      setFailure(t('orders.import.tooLarge'));
      return;
    }
    setFile(chosen);
  };

  const busy = previewMutation.isPending || applyMutation.isPending;
  const report = result ?? preview;
  const counts = report?.counts;

  return (
    <ModalDialog open={open} title={t('orders.import.title')} onClose={onClose}>
      <div className="space-y-3">
        {replayed ? (
          <p
            role="status"
            className="rounded-control border border-border bg-primary-soft px-3 py-2 text-caption text-primary-soft-foreground"
          >
            {t('orders.bulk.replay')}
          </p>
        ) : null}

        {/*
          v0.5.0 item 6 — the raw `<input type="file">` exposed the WebView's own
          "Choose File / No file chosen" chrome, which is untranslated and off the
          design system. The native input stays (it is the only way to open the
          picker) but is visually hidden and out of the tab order; the visible
          control is a `<Button>` that forwards its click, and the chosen file name
          is shown next to it with its own remove action. Keyboard order stays
          label → choose → remove → hint.
        */}
        <div className="space-y-1.5">
          <span id="tracking-import-file-label" className="text-label text-foreground">{t('orders.import.file')}</span>
          <input
            ref={inputRef}
            id="tracking-import-file"
            type="file"
            accept=".csv,.xlsx"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            disabled={busy}
            onChange={(event) => onPick(event.target.files?.[0] ?? null)}
          />
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 shrink-0"
              disabled={busy}
              aria-describedby="tracking-import-file-label"
              onClick={() => inputRef.current?.click()}
            >
              <Upload className="size-4" aria-hidden="true" />
              <span>{t('orders.import.choose')}</span>
            </Button>
            {file ? (
              <>
                <span
                  className="min-w-0 truncate text-caption text-foreground"
                  title={file.name}
                >
                  <bdi dir="ltr">{file.name}</bdi>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
                  disabled={busy}
                  aria-label={t('orders.import.clearFile')}
                  onClick={() => {
                    onPick(null);
                    if (inputRef.current) {
                      inputRef.current.value = '';
                    }
                  }}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </>
            ) : null}
          </div>
          <p className="text-caption text-muted-foreground">{t('orders.import.hint')}</p>
        </div>

        {report ? (
          <>
            <div className="space-y-1.5">
              <span className="text-label text-foreground">{t('orders.import.mode')}</span>
              <SegmentedControl<ImportMode>
                ariaLabel={t('orders.import.mode')}
                size="sm"
                value={mode}
                onChange={(next) => {
                  setMode(next);
                  setResult(null);
                }}
                options={[
                  { value: 'partial', label: t('orders.bulk.mode.partial') },
                  { value: 'atomic', label: t('orders.bulk.mode.atomic') },
                ]}
              />
            </div>

            {counts ? (
              <p role="status" className="rounded-control border border-border bg-muted px-3 py-2 text-body text-foreground">
                {result
                  ? t('orders.import.applied', {
                      applied: formatNumber(Number(result.applied), lang),
                      rejected: formatNumber(Number(result.rejected), lang),
                    })
                  : t('orders.import.counts', {
                      total: formatNumber(Number(counts.total), lang),
                      matched: formatNumber(Number(counts.matched), lang),
                      notFound: formatNumber(Number(counts.notFound), lang),
                      invalid: formatNumber(Number(counts.invalid), lang),
                      duplicate: formatNumber(Number(counts.duplicate), lang),
                    })}
              </p>
            ) : null}

            {report.rows.length === 0 ? (
              <p className="text-caption text-muted-foreground">{t('orders.import.empty')}</p>
            ) : (
              <div className="max-h-72 overflow-y-auto overscroll-contain rounded-control border border-border">
                <table className="w-full min-w-[36rem] border-collapse text-caption">
                  <caption className="sr-only">{t('orders.import.rowsTitle')}</caption>
                  <thead className="sticky top-0 bg-card text-label text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-2 py-2 text-start">{t('orders.import.colLine')}</th>
                      <th scope="col" className="px-2 py-2 text-start">{t('orders.import.colOrder')}</th>
                      <th scope="col" className="px-2 py-2 text-start">{t('orders.import.colCode')}</th>
                      <th scope="col" className="px-2 py-2 text-start">{t('orders.import.colCarrier')}</th>
                      <th scope="col" className="px-2 py-2 text-start">{t('orders.import.colMatch')}</th>
                      <th scope="col" className="px-2 py-2 text-start">{t('orders.import.colError')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((row) => {
                      const klass = matchClass(row);
                      return (
                        <tr key={row.line} className="border-t border-border">
                          <td className="px-2 py-2 tabular-nums">{formatNumber(Number(row.line), lang)}</td>
                          <td className="px-2 py-2 tabular-nums">
                            <bdi dir="ltr">
                              {row.orderNumber === null ? '—' : `#${formatNumber(Number(row.orderNumber), lang)}`}
                            </bdi>
                          </td>
                          <td className="px-2 py-2">
                            <bdi dir="ltr">{row.trackingCode ?? '—'}</bdi>
                          </td>
                          <td className="px-2 py-2">{row.carrier ?? '—'}</td>
                          <td className={cn('px-2 py-2', klass === 'matched' ? 'text-success-foreground' : 'text-destructive')}>
                            {t(CLASS_KEY[klass])}
                          </td>
                          <td className="px-2 py-2 text-destructive">
                            {row.errorCode ? orderOpsCodeMessage(row.errorCode, t) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : null}

        {failure ? (
          <p role="alert" className="text-caption text-destructive">
            {failure}
          </p>
        ) : null}

        <div className="sticky bottom-0 flex items-center gap-2 bg-card pb-[max(0px,var(--app-safe-bottom))]">
          {result ? (
            <Button
              type="button"
              className="min-h-11 w-full shrink-0"
              onClick={() => {
                reset();
                onClose();
              }}
            >
              {t('orders.bulk.close')}
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" className="min-h-11 flex-1 shrink-0" onClick={onClose}>
                {t('orders.bulk.close')}
              </Button>
              {/* §7.2 — the preview step stays for every member; the second click
                  (the apply) is the write and is not painted in preview-only mode. */}
              {readOnly && preview ? null : (
                <Button
                  type="button"
                  className="min-h-11 flex-1 shrink-0"
                  disabled={!file || busy}
                  onClick={() => {
                    if (!file) {
                      return;
                    }
                    if (preview) {
                      applyMutation.mutate(file);
                    } else {
                      previewMutation.mutate(file);
                    }
                  }}
                >
                  {preview ? t('orders.bulk.preview.apply') : t('orders.import.preview')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
