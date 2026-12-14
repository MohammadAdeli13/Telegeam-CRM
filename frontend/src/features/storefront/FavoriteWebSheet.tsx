import { useTranslation } from 'react-i18next';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import '@/shared/lib/i18n-v060';

/**
 * Public web: the heart cannot write to an account that does not exist in the
 * browser, so it explains the boundary and hands over the deep link the shell
 * already resolved from `/public/config` — no extra request, no invented URL.
 *
 * Separate module from `wishlist.ts` so the hook layer stays component-free.
 */
export function FavoriteWebSheet({
  open,
  onClose,
  href,
}: {
  open: boolean;
  onClose: () => void;
  href: string | null;
}) {
  const { t } = useTranslation();
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t('storefront.wishlist.webTitle')}
      description={t('storefront.wishlist.webBody')}
    >
      {href ? (
        <Button asChild className="w-full">
          <a href={href} rel="noopener noreferrer">
            {t('storefront.wishlist.webCta')}
          </a>
        </Button>
      ) : (
        <Button type="button" variant="secondary" className="w-full" disabled>
          {t('storefront.wishlist.webCta')}
        </Button>
      )}
    </ModalDialog>
  );
}
