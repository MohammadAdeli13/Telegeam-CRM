import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { isPermissionCode } from '@/features/auth/permissions';
import { apiClient, extractProblemCode, extractProblemMessage } from '@/shared/api/client';
import { formatDate, formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n-v080-staff';
import { copyTextToClipboard, openTelegramLink } from '@/shared/lib/telegram';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Select } from '@/shared/ui/select';
import type { components } from '@/types/api';
import { StaffPermissionToggles } from './StaffPermissionToggles';

type StaffMemberDto = components['schemas']['StaffMemberDto'];

/** Contract §6.3 — the label cap the server enforces; the counter mirrors it. */
const LABEL_MAX = 60;
/** Contract §3.4 — an invitation lives between 1 and 30 days. */
const EXPIRY_MIN_DAYS = 1;
const EXPIRY_MAX_DAYS = 30;
const EXPIRY_DEFAULT_DAYS = 7;

const EXPIRY_CHOICES: number[] = Array.from(
  { length: EXPIRY_MAX_DAYS - EXPIRY_MIN_DAYS + 1 },
  (_unused, index) => EXPIRY_MIN_DAYS + index,
);

/**
 * A failed staff call carries the RFC 7807 `code` so the caller can localize it
 * through `errors.<code>` instead of rendering the server's English `detail`.
 */
class StaffRequestFailure extends Error {
  constructor(
    readonly code: string | null,
    message: string,
    readonly unknownCodes: string[] = [],
  ) {
    super(message);
  }
}

/** `details.unknownCodes` on a `400 validation_error` (contract §4.3). */
function readUnknownCodes(error: unknown): string[] {
  const details = (error as { details?: { unknownCodes?: unknown } } | null)?.details;
  const codes = details?.unknownCodes;
  return Array.isArray(codes)
    ? codes.filter((item): item is string => typeof item === 'string')
    : [];
}

export type StaffSheetProps =
  | { open: boolean; onClose: () => void; mode: 'invite'; onCreated?: (link: string) => void }
  | { open: boolean; onClose: () => void; mode: 'edit'; member: StaffMemberDto };

/**
 * v0.8.0 PR-2 §5.1 — one sheet, two modes.
 *
 * The just-created invitation `link` is the only disclosure the owner ever gets
 * (the list endpoint carries no token), so it lives in component state for the
 * life of this sheet and is dropped on close: no storage, no query string.
 * Presets and toggles come from `StaffPermissionToggles`; the PATCH is always the
 * FULL array because the endpoint replaces, never merges.
 */
export function StaffSheet(props: StaffSheetProps) {
  return props.mode === 'invite' ? <InviteSheet {...props} /> : <EditSheet {...props} />;
}

function InviteSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  mode: 'invite';
  onCreated?: (link: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const { session } = useAuth();
  const tenantId = session?.activeTenant?.id ?? null;
  const shopName = session?.activeTenant?.name ?? '';

  const [label, setLabel] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [expiresInDays, setExpiresInDays] = useState<number>(EXPIRY_DEFAULT_DAYS);
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [createdAt, setCreatedAt] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle');

  // Closing is the only thing that clears the capability (§5.1).
  useEffect(() => {
    if (open) {
      return;
    }
    setCreatedLink(null);
    setCreatedAt(null);
    setLabel('');
    setCodes([]);
    setExpiresInDays(EXPIRY_DEFAULT_DAYS);
    setFormError(null);
    setCopyState('idle');
  }, [open]);

  const labelTooLong = label.trim().length > LABEL_MAX;
  const valid = codes.length > 0 && !labelTooLong;

  const createMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/staff/invitations', {
        body: {
          permissions: codes,
          label: label.trim() === '' ? null : label.trim(),
          expiresInDays,
        },
      });
      if (error || !data) {
        throw new StaffRequestFailure(
          extractProblemCode(error),
          extractProblemMessage(error, ''),
          readUnknownCodes(error),
        );
      }
      return data;
    },
    retry: false,
    onSuccess: (created) => {
      setFormError(null);
      setCreatedLink(created.link);
      setCreatedAt(created.invitation.expiresAt);
      onCreated?.(created.link);
      if (tenantId) {
        void queryClient.invalidateQueries({ queryKey: ['v080-staff-invitations', tenantId] });
      }
    },
    onError: (error) => {
      const code = error instanceof StaffRequestFailure ? error.code : null;
      const unknown = error instanceof StaffRequestFailure ? error.unknownCodes : [];
      if (code === 'validation_error') {
        setFormError(
          unknown.length > 0
            ? `${t('errors.validation_failed')} ${t('staff.validation.unknownCodes', {
                codes: unknown.join(', '),
              })}`
            : t('errors.validation_failed'),
        );
        return;
      }
      setFormError(
        code === 'invitation_limit_reached'
          ? t('errors.invitation_limit_reached')
          : extractProblemMessage(error, t('staff.invite.states.network')),
      );
    },
  });

  const share = () => {
    try {
      openTelegramLink(
        `https://t.me/share/url?url=${encodeURIComponent(createdLink ?? '')}&text=${encodeURIComponent(shopName)}`,
      );
    } catch {
      setFormError(t('staff.linkReady.shareFailed'));
    }
  };

  const copy = async () => {
    if (!createdLink) {
      return;
    }
    const copied = await copyTextToClipboard(createdLink);
    setCopyState(copied ? 'done' : 'failed');
  };

  const footer = createdLink ? (
    <Button type="button" className="min-h-11 w-full" onClick={onClose}>
      {t('staff.sheet.done')}
    </Button>
  ) : (
    <Button
      type="button"
      data-testid="invite-submit"
      className="min-h-11 w-full"
      disabled={createMutation.isPending || !valid}
      onClick={() => createMutation.mutate()}
    >
      {createMutation.isPending ? t('common.saving') : t('staff.owner.create')}
    </Button>
  );

  return (
    <div data-testid="staff-sheet">
      <BottomSheet
        open={open}
        onClose={onClose}
        title={t('staff.sheet.inviteTitle')}
        description={t('staff.sheet.inviteDescription')}
        size="tall"
        footer={footer}
      >
        {createdLink ? (
          <div className="space-y-3">
            <p className="text-label text-foreground">{t('staff.sheet.linkReadyTitle')}</p>
            <p className="text-caption text-muted-foreground">{t('staff.sheet.linkReadyBody')}</p>
            <p
              data-testid="invite-link"
              className="break-all rounded-control border border-border bg-background p-3 text-caption text-foreground"
            >
              <bdi dir="ltr">{createdLink}</bdi>
            </p>
            {createdAt ? (
              <p className="text-caption text-muted-foreground">
                {`${t('staff.expiry.field')}: `}
                <bdi>{formatDate(createdAt, lang)}</bdi>
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                data-testid="invite-copy"
                className="min-h-11 flex-1"
                onClick={() => void copy()}
              >
                {t('staff.linkReady.copy')}
              </Button>
              <Button
                type="button"
                variant="outline"
                data-testid="invite-share"
                className="min-h-11 flex-1"
                onClick={share}
              >
                {t('staff.linkReady.share')}
              </Button>
            </div>
            {copyState === 'done' ? (
              <p role="status" className="text-caption text-success-foreground">
                {t('staff.linkReady.copied')}
              </p>
            ) : null}
            {copyState === 'failed' ? (
              <p role="alert" className="text-caption text-destructive-soft-foreground">
                {t('staff.linkReady.copyFailed')}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <Label htmlFor="staff-invite-label">{t('staff.label.field')}</Label>
              <Input
                id="staff-invite-label"
                value={label}
                maxLength={LABEL_MAX}
                aria-describedby="staff-invite-label-hint"
                onChange={(event) => setLabel(event.target.value)}
              />
              <div className="mt-1 flex items-center justify-between gap-2">
                <p id="staff-invite-label-hint" className="text-caption text-muted-foreground">
                  {t('staff.label.maxLengthHint')}
                </p>
                <p data-testid="invite-label-counter" className="text-caption text-muted-foreground">
                  {t('staff.label.counter', {
                    count: formatNumber(label.length, lang, { useGrouping: false }),
                  })}
                </p>
              </div>
              {labelTooLong ? (
                <p role="alert" className="mt-1 text-caption text-destructive-soft-foreground">
                  {t('staff.validation.labelTooLong')}
                </p>
              ) : null}
            </div>

            <div>
              <Label htmlFor="staff-invite-expiry">{t('staff.expiry.field')}</Label>
              <Select
                id="staff-invite-expiry"
                value={String(expiresInDays)}
                onChange={(event) => setExpiresInDays(Number(event.target.value))}
              >
                {EXPIRY_CHOICES.map((days) => (
                  <option key={days} value={String(days)}>
                    {t('staff.expiry.days', {
                      count: formatNumber(days, lang, { useGrouping: false }),
                    })}
                  </option>
                ))}
              </Select>
            </div>

            <StaffPermissionToggles
              value={codes}
              onChange={setCodes}
              disabled={createMutation.isPending}
            />

            {codes.length === 0 ? (
              <p role="alert" className="text-caption text-destructive-soft-foreground">
                {t('staff.validation.minOnePermission')}
              </p>
            ) : null}

            {formError ? (
              <p
                data-testid="staff-sheet-error"
                role="alert"
                className="rounded-control bg-destructive/10 p-3 text-caption text-destructive-soft-foreground"
              >
                {formError}
              </p>
            ) : null}
          </div>
        )}
      </BottomSheet>
    </div>
  );
}

function EditSheet({
  open,
  onClose,
  member,
}: {
  open: boolean;
  onClose: () => void;
  mode: 'edit';
  member: StaffMemberDto;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { session } = useAuth();
  const tenantId = session?.activeTenant?.id ?? null;

  const [codes, setCodes] = useState<string[]>(() =>
    member.permissions.filter(isPermissionCode),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // A different member (or a reopened sheet) starts from that member's own set.
  useEffect(() => {
    setCodes(member.permissions.filter(isPermissionCode));
    setFormError(null);
    setConfirmRemove(false);
  }, [member.userId, member.permissions, open]);

  const refresh = () => {
    if (tenantId) {
      void queryClient.invalidateQueries({ queryKey: ['v080-staff', tenantId] });
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/staff/{userId}', {
        params: { path: { userId: member.userId } },
        // Full replacement, never a delta (§4.3).
        body: { permissions: codes },
      });
      if (error || !data) {
        throw new StaffRequestFailure(extractProblemCode(error), extractProblemMessage(error, ''));
      }
      return data;
    },
    retry: false,
    onSuccess: () => {
      setFormError(null);
      refresh();
      onClose();
    },
    onError: (error) => {
      const code = error instanceof StaffRequestFailure ? error.code : null;
      setFormError(
        code === 'cannot_modify_owner'
          ? t('errors.cannot_modify_owner')
          : extractProblemMessage(error, t('staff.invite.states.network')),
      );
    },
  });

  const removeMutation = useMutation({
    mutationFn: async () => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/staff/{userId}', {
        params: { path: { userId: member.userId } },
      });
      if (error) {
        throw new StaffRequestFailure(extractProblemCode(error), extractProblemMessage(error, ''));
      }
    },
    retry: false,
    onSuccess: () => {
      setConfirmRemove(false);
      refresh();
      onClose();
    },
    onError: (error) => {
      const code = error instanceof StaffRequestFailure ? error.code : null;
      setConfirmRemove(false);
      setFormError(
        code === 'cannot_modify_owner'
          ? t('errors.cannot_modify_owner')
          : extractProblemMessage(error, t('staff.invite.states.network')),
      );
    },
  });

  return (
    <div data-testid="staff-sheet">
      <BottomSheet
        open={open && !confirmRemove}
        onClose={onClose}
        title={t('staff.sheet.editTitle')}
        description={t('staff.sheet.editDescription')}
        size="tall"
        footer={
          <div className="space-y-2">
            <Button
              type="button"
              data-testid="staff-sheet-save"
              className="min-h-11 w-full"
              disabled={saveMutation.isPending || codes.length === 0}
              onClick={() => saveMutation.mutate()}
            >
              {saveMutation.isPending ? t('common.saving') : t('staff.sheet.save')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="staff-remove"
              className="min-h-11 w-full"
              disabled={removeMutation.isPending}
              onClick={() => setConfirmRemove(true)}
            >
              {t('staff.owner.removeMember')}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <bdi className="text-label text-foreground">{member.displayName}</bdi>
            {member.username ? (
              <bdi dir="ltr" className="text-caption text-muted-foreground">
                {`@${member.username}`}
              </bdi>
            ) : null}
          </div>

          <StaffPermissionToggles
            value={codes}
            onChange={setCodes}
            disabled={saveMutation.isPending}
          />

          {codes.length === 0 ? (
            <p role="alert" className="text-caption text-destructive-soft-foreground">
              {t('staff.validation.minOnePermission')}
            </p>
          ) : null}

          {formError ? (
            <p
              data-testid="staff-sheet-error"
              role="alert"
              className="rounded-control bg-destructive/10 p-3 text-caption text-destructive-soft-foreground"
            >
              {formError}
            </p>
          ) : null}
        </div>
      </BottomSheet>

      {confirmRemove ? (
        <ConfirmDialog
          open
          title={t('staff.sheet.removeConfirmTitle')}
          description={t('staff.sheet.removeConfirmBody', { name: member.displayName })}
          confirmLabel={t('staff.sheet.removeConfirmCta')}
          cancelLabel={t('staff.sheet.cancel')}
          busy={removeMutation.isPending}
          onConfirm={() => removeMutation.mutate()}
          onCancel={() => setConfirmRemove(false)}
        />
      ) : null}
    </div>
  );
}
