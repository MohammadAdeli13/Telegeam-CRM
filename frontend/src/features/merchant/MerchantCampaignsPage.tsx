// v0.6.0 F2b copy rides the lazy `i18n-v060` bundle (ADR-0019 §11.1); nothing in
// this page is imported by `main.tsx`, `App.tsx` or a layout, so the entry chunk
// delta is zero and `router.tsx` still loads it with `React.lazy`.
import '@/shared/lib/i18n-v060';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import { pushTelegramBackButton } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ArrowLeft, ArrowRight } from '@/shared/ui/icons';
import { SegmentedControl } from '@/shared/ui/segmented-control';
import { CampaignComposer } from './campaigns/CampaignComposer';
import { CampaignHistoryTab } from './campaigns/CampaignHistoryTab';

type CampaignsView = 'compose' | 'history';

/**
 * v0.6.0 F2b — «پیام‌رسانی به مشتریان» (`/merchant/campaigns`, lazy).
 *
 * Opened from a button on the customers page, never from the bottom nav: the
 * merchant shell keeps its five tabs (§11.1). The page owns the two views and the
 * tenant scope; each view owns its own queries, so switching tabs does not refetch
 * the other one.
 */
export function MerchantCampaignsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { session } = useAuth();
  const lang = normalizeLanguage(i18n.language);
  /** Same convention as the discounts page: the arrow points «back». */
  const BackIcon = getDirection(lang) === 'rtl' ? ArrowRight : ArrowLeft;

  const shop = session?.activeTenant;
  const tenantKey = shop?.id ?? 'none';
  const shopName = shop?.name ?? '';

  const [view, setView] = useState<CampaignsView>('compose');
  // Bumping the key remounts the composer after a successful send, which clears the
  // draft and mints a fresh `Idempotency-Key` (see `CampaignComposer`).
  const [composerKey, setComposerKey] = useState(0);

  useEffect(() => pushTelegramBackButton(() => navigate(-1)), [navigate]);

  return (
    <div className="space-y-4">
      <header className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-page-title text-foreground">{t('merchant.campaigns.title')}</h1>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 shrink-0 px-2"
            aria-label={t('merchant.campaigns.backToCustomers')}
            onClick={() => navigate('/merchant/customers')}
          >
            <BackIcon className="size-4 shrink-0" aria-hidden="true" />
            <span>{t('merchant.campaigns.backToCustomers')}</span>
          </Button>
        </div>
        <p className="text-caption text-muted-foreground">{t('merchant.campaigns.subtitle')}</p>
      </header>

      <SegmentedControl
        value={view}
        onChange={setView}
        ariaLabel={t('merchant.campaigns.title')}
        options={[
          { value: 'compose', label: t('merchant.campaigns.tabCompose') },
          { value: 'history', label: t('merchant.campaigns.tabHistory') },
        ]}
      />

      {view === 'compose' ? (
        <CampaignComposer
          key={composerKey}
          tenantKey={tenantKey}
          shopName={shopName}
          onCreated={() => {
            setComposerKey((value) => value + 1);
            setView('history');
          }}
        />
      ) : (
        <CampaignHistoryTab tenantKey={tenantKey} />
      )}
    </div>
  );
}
