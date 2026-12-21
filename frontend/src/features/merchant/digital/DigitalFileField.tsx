import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DIGITAL_FILE_ACCEPT,
  digitalProblemKey,
  fileSizeParts,
  uploadDigitalFile,
  validateDigitalFile,
  type DigitalDeliveryConfigDto,
  type DigitalFileDto,
} from '@/shared/api/digital';
import { formatNumber } from '@/shared/lib/format';
import '@/shared/lib/i18n-v060';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { FileCheck, Trash2, Upload } from '@/shared/ui/icons';

/**
 * The `FileAsset` half of the digital-delivery section.
 *
 * The picker is a real `<input type="file">` inside a `<label>` (the pattern the
 * product-image queue already uses), so the 44 px target, the keyboard path and
 * the native sheet are all free. Validation runs **before** the request: the
 * 20 MB cap and the extension allow-list are enforced on the device, so a `.svg`
 * or a 21 MB file never costs an upload round-trip — plus the API's own
 * `file_too_large` / `unsupported_media_type` answer still lands as inline text.
 */
export function DigitalFileField({
  productId,
  variantId,
  file,
  busy,
  onUploaded,
  onRemove,
}: {
  productId: string;
  variantId?: string;
  file: DigitalFileDto | null;
  busy: boolean;
  onUploaded: (config: DigitalDeliveryConfigDto) => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const inputId = useId();
  const [uploading, setUploading] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const disabled = busy || uploading;

  const handlePick = async (picked: File | undefined) => {
    if (!picked) {
      return;
    }
    setNotice(null);

    const problem = validateDigitalFile(picked);
    if (problem) {
      triggerHaptic('error');
      setErrorKey(digitalProblemKey({ code: problem }, 'merchant'));
      return;
    }

    setErrorKey(null);
    setUploading(true);
    const result = await uploadDigitalFile(productId, picked, variantId);
    setUploading(false);

    if (result.error || !result.data) {
      triggerHaptic('error');
      setErrorKey(digitalProblemKey(result.error, 'merchant'));
      return;
    }

    triggerHaptic('success');
    setNotice(t('merchant.digital.uploaded'));
    onUploaded(result.data);
  };

  const size = file ? fileSizeParts(file.sizeBytes) : null;

  return (
    <div className="space-y-2" data-testid="digital-file-field">
      <p className="text-label text-foreground">{t('merchant.digital.fileLabel')}</p>

      {file ? (
        <div className="flex items-center gap-2 rounded-control border border-border bg-background p-2">
          <FileCheck className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <bdi
              dir="ltr"
              className="block truncate text-start text-caption text-foreground [unicode-bidi:isolate]"
            >
              {file.fileName}
            </bdi>
            {size ? (
              <p className="text-caption text-muted-foreground">
                <bdi className="tabular-nums">{formatNumber(size.value, lang, { maximumFractionDigits: 1 })}</bdi>{' '}
                {t(size.unit === 'mb' ? 'merchant.digital.sizeMb' : 'merchant.digital.sizeKb')}
              </p>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-destructive-soft-foreground"
            aria-label={t('merchant.digital.fileRemove')}
            disabled={disabled}
            onClick={onRemove}
          >
            <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      <label
        htmlFor={inputId}
        className="flex min-h-20 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-control border border-dashed border-border bg-card px-3 py-3 text-center transition-colors duration-150 hover:bg-muted active:scale-[0.98] focus-within:ring-2 focus-within:ring-ring motion-reduce:transition-none"
      >
        <Upload className="size-5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        <span className="text-label font-medium text-foreground">
          {uploading ? t('merchant.digital.uploading') : t('merchant.digital.fileChoose')}
        </span>
        <span className="text-caption text-muted-foreground">{t('merchant.digital.fileHint')}</span>
        <input
          id={inputId}
          type="file"
          accept={DIGITAL_FILE_ACCEPT}
          disabled={disabled}
          onChange={(event) => {
            void handlePick(event.target.files?.[0]);
          }}
          onClick={(event) => {
            /* Reset on open, never in `onChange`: the Android WebView content URI
               is invalidated when the value is cleared while the file is read. */
            event.currentTarget.value = '';
          }}
          className="sr-only"
          data-testid="digital-file-input"
        />
      </label>

      <p className="text-caption text-muted-foreground">
        {t('merchant.digital.fileReplaceHint')}
      </p>

      {errorKey ? (
        <p role="status" className="text-caption text-destructive-soft-foreground">
          {t(errorKey)}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-caption text-success-foreground">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
