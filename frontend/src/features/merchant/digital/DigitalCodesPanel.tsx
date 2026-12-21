import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  addDigitalCodes,
  deleteDigitalCode,
  DIGITAL_MAX_CODE_LINES,
  digitalProblemKey,
  listDigitalCodes,
  type AddDigitalCodesResult,
  type DigitalCodeDto,
} from '@/shared/api/digital';
import { formatNumber } from '@/shared/lib/format';
import '@/shared/lib/i18n-v060';
import '@/shared/lib/i18n-v070-merchant-b';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Check, Copy, Inbox, Trash2 } from '@/shared/ui/icons';
import { Pagination } from '@/shared/ui/pagination';
import { Switch } from '@/shared/ui/switch';
import { Textarea } from '@/shared/ui/textarea';

const PAGE_SIZE = 10;

/** Blank lines are dropped exactly like the server's importer does. */
function splitCodeDraft(draft: string): string[] {
  return draft
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * The code pool: batch import, a live counter, and the stored codes.
 *
 * §5.1 — a stored value arrives masked (`••••1234`) unless `reveal=true` is asked
 * for, and a masked value is display-only: it is never put in a request body, and
 * the row's only mutation is `DELETE …/digital-codes/{id}`, which is addressed by
 * id. Turning on `reveal` re-reads the page; it never edits the local strings.
 */
export function DigitalCodesPanel({
  tenantKey,
  productId,
  variantId,
  disabled,
}: {
  tenantKey: string;
  productId: string;
  variantId?: string;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const draftId = useId();

  const [draft, setDraft] = useState('');
  const [reveal, setReveal] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<AddDigitalCodesResult | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DigitalCodeDto | null>(null);

  const pending = splitCodeDraft(draft);
  const tooMany = pending.length > DIGITAL_MAX_CODE_LINES;

  const codesQuery = useQuery({
    queryKey: variantId
      ? ['merchant', tenantKey, 'digital-codes', productId, variantId, page, reveal]
      : ['merchant', tenantKey, 'digital-codes', productId, page, reveal],
    queryFn: async () => {
      const response = await listDigitalCodes(productId, { page, pageSize: PAGE_SIZE, reveal, variantId });
      if (response.error || !response.data) {
        throw response.error ?? new Error('digital codes failed');
      }
      return response.data;
    },
  });

  const importMutation = useMutation({
    mutationFn: async (codes: string[]) => {
      const response = await addDigitalCodes(productId, codes, variantId);
      if (response.error || !response.data) {
        throw response.error ?? new Error('digital codes import failed');
      }
      return response.data;
    },
    onSuccess: (data) => {
      triggerHaptic('success');
      setDraft('');
      setResult(data);
      void queryClient.invalidateQueries({
        queryKey: ['merchant', tenantKey, 'digital-codes', productId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['merchant', tenantKey, 'digital-config', productId],
      });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (codeId: string) => {
      const response = await deleteDigitalCode(productId, codeId, variantId);
      if (response.error) {
        throw response.error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      setDeleteError(null);
      setDeleted(true);
      setPendingDelete(null);
      void queryClient.invalidateQueries({
        queryKey: ['merchant', tenantKey, 'digital-codes', productId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['merchant', tenantKey, 'digital-config', productId],
      });
    },
    onError: (error) => {
      triggerHaptic('error');
      setDeleted(false);
      setDeleteError(digitalProblemKey(error, 'merchant'));
    },
  });

  const handleCopy = async (code: DigitalCodeDto) => {
    const ok = await copyTextToClipboard(code.value);
    if (ok) {
      triggerHaptic('success');
      setCopiedId(code.id);
      window.setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const total = codesQuery.data?.total ?? 0;
  const items = codesQuery.data?.items ?? [];
  // §7.1 — with an empty pool the stored-codes block and its reveal switch are noise:
  // the section above already prints the one «۰ آزاد · ۰ تخصیص‌یافته» line.
  const hasCodes = total > 0;

  return (
    <div className="space-y-3" data-testid="digital-codes-panel">
      <div className="space-y-1">
        <label htmlFor={draftId} className="block text-label text-foreground">
          {t('merchant.digital.codeDraftLabel')}
        </label>
        <Textarea
          id={draftId}
          value={draft}
          rows={3}
          dir="ltr"
          spellCheck={false}
          autoComplete="off"
          placeholder={t('merchant.digital.codeDraftPlaceholder')}
          aria-invalid={tooMany || undefined}
          disabled={disabled || importMutation.isPending}
          onChange={(event) => {
            setDraft(event.target.value);
            setResult(null);
          }}
        />
        <p className="text-caption text-muted-foreground">
          {t('merchantB.digital.codeDraftHelper', { max: formatNumber(DIGITAL_MAX_CODE_LINES, lang) })}
        </p>
        <p aria-live="polite" className="text-caption tabular-nums text-foreground">
          <bdi>{formatNumber(pending.length, lang)}</bdi> {t('merchant.digital.codeDraftCountLabel')}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          disabled={disabled || importMutation.isPending || pending.length === 0 || tooMany}
          onClick={() => importMutation.mutate(pending)}
        >
          {importMutation.isPending ? t('merchant.digital.importing') : t('merchant.digital.importCodes')}
        </Button>
        {importMutation.isError ? (
          <p role="status" className="text-caption text-destructive-soft-foreground">
            {t(digitalProblemKey(importMutation.error, 'merchant'))}
          </p>
        ) : null}
        {result ? (
          <p role="status" className="text-caption tabular-nums text-foreground">
            {t('merchant.digital.importAdded')} <bdi>{formatNumber(result.added, lang)}</bdi>
            {' · '}
            {t('merchant.digital.importDuplicates')} <bdi>{formatNumber(result.duplicates, lang)}</bdi>
            {' · '}
            {t('merchant.digital.importInvalid')} <bdi>{formatNumber(result.invalid, lang)}</bdi>
          </p>
        ) : null}
      </div>

      {hasCodes ? (
        <div className="space-y-2 border-t border-border pt-3" data-testid="digital-codes-stored">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-label text-foreground">{t('merchant.digital.poolListTitle')}</h4>
            <div className="flex items-center gap-2">
              <label htmlFor={`${draftId}-reveal`} className="text-caption text-muted-foreground">
                {t('merchant.digital.reveal')}
              </label>
              <Switch
                id={`${draftId}-reveal`}
                checked={reveal}
                ariaLabel={t('merchant.digital.reveal')}
                onCheckedChange={(next) => {
                  setReveal(next);
                  setPage(1);
                }}
              />
            </div>
          </div>
          {!reveal ? (
            <p className="text-caption text-muted-foreground">{t('merchant.digital.revealHint')}</p>
          ) : null}
          <p className="text-caption text-muted-foreground">{t('merchantB.digital.deleteCodeHint')}</p>

          {codesQuery.isLoading ? (
            <p role="status" aria-busy="true" className="text-caption text-muted-foreground">
              {t('merchant.digital.poolListTitle')}
            </p>
          ) : null}

          {!codesQuery.isLoading && items.length === 0 ? (
            <div className="flex items-center gap-2 rounded-control border border-border bg-background p-3">
              <Inbox className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <p className="text-caption text-muted-foreground">{t('merchant.digital.poolEmpty')}</p>
            </div>
          ) : null}

          {items.length > 0 ? (
            <ul className="divide-y divide-border" data-testid="digital-code-list">
              {items.map((code) => (
                <li key={code.id} className="flex items-center justify-between gap-2 py-2">
                  {/* §7.1 — the value owns its own line box and the badge keeps `leading-none`
                      on a centred axis, so the code text never collides with «آزاد». */}
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <code
                      dir="ltr"
                      className="min-w-0 flex-1 truncate rounded-control bg-muted px-2 py-2 text-start font-mono text-caption leading-none text-foreground [unicode-bidi:isolate]"
                    >
                      {code.value}
                    </code>
                    <Badge
                      variant={code.isClaimed ? 'secondary' : 'success'}
                      className="shrink-0 self-center whitespace-nowrap leading-none"
                    >
                      {code.isClaimed ? t('merchant.digital.claimedBadge') : t('merchant.digital.freeBadge')}
                    </Badge>
                  </div>
                  <div className="flex shrink-0 items-center">
                    {reveal ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={
                          copiedId === code.id ? t('merchant.digital.codeCopied') : t('merchant.digital.copyCode')
                        }
                        onClick={() => void handleCopy(code)}
                      >
                        {copiedId === code.id ? (
                          <Check className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Copy className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </Button>
                    ) : null}
                    {!code.isClaimed ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="text-destructive-soft-foreground"
                        aria-label={t('merchant.digital.deleteCode')}
                        disabled={deleteMutation.isPending}
                        onClick={() => setPendingDelete(code)}
                      >
                        <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}

          {deleteError ? (
            <p role="status" className="text-caption text-destructive-soft-foreground">
              {t(deleteError)}
            </p>
          ) : null}
          {deleted && !deleteError ? (
            <p role="status" className="text-caption text-success-foreground">
              {t('merchant.digital.codeDeleted')}
            </p>
          ) : null}

          {total > PAGE_SIZE ? (
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
          ) : null}
        </div>
      ) : null}

      {/* §7.1 — one code is a destructive action on the pool: it asks first and names the code. */}
      <ConfirmDialog
        open={pendingDelete !== null}
        title={t('merchantB.digital.deleteCodeTitle', { value: pendingDelete?.value ?? '' })}
        description={t('merchantB.digital.deleteCodeBody')}
        confirmLabel={t('merchant.digital.deleteCode')}
        busy={deleteMutation.isPending}
        onConfirm={() => {
          if (!pendingDelete) return;
          deleteMutation.mutate(pendingDelete.id);
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
