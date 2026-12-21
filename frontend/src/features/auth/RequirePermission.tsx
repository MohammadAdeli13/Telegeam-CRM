import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { usePermissions, type PermissionCode } from './permissions';

/**
 * v0.8.0 §7.2 last row + §1069 — the direct-URL fallback for a `MerchantStaff`
 * who types a route whose code he does not hold.
 *
 * Three behaviours are rejected on purpose (contract §1069): a **redirect**,
 * because the target is computed from the same permission set and can itself be
 * forbidden (a loop) and because it destroys the URL the user typed; a **blank**
 * screen, because it is indistinguishable from a crash; and a **404**, because
 * the route exists (the API makes the same argument for 403 over 404, §4.4).
 *
 * So this renders an in-shell panel — title, one-line reason, one button to the
 * first tab every membership may open (the dashboard, which carries no code) —
 * and the shell, the shop switcher and the tab bar stay on screen.
 *
 * It **fails closed**: `permissions === undefined` denies and never allows, and
 * `Role === 'MerchantOwner'` passes through before the array is consulted (§2.4
 * step 3). Both rules live in `usePermissions()`; this wrapper adds no policy of
 * its own, so the client has exactly one gate to audit.
 */
export function RequirePermission({
  code,
  children,
}: {
  code: PermissionCode;
  children: ReactNode;
}) {
  const { isAccessExpired, can } = usePermissions();
  const { t } = useTranslation();
  const headingId = useId();

  if (!isAccessExpired && can(code)) {
    return <>{children}</>;
  }

  const message = isAccessExpired ? t('errors.staff_access_expired') : t('merchant.noAccess.reason');

  return (
    <Card className="p-4">
      <section aria-labelledby={headingId} className="space-y-3.5">
        <div className="space-y-1">
          <h2 id={headingId} className="text-section-title text-foreground">
            {t('merchant.noAccess.title')}
          </h2>
          <p className="text-body text-muted-foreground">{message}</p>
        </div>
        <Button asChild variant="outline">
          <Link to="/merchant">{t('merchant.nav.dashboard')}</Link>
        </Button>
      </section>
    </Card>
  );
}
