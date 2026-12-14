import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { getDigitalConfig } from '@/shared/api/digital';
import { Badge } from '@/shared/ui/badge';
import { KeyRound, ShieldAlert } from '@/shared/ui/icons';
import '@/shared/lib/i18n-v060';

/**
 * The product-card hint for digital delivery.
 *
 * `ProductDto` (the merchant list) carries no digital fields — B2 deliberately kept
 * `DigitalDeliveryConfigDto` behind its own route — so the badge asks that route for
 * this one product. The query is cached for five minutes and keyed per product, so
 * paging back to a page costs nothing; the badge simply stays absent until the
 * answer arrives rather than flashing a wrong state.
 *
 * §5.1 makes this safe: the config carries counts and a delivery type, never a code
 * value, so a count-only badge cannot leak inventory.
 */
export function DigitalProductBadges({
  tenantKey,
  productId,
}: {
  tenantKey: string;
  productId: string;
}) {
  const { t } = useTranslation();

  const configQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'digital-config', productId],
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      const response = await getDigitalConfig(productId);
      if (response.error || !response.data) {
        throw response.error ?? new Error('digital config failed');
      }
      return response.data;
    },
  });

  const config = configQuery.data;
  if (!config?.enabled) {
    return null;
  }

  const emptyPool = config.deliveryType === 'CodePool' && config.freeCodeCount === 0;

  return (
    <span className="flex items-center gap-1" data-testid="digital-product-badges">
      <Badge variant="info" className="whitespace-nowrap">
        <KeyRound className="me-1 size-3" strokeWidth={1.75} aria-hidden="true" />
        {t('merchant.digital.cardBadge')}
      </Badge>
      {emptyPool ? (
        <Badge
          variant="warning"
          className="whitespace-nowrap"
          title={t('merchant.digital.cardNoCodesHint')}
        >
          <ShieldAlert className="me-1 size-3" strokeWidth={1.75} aria-hidden="true" />
          {t('merchant.digital.cardNoCodes')}
        </Badge>
      ) : null}
    </span>
  );
}
