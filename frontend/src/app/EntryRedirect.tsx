import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { parseStartParam } from '@/shared/lib/telegram';
import { LoadingState } from '@/shared/ui/state-views';

export function EntryRedirect() {
  const navigate = useNavigate();
  const { status, session, telegram } = useAuth();

  useEffect(() => {
    const target = parseStartParam(telegram.startParam);

    // v0.8.0 §5.3 — an invitation link is routed before every merchant and
    // session branch, and without waiting for `status === 'bootstrapping'`: a
    // brand-new invitee has `tenants: []` and no `activeTenant`, so any later
    // check would divert him to `/auth` or `/onboarding` and lose the invite.
    if (target.kind === 'invitation') {
      void navigate(`/invite/${target.token}`, { replace: true });
      return;
    }

    // Deep links navigate on the start param alone so a customer never flashes
    // the merchant shell (ADR-0003 §3.2).
    if (target.kind === 'storefront') {
      void navigate(`/s/${target.slug}`, { replace: true });
      return;
    }
    if (target.kind === 'product') {
      void navigate(`/s/${target.slug}/products/${target.productToken}`, { replace: true });
      return;
    }

    if (status === 'bootstrapping') {
      return;
    }

    if (status === 'authenticated' && session) {
      if (session.activeTenant) {
        void navigate('/merchant', { replace: true });
      } else if (session.tenants.length === 0) {
        void navigate('/onboarding', { replace: true });
      } else {
        void navigate('/auth', { replace: true });
      }
      return;
    }

    void navigate('/auth', { replace: true });
  }, [navigate, session, status, telegram.startParam]);

  return (
    <div className="mx-auto max-w-lg px-4 py-8">
      <LoadingState rows={2} />
    </div>
  );
}
