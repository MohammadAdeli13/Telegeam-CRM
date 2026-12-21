import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { isPermissionCode } from '@/features/auth/permissions';
import { apiClient, extractProblemCode, extractProblemMessage } from '@/shared/api/client';
import { formatDate, formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
// v0.8.0 §7.5 — this file is the lazy body, so the staff overlay loads here.
import '@/shared/lib/i18n-v080-staff';
import { copyTextToClipboard, openTelegramLink } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { ShieldAlert } from '@/shared/ui/icons';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { LoadingState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';
import { StaffSheet } from './StaffSheet';
import { permissionLabelKey } from './staff-presets';

type StaffMemberDto = components['schemas']['StaffMemberDto'];
type InvitationDto = components['schemas']['InvitationDto'];

/** contract §3.4 — the API never returns a cap, so the client states both. */
const MAX_STAFF = 20;
const MAX_OPEN_INVITATIONS = 20;

/**
 * A failed staff call keeps the RFC 7807 `code` so the panel can localize it via
 * `errors.<code>` and stop on a permission answer instead of retrying.
 */
class StaffRequestFailure extends Error {
  constructor(
    readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

/** `403` answers that mean "this surface is not yours" — one message, then stop. */
function stopCodeOf(error: unknown): string | null {
  const code = error instanceof StaffRequestFailure ? error.code : null;
  return code === 'permission_denied' || code === 'not_a_tenant_member' || code === 'staff_access_expired' ? code : null;
}

type SheetState =
  | { mode: 'invite' }
  | { mode: 'edit'; member: StaffMemberDto; renewAccess?: boolean }
  | null;

/**
 * v0.8.0 PR-2 — the owner's staff surface (contract §3, §4, §5.1).
 *
 * Mounted only when the owner opens the section (`lazy` + `onOpen`), so a staff
 * member never issues a `/staff` request at all. State ownership: the two lists
 * are server state (TanStack Query keys below), the created invitation link is
 * ephemeral component state that dies with this body, and everything else is
 * local UI state. The link is never written to storage or to the URL.
 */
export default function StaffSectionBody() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { session } = useAuth();
  const tenantId = session?.activeTenant?.id ?? null;
  const shopName = session?.activeTenant?.name ?? '';
  const lang = normalizeLanguage(i18n.language);
  const separator = lang === 'fa' ? '، ' : ', ';

  const [sheet, setSheet] = useState<SheetState>(null);
  const [removingMember, setRemovingMember] = useState<StaffMemberDto | null>(null);
  const [revokingInvitation, setRevokingInvitation] = useState<InvitationDto | null>(null);
  /** The just-created capability: component state only (§5.1). */
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);

  const staffQuery = useQuery({
    queryKey: ['v080-staff', tenantId],
    queryFn: async (): Promise<StaffMemberDto[]> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/staff');
      if (error || !data) {
        throw new StaffRequestFailure(extractProblemCode(error), extractProblemMessage(error, ''));
      }
      return data;
    },
    enabled: Boolean(tenantId),
    retry: false,
  });

  const invitationsQuery = useQuery({
    queryKey: ['v080-staff-invitations', tenantId],
    queryFn: async (): Promise<InvitationDto[]> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/staff/invitations');
      if (error || !data) {
        throw new StaffRequestFailure(extractProblemCode(error), extractProblemMessage(error, ''));
      }
      return data;
    },
    enabled: Boolean(tenantId),
    retry: false,
  });

  const refreshStaff = () => {
    if (tenantId) {
      void queryClient.invalidateQueries({ queryKey: ['v080-staff', tenantId] });
    }
  };
  const refreshInvitations = () => {
    if (tenantId) {
      void queryClient.invalidateQueries({ queryKey: ['v080-staff-invitations', tenantId] });
    }
  };

  const removeMemberMutation = useMutation({
    mutationFn: async (member: StaffMemberDto) => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/staff/{userId}', {
        params: { path: { userId: member.userId } },
      });
      if (error) {
        throw new StaffRequestFailure(extractProblemCode(error), extractProblemMessage(error, ''));
      }
    },
    retry: false,
    onSuccess: () => {
      setRemovingMember(null);
      refreshStaff();
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (invitation: InvitationDto) => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/staff/invitations/{invitationId}', {
        params: { path: { invitationId: invitation.id } },
      });
      if (error) {
        throw new StaffRequestFailure(extractProblemCode(error), extractProblemMessage(error, ''));
      }
    },
    retry: false,
    onSuccess: () => {
      setRevokingInvitation(null);
      refreshInvitations();
    },
  });

  // §4.1 — a 403 is terminal for this surface: one message, no retry loop, no crash.
  const stopped = staffQuery.error ?? invitationsQuery.error;
  const stopCode = stopCodeOf(stopped);
  if (stopCode) {
    return (
      <p
        data-testid="staff-error"
        role="alert"
        className="rounded-control bg-destructive/10 p-3 text-caption text-destructive-soft-foreground"
      >
        {t(`errors.${stopCode}`)}
      </p>
    );
  }

  if (staffQuery.isLoading || invitationsQuery.isLoading) {
    return <LoadingState rows={3} />;
  }

  const otherError = staffQuery.error ?? invitationsQuery.error;
  if (otherError) {
    return (
      <p
        data-testid="staff-error"
        role="alert"
        className="rounded-control bg-destructive/10 p-3 text-caption text-destructive-soft-foreground"
      >
        {extractProblemMessage(otherError, t('staff.invite.states.network'))}
      </p>
    );
  }

  const members = staffQuery.data ?? [];
  const invitations = invitationsQuery.data ?? [];
  const ownerRows = members.filter((member) => member.isOwner);
  const staffRows = members.filter((member) => !member.isOwner);
  const openInvitations = invitations.filter((invitation) => invitation.status === 'open');

  const atStaffCap = staffRows.length >= MAX_STAFF;
  const atInvitationCap = openInvitations.length >= MAX_OPEN_INVITATIONS;
  const createDisabled = atStaffCap || atInvitationCap;
  const blockedReason = atStaffCap
    ? t('staff.owner.createBlockedStaff')
    : atInvitationCap
      ? t('staff.owner.createBlockedInvitations')
      : null;

  const labelsOf = (codes: string[]): string =>
    codes
      .filter(isPermissionCode)
      .map((code) => t(permissionLabelKey(code)))
      .join(separator);

  const copyLink = async (link: string) => {
    const copied = await copyTextToClipboard(link);
    setCopyFailed(!copied);
  };

  const shareLink = (link: string) => {
    openTelegramLink(
      `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(shopName)}`,
    );
  };

  return (
    <div className="space-y-4">
      {/* 1 — counters + the one create action, with its blocking reason under it */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-caption text-muted-foreground">{t('staff.owner.membersHeading')}</span>
          <span
            data-testid="staff-count"
            className="rounded-full bg-muted px-2.5 py-0.5 text-caption text-foreground"
          >
            {t('staff.owner.countOf', {
              count: formatNumber(staffRows.length, lang, { useGrouping: false }),
              max: formatNumber(MAX_STAFF, lang, { useGrouping: false }),
            })}
          </span>
          <span className="text-caption text-muted-foreground">
            {t('staff.owner.invitationsHeading')}
          </span>
          <span
            data-testid="invite-count"
            className="rounded-full bg-muted px-2.5 py-0.5 text-caption text-foreground"
          >
            {t('staff.owner.countOf', {
              count: formatNumber(openInvitations.length, lang, { useGrouping: false }),
              max: formatNumber(MAX_OPEN_INVITATIONS, lang, { useGrouping: false }),
            })}
          </span>
        </div>

        <Button
          type="button"
          data-testid="staff-create-invite"
          aria-haspopup="dialog"
          className="min-h-11 w-full"
          disabled={createDisabled}
          onClick={() => {
            setCopyFailed(false);
            setSheet({ mode: 'invite' });
          }}
        >
          {t('staff.owner.create')}
        </Button>
        {blockedReason ? (
          <p
            data-testid="staff-create-blocked"
            className="text-caption text-muted-foreground"
          >
            {blockedReason}
          </p>
        ) : null}
      </div>

      {/* The just-created link lives here only while the sheet is closed (§5.1). */}
      {createdLink && !sheet ? (
        <div className="space-y-2 rounded-control border border-border bg-background p-3">
          <p className="text-label text-foreground">{t('staff.sheet.linkReadyTitle')}</p>
          <p className="text-caption text-muted-foreground">{t('staff.sheet.linkReadyBody')}</p>
          <p data-testid="invite-link" className="break-all text-caption text-foreground">
            <bdi dir="ltr">{createdLink}</bdi>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              data-testid="invite-copy"
              className="min-h-11 flex-1"
              onClick={() => void copyLink(createdLink)}
            >
              {t('staff.linkReady.copy')}
            </Button>
            <Button
              type="button"
              variant="outline"
              data-testid="invite-share"
              className="min-h-11 flex-1"
              onClick={() => shareLink(createdLink)}
            >
              {t('staff.linkReady.share')}
            </Button>
          </div>
          {copyFailed ? (
            <p role="alert" className="text-caption text-destructive-soft-foreground">
              {t('staff.linkReady.copyFailed')}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* 2 — members: the owner row first, then the staff rows */}
      <ul className="space-y-2">
        {[...ownerRows, ...staffRows].map((member) => (
          <li
            key={member.userId}
            data-testid="staff-row"
            data-user-id={member.userId}
            className="space-y-2 rounded-control border border-border bg-background p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <bdi className="text-label text-foreground">{member.displayName}</bdi>
              {member.username ? (
                <bdi dir="ltr" className="text-caption text-muted-foreground">
                  {`@${member.username}`}
                </bdi>
              ) : null}
              <Badge>{t(member.isOwner ? 'roles.MerchantOwner' : 'roles.MerchantStaff')}</Badge>
              {member.isAccessExpired ? (
                <Badge variant="destructive">
                  <ShieldAlert aria-hidden="true" className="me-1 size-3.5" />
                  {t('staff.accessExpired.badge')}
                </Badge>
              ) : null}
            </div>

            <p className="text-caption text-muted-foreground">
              {`${t('staff.owner.joinDateLabel')}: `}
              <bdi>{formatDate(member.joinedAt, lang)}</bdi>
            </p>

            <p
              data-testid="staff-row-permissions"
              className="text-caption text-foreground"
            >
              {member.isOwner
                ? t('staff.owner.fullAccess')
                : labelsOf(member.permissions)}
            </p>

            {member.isOwner ? (
              <p className="text-caption text-muted-foreground">
                {t('staff.owner.ownerFixedHint')}
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="staff-edit"
                  aria-haspopup="dialog"
                  className="min-h-11"
                  onClick={() => {
                    setCopyFailed(false);
                    setSheet({ mode: 'edit', member });
                  }}
                >
                  {t('staff.owner.editAccess')}
                </Button>
                {member.isAccessExpired ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="staff-extend-access"
                    aria-haspopup="dialog"
                    className="min-h-11"
                    onClick={() => setSheet({ mode: 'edit', member, renewAccess: true })}
                  >
                    {t('staff.accessExpired.extend')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="staff-remove"
                  className="min-h-11 text-destructive-soft-foreground"
                  disabled={removeMemberMutation.isPending}
                  onClick={() => setRemovingMember(member)}
                >
                  {t('staff.owner.removeMember')}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>

      {staffRows.length === 0 ? (
        <p className="text-caption text-muted-foreground">{t('staff.owner.noMembersYet')}</p>
      ) : null}

      {/* 3 — invitations: open rows can be revoked, expired rows are muted history */}
      <h3 className="text-label text-foreground">{t('staff.owner.invitationsHeading')}</h3>
      <ul className="space-y-2">
        {invitations.map((invitation) => {
          const expired = invitation.status !== 'open';
          return (
            <li
              key={invitation.id}
              data-testid="invite-row"
              data-invitation-id={invitation.id}
              data-status={invitation.status}
              className={[
                'space-y-2 rounded-control border border-border p-3',
                expired ? 'bg-muted text-muted-foreground' : 'bg-background',
              ].join(' ')}
            >
              <p className="text-label">
                <bdi>{invitation.label ?? t('staff.invite.labelFallback')}</bdi>
              </p>
              <p className="text-caption">{labelsOf(invitation.permissions)}</p>
              <p className="text-caption">
                {`${t('staff.expiry.field')}: `}
                <bdi>{formatDate(invitation.expiresAt, lang)}</bdi>
              </p>
              {expired ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="invite-revoke"
                  className="min-h-11"
                  disabled={revokeMutation.isPending}
                  onClick={() => setRevokingInvitation(invitation)}
                >
                  {t('staff.owner.revokeInvitation')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>

      {invitations.length === 0 ? (
        <p className="text-caption text-muted-foreground">{t('staff.owner.noOpenInvitations')}</p>
      ) : null}

      {/* 4 — overlays: exactly one at a time */}
      {sheet === null && removingMember ? (
        <ConfirmDialog
          open
          title={t('staff.sheet.removeConfirmTitle')}
          description={t('staff.sheet.removeConfirmBody', { name: removingMember.displayName })}
          confirmLabel={t('staff.sheet.removeConfirmCta')}
          cancelLabel={t('staff.sheet.cancel')}
          busy={removeMemberMutation.isPending}
          onConfirm={() => removeMemberMutation.mutate(removingMember)}
          onCancel={() => setRemovingMember(null)}
        />
      ) : null}

      {sheet === null && revokingInvitation ? (
        <ConfirmDialog
          open
          title={t('staff.owner.revokeInvitation')}
          description={t('staff.owner.revokeInvitation')}
          confirmLabel={t('staff.sheet.removeConfirmCta')}
          cancelLabel={t('staff.sheet.cancel')}
          busy={revokeMutation.isPending}
          onConfirm={() => revokeMutation.mutate(revokingInvitation)}
          onCancel={() => setRevokingInvitation(null)}
        />
      ) : null}

      {sheet === null ? null : sheet.mode === 'invite' ? (
        <StaffSheet
          open
          mode="invite"
          onClose={() => setSheet(null)}
          onCreated={(link) => {
            setCreatedLink(link);
            setCopyFailed(false);
          }}
        />
      ) : (
        <StaffSheet open mode="edit" member={sheet.member} renewAccess={sheet.renewAccess} onClose={() => setSheet(null)} />
      )}
    </div>
  );
}
