import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import {
  hasPermission,
  isOwner,
  isPermissionCode,
} from '@/features/auth/permissions';
import { OpenInTelegramPage } from '@/features/storefront/OpenInTelegramPage';
import { apiClient, extractProblemCode, extractProblemMessage } from '@/shared/api/client';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n-v080-staff';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { LoadingState } from '@/shared/ui/state-views';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One failure kind per §5.4 row.
 *
 * The branch is chosen from the problem `code`, never from the HTTP status alone
 * (§5.4 opening line / §6.3), because the rate limiter writes a 429 with no
 * domain code and a 403 is always `invitation_invalid_or_expired` — two statuses
 * that must not be allowed to collapse into one message.
 */
type InviteFailureKind =
  | 'invalidOrExpired'
  | 'alreadyMember'
  | 'ownInvitation'
  | 'staffLimit'
  | 'rateLimited'
  | 'authFailed'
  | 'network';

class InviteRequestFailure extends Error {
  readonly code: string | null;
  readonly status: number | null;
  readonly detail: string | null;

  constructor(code: string | null, status: number | null, detail: string | null) {
    super('invitation-request-failed');
    this.name = 'InviteRequestFailure';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

function classifyFailure(cause: unknown): InviteFailureKind {
  if (cause instanceof InviteRequestFailure) {
    switch (cause.code) {
      case 'invitation_invalid_or_expired':
        return 'invalidOrExpired';
      case 'already_shop_member':
        return 'alreadyMember';
      case 'cannot_accept_own_invitation':
        return 'ownInvitation';
      case 'staff_limit_reached':
        return 'staffLimit';
      case 'unauthorized':
        return 'authFailed';
      default:
        break;
    }
    if (cause.status === 401) {
      return 'authFailed';
    }
    if (cause.status === 429) {
      return 'rateLimited';
    }
  }
  // Transport failure or 5xx: retryable, and preview is side-effect free (§5.4).
  return 'network';
}

function failureDetail(cause: unknown): string | null {
  return cause instanceof InviteRequestFailure ? cause.detail : null;
}

/**
 * Milliseconds left, or `null` for an unparseable date. The caller renders
 * `ceil(remaining / 24h)` days **and** requires at least one whole day to remain
 * (§5.2 step 6): the formula keeps the number honest and the `>= DAY_MS` guard is
 * what removes the line under 24 hours, so a last-hour invite never prints
 * «۰ روز دیگر» and never turns a decision into a countdown.
 */
function remainingUntil(expiresAt: string, now: number): number | null {
  const expires = Date.parse(expiresAt);
  if (Number.isNaN(expires)) {
    return null;
  }
  return expires - now;
}

/**
 * The first route this membership may open (§7.2): the dashboard always, so it is
 * the fallback for a staff member holding none of the three read codes.
 */
function firstPermittedRoute(role: string | null, permissions: readonly string[]): string {
  if (isOwner(role)) {
    return '/merchant';
  }
  if (hasPermission(permissions, 'products.read')) {
    return '/merchant/products';
  }
  if (hasPermission(permissions, 'orders.read')) {
    return '/merchant/orders';
  }
  if (hasPermission(permissions, 'customers.read')) {
    return '/merchant/customers';
  }
  return '/merchant';
}

/**
 * v0.8.0 §5.2/§5.3/§5.4 — the invitee plane, one screen.
 *
 * Invariants this page owns:
 *  - the token comes from `useParams()` and nowhere else: no `sessionStorage`
 *    hand-off from `EntryRedirect`, no query string, no storage write (§5.3);
 *  - it never sits behind the merchant shell or the `activeTenant` redirect — a
 *    brand-new invitee has `tenants: []` (§5.2 step 3);
 *  - a failed preview renders **no** shop name, label, code list or expiry
 *    (§5.4 rules): every failure screen is shop-agnostic;
 *  - accept is never auto-retried (§5.4): only the side-effect-free preview is
 *    retryable, and the user is the one who retries it;
 *  - the raw token never reaches `console`, a rendered string, or an attribute
 *    other than the URL path. The server `detail` is diagnostics only and lives
 *    in `data-error-detail`, exactly as `AuthErrorState` does elsewhere.
 */
export default function InviteAcceptPage() {
  const navigate = useNavigate();
  const { token } = useParams<{ token: string }>();
  const { telegram, session, status, signInWithInitData, switchTenant } = useAuth();
  const initData = telegram.initDataRaw?.trim() ?? '';
  const autoSignInAttempts = useRef(0);
  // Set the moment the one cold-start attempt is fired, so the failure card below can tell
  // "we asked and it failed" apart from "we have not asked yet" — a ref alone is invisible to
  // the render pass, and `status` alone would flash the failure card while the attempt is in flight.
  const [signInAttempted, setSignInAttempted] = useState(false);

  // A cold, never-registered invitee: his first verified `initData` is his
  // registration (§5.2 step 3). `AuthProvider` normally does this at boot; the
  // page repeats it once because the route can be reached from a restore where
  // no session survived, and the guard makes a failed sign-in non-looping.
  useEffect(() => {
    if (session || !initData || autoSignInAttempts.current >= 1) {
      return;
    }
    autoSignInAttempts.current += 1;
    setSignInAttempted(true);
    void signInWithInitData(initData);
  }, [initData, session, signInWithInitData]);

  const previewQuery = useQuery({
    queryKey: ['v080-invitation-preview', token ?? ''],
    queryFn: async (): Promise<{
      shopName: string;
      label: string | null;
      permissions: string[];
      expiresAt: string;
      alreadyMember: boolean;
    }> => {
      const { data, error, response } = await apiClient.GET(
        '/api/v1/invitations/{token}/preview',
        { params: { path: { token: token ?? '' } } },
      );
      if (error || !data) {
        throw new InviteRequestFailure(
          extractProblemCode(error),
          response?.status ?? null,
          extractProblemMessage(error, '') || null,
        );
      }
      return data;
    },
    enabled: Boolean(token) && session !== null,
    retry: false,
    staleTime: 0,
    // Memory only, dropped when the page unmounts: the token is a capability and
    // is never persisted client-side (§5.1).
    gcTime: 0,
  });

  const acceptMutation = useMutation({
    mutationFn: async (): Promise<{
      tenantId: string;
      role: string;
      permissions: string[];
    }> => {
      const { data, error, response } = await apiClient.POST(
        '/api/v1/invitations/{token}/accept',
        { params: { path: { token: token ?? '' } } },
      );
      if (error || !data) {
        throw new InviteRequestFailure(
          extractProblemCode(error),
          response?.status ?? null,
          extractProblemMessage(error, '') || null,
        );
      }
      return data;
    },
    retry: false,
    onSuccess: async (accepted) => {
      // §5.5 — the membership is already committed server-side, so `tenantId` only
      // picks which shop to switch to; it is never treated as authority.
      const switched = await switchTenant(accepted.tenantId);
      const restored = switched ?? (initData ? await signInWithInitData(initData) : null);
      const active = restored?.activeTenant ?? null;
      void navigate(
        firstPermittedRoute(active?.role ?? accepted.role, active?.permissions ?? accepted.permissions),
        { replace: true },
      );
    },
  });

  if (!initData) {
    // Reuse the shipped TMA-required screen and copy (§5.4); no new state is written.
    return (
      <OpenInTelegramPage
        pathname={`/invite/${token ?? ''}`}
        onRecheck={() => previewQuery.refetch()}
      />
    );
  }

  const failure = acceptMutation.error ?? previewQuery.error;
  // §5.2 step 3 / §5.4 — a cold invitee whose single sign-in attempt failed has no session, so
  // the preview query stays disabled and `isPending` is true forever (TanStack keeps a disabled
  // query in `pending`). Rendering a skeleton there would be a silent dead end: no shop, no
  // reason, no action. The failed sign-in is the failure, so name it and reuse the card's own
  // "sign in again" path. `bootstrapping` is not this state — that one really is still loading.
  // Fail closed on every status that is not "still signing in": `unauthenticated` and
  // `reopen_required` both mean there is no session and nothing more will arrive on its own.
  const signInFailed = session === null && signInAttempted && status !== 'bootstrapping';
  const failureKind = failure ? classifyFailure(failure) : signInFailed ? 'authFailed' : null;

  async function handleRetry() {
    if (failureKind === 'authFailed' && initData) {
      await signInWithInitData(initData);
    }
    await previewQuery.refetch();
  }

  function handleGoToShop() {
    const shopName = previewQuery.data?.shopName?.trim().toLocaleLowerCase() ?? '';
    const membership = session?.tenants.find(
      (tenant) => tenant.name?.trim().toLocaleLowerCase() === shopName,
    );
    if (membership) {
      void switchTenant(membership.id).then(() => navigate('/merchant', { replace: true }));
      return;
    }
    // The preview resolves the shop by *name* only, and the `already_shop_member` branch
    // (§5.4) returns no 200 body to read a tenant from; if the rebuilt session somehow lacks
    // a match, the shell's own switcher is the safe destination — never a dead end.
    void navigate('/merchant', { replace: true });
  }

  return (
    <div className="mx-auto min-h-dvh max-w-md px-4 py-8">
      {failureKind ? (
        <FailureCard
          kind={failureKind}
          detail={failure ? failureDetail(failure) : null}
          onBack={() => navigate('/', { replace: true })}
          onRetry={handleRetry}
          onSignInAgain={handleRetry}
          onGoToShop={handleGoToShop}
        />
      ) : previewQuery.isPending ? (
        <LoadingState rows={2} />
      ) : previewQuery.data ? (
        <PreviewCard
          preview={previewQuery.data}
          accepting={acceptMutation.isPending}
          onAccept={() => acceptMutation.mutate()}
          onCancel={() => navigate('/', { replace: true })}
        />
      ) : null}
    </div>
  );
}

function PreviewCard({
  preview,
  accepting,
  onAccept,
  onCancel,
}: {
  preview: {
    shopName: string;
    label: string | null;
    permissions: string[];
    expiresAt: string;
  };
  accepting: boolean;
  onAccept: () => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const codes = preview.permissions.filter(isPermissionCode);
  const remaining = remainingUntil(preview.expiresAt, Date.now());
  const days = remaining === null ? null : Math.ceil(remaining / DAY_MS);
  const showExpiry = remaining !== null && remaining >= DAY_MS;

  return (
    <div className="space-y-4">
      <h1 className="text-page-title text-foreground">{t('staff.invite.title')}</h1>

      <Card className="p-4">
        <dl className="space-y-3.5">
          <div className="space-y-0.5">
            <dt className="text-label text-muted-foreground">{t('staff.invite.facts.shopName')}</dt>
            <dd className="text-body text-foreground">
              <bdi>{preview.shopName}</bdi>
            </dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-label text-muted-foreground">{t('staff.invite.facts.label')}</dt>
            <dd className="text-body text-foreground">
              <bdi>{preview.label?.trim() ? preview.label : t('staff.invite.labelFallback')}</bdi>
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-label text-muted-foreground">
              {t('staff.invite.facts.permissions')}
            </dt>
            <dd>
              <ul className="space-y-1.5">
                {codes.map((code) => (
                  <li key={code} className="text-body text-foreground">
                    {t(`staff.permissions.codes.${code}.label`)}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
          {showExpiry ? (
            <div className="space-y-0.5">
              <dt className="text-label text-muted-foreground">
                {t('staff.invite.facts.expiryLabel')}
              </dt>
              <dd className="text-body text-foreground tabular-nums">
                <bdi>
                  {t('staff.invite.facts.expiry', {
                    days: formatNumber(days, lang, { useGrouping: false }),
                  })}
                </bdi>
              </dd>
            </div>
          ) : null}
        </dl>
      </Card>

      <div className="space-y-2">
        <Button
          className="min-h-11 w-full"
          data-testid="invite-accept"
          onClick={onAccept}
          disabled={accepting}
        >
          {accepting ? t('staff.invite.accepting') : t('staff.invite.accept')}
        </Button>
        <Button
          className="min-h-11 w-full"
          variant="ghost"
          data-testid="invite-cancel"
          onClick={onCancel}
        >
          {t('staff.invite.cancel')}
        </Button>
      </div>
    </div>
  );
}

function FailureCard({
  kind,
  detail,
  onBack,
  onRetry,
  onSignInAgain,
  onGoToShop,
}: {
  kind: InviteFailureKind;
  detail: string | null;
  onBack: () => void;
  onRetry: () => void | Promise<void>;
  onSignInAgain: () => void | Promise<void>;
  onGoToShop: () => void;
}) {
  const { t } = useTranslation();

  return (
    <Card className="p-4" data-error-detail={detail ?? undefined}>
      <div className="space-y-3.5">
        <h1 className="text-section-title text-foreground">{t('staff.invite.title')}</h1>
        <p role="alert" className="text-body text-muted-foreground">
          {t(`staff.invite.states.${kind}`)}
        </p>
        <div className="flex flex-col gap-2">
          {kind === 'invalidOrExpired' || kind === 'ownInvitation' || kind === 'staffLimit' ? (
            <Button className="min-h-11" variant="outline" onClick={onBack}>
              {t('staff.invite.actions.back')}
            </Button>
          ) : null}
          {kind === 'alreadyMember' ? (
            <Button className="min-h-11" onClick={onGoToShop}>
              {t('staff.invite.actions.goToShop')}
            </Button>
          ) : null}
          {kind === 'rateLimited' || kind === 'network' ? (
            <Button className="min-h-11" variant="outline" onClick={() => void onRetry()}>
              {t('staff.invite.actions.retry')}
            </Button>
          ) : null}
          {kind === 'authFailed' ? (
            <Button className="min-h-11" variant="outline" onClick={() => void onSignInAgain()}>
              {t('staff.invite.actions.signInAgain')}
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
