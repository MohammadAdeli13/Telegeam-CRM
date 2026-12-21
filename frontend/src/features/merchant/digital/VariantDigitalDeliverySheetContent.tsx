import { DigitalDeliverySection } from '@/features/merchant/digital/DigitalDeliverySection';
import '@/shared/lib/i18n-v090-axis1';
import { useTranslation } from 'react-i18next';
import { BottomSheet } from '@/shared/ui/bottom-sheet';

export default function VariantDigitalDeliverySheetContent({
  tenantKey,
  productId,
  variantId,
  onClose,
}: {
  tenantKey: string;
  productId: string;
  variantId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <BottomSheet
      open
      onClose={onClose}
      title={t('variants.digitalManage')}
      description={t('variants.digitalSheetDescription')}
      size="tall"
    >
      <div className="overflow-y-auto px-4 pb-4">
        <DigitalDeliverySection tenantKey={tenantKey} productId={productId} variantId={variantId} />
      </div>
    </BottomSheet>
  );
}
