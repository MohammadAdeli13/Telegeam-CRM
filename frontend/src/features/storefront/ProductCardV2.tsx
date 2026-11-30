import { Minus, Package, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '@/shared/lib/cn';
import { formatMoney, formatNumber, toNumber } from '@/shared/lib/format';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';

/**
 * ADR-0004 §3.3.7 — two-column mobile catalogue card (4:5 image, stock badge,
 * Persian price, `+` that morphs into a `- / count / +` stepper).
 *
 * The whole card is one `<Link>`: an invisible overlay link covers the card body
 * (a stretched link) so there is no `div onClick` and no nested interactive element —
 * the quick-add and the stepper are siblings painted above it with `relative z-10`.
 * The action slot has a fixed height, so morphing the button into the stepper never
 * shifts the layout vertically.
 *
 * Deviation from the ADR prop list: `productHref` is an extra required prop. The ADR
 * contract has no route/slug prop and this component must not compose URLs itself
 * (the route shape belongs to the page), so the caller passes the resolved href.
 */
export interface ProductCardV2Props {
  product: {
    id: string;
    name: string;
    price: number | string;
    currency: string;
    imageUrl?: string | null;
    stock: number;
    isActive?: boolean;
  };
  /** Resolved product route, e.g. `/s/${shopSlug}/products/${product.id}`. */
  productHref: string;
  /** `'fa' | 'en'` — passed to `formatMoney` so digits follow the UI language. */
  language: string;
  quantityInCart: number;
  onAdd: () => void;
  onIncrement: () => void;
  onDecrement: () => void;
  disabled?: boolean;
}

export function ProductCardV2({
  product,
  productHref,
  language,
  quantityInCart,
  onAdd,
  onIncrement,
  onDecrement,
  disabled = false,
}: ProductCardV2Props) {
  const { t } = useTranslation();

  const stock = Math.max(0, Math.trunc(toNumber(product.stock, 0)));
  const outOfStock = stock <= 0;
  const quantity = Math.max(0, Math.trunc(quantityInCart));
  const inCart = quantity > 0;
  const atMax = quantity >= stock;
  const inactive = disabled || outOfStock;

  const handleAdd = () => {
    triggerHaptic('light');
    onAdd();
  };

  const handleIncrement = () => {
    triggerHaptic('light');
    onIncrement();
  };

  const handleDecrement = () => {
    triggerHaptic('light');
    onDecrement();
  };

  return (
    <article
      aria-disabled={disabled || undefined}
      className={cn(
        'relative flex h-full flex-col overflow-hidden rounded-xl border border-border bg-surface text-foreground shadow-xs',
        disabled && 'opacity-60',
      )}
    >
      <Link
        to={productHref}
        aria-label={product.name}
        className={cn(
          'absolute inset-0 z-0 rounded-xl',
          disabled && 'pointer-events-none',
        )}
      />

      <div className="relative aspect-[4/5] w-full overflow-hidden bg-surface-elevated">
        {product.imageUrl ? (
          <img
            src={product.imageUrl}
            alt={product.name}
            loading="lazy"
            className="size-full object-cover transition-transform duration-200 ease-out"
          />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-1.5 bg-surface-elevated text-muted-foreground">
            <Package className="size-7 opacity-60" aria-hidden="true" />
            <span className="type-caption opacity-70">{t('storefront.noImagePlaceholder')}</span>
          </div>
        )}

        <Badge
          variant={outOfStock ? 'destructive' : 'success'}
          className="absolute start-2 top-2 z-10 shadow-xs"
        >
          {outOfStock
            ? t('storefront.outOfStock')
            : t('storefront.inStock', { count: formatNumber(stock, language) })}
        </Badge>
      </div>

      <div className="flex flex-1 flex-col gap-1 p-3">
        <h3 className="line-clamp-2 min-h-10 text-sm leading-5 font-semibold text-foreground">
          {product.name}
        </h3>

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="tabular-nums text-sm font-bold text-primary">
            {formatMoney(product.price, product.currency, language)}
          </p>

          {/* Fixed-height action slot: quick-add (44×44) or the stepper, no vertical shift. */}
          <div className="relative z-10 flex h-11 min-w-11 shrink-0 items-center justify-end">
            {outOfStock ? (
              <Button
                type="button"
                variant="secondary"
                size="icon"
                disabled
                aria-label={`${t('storefront.addToCart')} ${product.name}`}
              >
                <Plus className="size-4" aria-hidden="true" />
              </Button>
            ) : inCart ? (
              <div className="flex items-center gap-0.5 rounded-full border border-border-strong bg-surface p-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleDecrement}
                  aria-label={`${t('storefront.decreaseQty')} ${product.name}`}
                >
                  <Minus className="size-4" aria-hidden="true" />
                </Button>
                <span
                  aria-live="polite"
                  className="tabular-nums min-w-6 text-center text-sm font-bold text-foreground"
                >
                  {formatNumber(quantity, language)}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleIncrement}
                  disabled={atMax || inactive}
                  aria-label={`${t('storefront.increaseQty')} ${product.name}`}
                >
                  <Plus className="size-4" aria-hidden="true" />
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                size="icon"
                onClick={handleAdd}
                disabled={inactive}
                aria-label={`${t('storefront.addToCart')} ${product.name}`}
              >
                <Plus className="size-4" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
