import { Bell, Minus, Package, Plus, Send, Trash2 } from '@/shared/ui/icons';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '@/shared/lib/cn';
import { formatMoney, formatNumber, toNumber } from '@/shared/lib/format';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { StatusIcon } from '@/shared/ui/status-icon';
import { Button } from '@/shared/ui/button';
// The `storefront.webMode.*` copy lives in the v0.3.5-a bundle, not the shell.
import '@/shared/lib/i18n-v035a';
// v0.6.0 wishlist/back-in-stock copy — lazy bundle, same chunk as the card.
import '@/shared/lib/i18n-v060';
// v0.7.0 variant copy («از X تومان» / "from X") — lazy bundle, same chunk.
import '@/shared/lib/i18n-v070-variants';
import { FavoriteHeart } from './FavoriteHeart';

/**
 * Storefront product card — DESIGN_SPEC §6.8 (Saleor minimalism), the visual
 * contract of `templates/product-card.ref.tsx`.
 *
 * Structure, top → bottom: media tile (`aspect-square` on the neutral `bg-muted`
 * mat, image `object-cover` so storefront artwork runs edge to edge — DESIGN_SPEC
 * §6.8 wave-2 amendment) with an optional corner stock chip → info footer
 * (`p-3`, 2-line title, price, full-width action slot).
 *
 * Wave 10 B-1 — the corner chip is *exception-only*: a normal product carries no
 * «موجود» pill at all (the green state was noise on every card). Only an
 * out-of-stock product (`destructive`) or a low-stock one (`warning`, driven by
 * the shop's own `lowStockThreshold`, with `storefront.onlyNLeft` when the shop
 * opted into exact counts and `storefront.limitedStock` otherwise) paints one.
 *
 * Layering inside the card (`isolate` scopes the whole scale, DESIGN_SPEC §5):
 *  1. media + `<img>` + stock chip are `pointer-events-none`, so the tile can
 *     never swallow the tap regardless of paint order;
 *  2. the stretched `<Link className="absolute inset-0 z-10">` is the single hit
 *     target for "open product", and it sits above the media. It is
 *     `pointer-events-none` only when the card itself is `disabled`; a sold-out
 *     product stays fully openable (the PDP explains availability), and only its
 *     add-to-cart control is disabled;
 *  3. the action slot is `relative z-20`, so quick-add / the quantity stepper win
 *     over the link and never navigate.
 *
 * The action slot has a fixed `h-11` and every control fills its width, so
 * morphing quick-add (`+ افزودن به سبد`) into the `+ / qty / −|trash` stepper —
 * or into the disabled «ناموجود» button — never shifts the price or the grid row.
 *
 * Price stays `text-foreground`: brand blue is reserved for Tier-1 moments
 * (DESIGN_SPEC §1) and the price is not one of them.
 *
 * Wave 9 §2 — when `compareAtPrice` is a number above `price`, the footer shows
 * the struck previous price, the final price and a subtle percent pill. Both
 * money runs are `<bdi>`-isolated (no `dir="ltr"` on a money string: the fa unit
 * is appended after the digits and must keep that logical order inside RTL).
 */
/**
 * Card contract — unchanged from Wave 9; only the action slot's width moved.
 * Wave 10 B-1's fixed threshold became a per-shop prop in v0.3.0-a1 (item 4).
 */
export interface ProductCardV2Props {
  product: {
    id: string;
    name: string;
    price: number | string;
    /** Pre-discount price; renders only when it is strictly above `price`. */
    compareAtPrice?: number | null;
    currency: string;
    imageUrl?: string | null;
    stock: number;
    isActive?: boolean;
    /**
     * v0.7.0 §2.4 — a product sold in variants. `price`/`stock` are then the
     * server-computed effective values (`MIN(price)` over active variants, summed
     * stock), so the card never recomputes them; it only changes the wording and the
     * action, which becomes "open the product and pick an option".
     */
    hasVariants?: boolean | null;
    /** `0` = every variant is inactive → the card reads as out of stock. */
    activeVariantCount?: number | string | null;
  };
  /** Resolved product route, e.g. `/s/${shopSlug}/products/${product.id}`. */
  productHref: string;
  /** `'fa' | 'en'` — passed to `formatMoney` so digits follow the UI language. */
  language: string;
  quantityInCart: number;
  /** D-W2-2: the shop's `showStockCount` — opt-in exact quantity on the badge. */
  showStockCount: boolean;
  /** Item 4: shop-wide low-stock threshold; `0` disables the low-stock chip. */
  lowStockThreshold: number;
  onAdd: () => void;
  onIncrement: () => void;
  onDecrement: () => void;
  disabled?: boolean;
  /**
   * ADR-0015 §4 (web mode): when defined, the action slot stops being a cart
   * control and becomes the shop's Telegram deep link built by
   * `app/tma-entry.ts`. `undefined` = inside Telegram → today's quick-add;
   * `null` = web mode whose `/public/config` has not answered yet → the same
   * label rendered inert, so the visitor still learns where the buy action lives.
   */
  orderHref?: string | null;
  /**
   * v0.6.0 §1 — the wishlist heart over the photo's end-top corner. `undefined`
   * = no heart (signed-out browser, or a surface that has no shop context); the
   * caller owns the optimistic write, the card owns only the gesture.
   */
  favorite?: { active: boolean; onToggle: () => void };
  /**
   * v0.6.0 §1 — the compact «خبرم کن موجود شد» bell for a sold-out tile. Only
   * the icon fits next to the disabled buy button; the PDP carries the full
   * label. Hidden (undefined) in public web mode.
   */
  notify?: { active: boolean; onToggle: () => void };
}

export function ProductCardV2({
  product,
  productHref,
  language,
  quantityInCart,
  showStockCount,
  lowStockThreshold,
  onAdd,
  onIncrement,
  onDecrement,
  disabled = false,
  orderHref,
  favorite,
  notify,
}: ProductCardV2Props) {
  const { t } = useTranslation();

  const stock = Math.max(0, Math.trunc(toNumber(product.stock, 0)));
  /**
   * v0.7.0 §2.4 — a variant product is sold out when the server says no variant is
   * active, even though the (summed) effective `stock` still reads above zero for a
   * deactivated-but-stocked set. Both conditions collapse into one `outOfStock` so
   * every downstream branch (chip, action slot, stepper) stays untouched.
   */
  const hasVariants = product.hasVariants === true;
  const activeVariantCount = toNumber(product.activeVariantCount, Number.NaN);
  const variantsSoldOut =
    hasVariants && Number.isFinite(activeVariantCount) && activeVariantCount <= 0;
  const outOfStock = stock <= 0 || variantsSoldOut;
  const quantity = Math.max(0, Math.trunc(quantityInCart));
  const inCart = quantity > 0;
  const atMax = quantity >= stock;
  const inactive = disabled || outOfStock;

  const price = toNumber(product.price);
  const compareAtPrice = product.compareAtPrice ?? null;
  const hasDiscount =
    typeof compareAtPrice === 'number' &&
    Number.isFinite(compareAtPrice) &&
    compareAtPrice > price;
  const discountPercent = hasDiscount
    ? Math.round(((compareAtPrice - price) / compareAtPrice) * 100)
    : 0;
  const availabilityLabel = outOfStock
    ? t('storefront.outOfStock')
    : showStockCount
      ? t('storefront.onlyNLeft', { count: formatNumber(stock, language) })
      : t('storefront.limitedStock');
  /**
   * Wave 10 B-1 — the chip is exception-only. A normal product renders none, so a
   * grid no longer carries a green «موجود» on every tile. Item 4 (v0.3.0-a1):
   * the shop's threshold drives it, and `0` disables the low-stock chip entirely.
   */
  const threshold = Math.max(0, Math.trunc(toNumber(lowStockThreshold, 0)));
  const lowStock = !outOfStock && threshold > 0 && stock <= threshold;
  const showStockChip = outOfStock || lowStock;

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
        'isolate relative flex h-full min-w-0 flex-col overflow-hidden rounded-card border border-border bg-card text-foreground',
        disabled && 'opacity-60',
      )}
    >
      {/* Stretched link: above the media (`z-10`), below the action slot (`z-20`). */}
      <Link
        to={productHref}
        aria-label={product.name}
        className={cn('absolute inset-0 z-10 rounded-card', disabled && 'pointer-events-none')}
      />

      {/* Media tile — decorative only, never the hit target. */}
      <div className="pointer-events-none relative aspect-square w-full overflow-hidden bg-muted">
        {product.imageUrl ? (
          <img
            src={product.imageUrl}
            alt={product.name}
            loading="lazy"
            decoding="async"
            className="pointer-events-none size-full object-cover"
          />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-1.5 text-muted-foreground">
            <Package className="size-6" strokeWidth={1.75} aria-hidden="true" />
            <span className="text-caption">{t('storefront.noImagePlaceholder')}</span>
          </div>
        )}

        {showStockChip ? (
          <span
            className="pointer-events-none absolute start-2 top-2 z-10 inline-flex max-w-[calc(100%-3.75rem)]"
            data-testid="product-stock-badge"
          >
            <Badge variant={outOfStock ? 'destructive' : 'warning'} className="min-w-0 max-w-full whitespace-nowrap">
              <StatusIcon statusKey={outOfStock ? 'stock.out_of_stock' : 'stock.low'} />
              {/* `min-w-0` lets the truncate actually engage inside the flex Badge. */}
              <span className="truncate tabular-nums min-w-0">{availabilityLabel}</span>
            </Badge>
          </span>
        ) : null}
      </div>

      {/* v0.6.0 §1 — heart on the photo's end-top corner, opposite the stock chip.
          `z-30` beats the stretched link (`z-10`); the control re-enables its own
          pointer events, so the rest of the tile still opens the product. */}
      {favorite ? (
        <span className="absolute end-2 top-2 z-30">
          <FavoriteHeart
            pressed={favorite.active}
            label={`${favorite.active ? t('storefront.wishlist.remove') : t('storefront.wishlist.add')} ${product.name}`}
            onToggle={favorite.onToggle}
          />
        </span>
      ) : null}

      {/* Info footer. `mt-auto` on the price keeps prices aligned across a row. */}
      <div className="flex flex-1 flex-col gap-1.5 p-3">
        <h3 className="line-clamp-2 text-card-title text-foreground">{product.name}</h3>

        <div className="mt-auto space-y-0.5">
          {hasDiscount ? (
            <p className="text-caption tabular-nums text-muted-foreground line-through">
              <span className="sr-only">{t('storefront.previousPrice')}: </span>
              <bdi>{formatMoney(compareAtPrice, product.currency, language)}</bdi>
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p>
              <bdi className="text-body font-bold tabular-nums text-foreground">
                {hasVariants
                  ? t('storefront.variantFrom', {
                      price: formatMoney(price, product.currency, language),
                    })
                  : formatMoney(price, product.currency, language)}
              </bdi>
            </p>
            {hasDiscount ? (
              <Badge variant="destructive" className="shrink-0 whitespace-nowrap tabular-nums">
                {t('storefront.discountBadge', {
                  percent: formatNumber(discountPercent, language),
                })}
              </Badge>
            ) : null}
          </div>
        </div>

        {/* Action slot (z-20 beats the stretched link): a full-width quick-add that
            morphs into a full-width stepper. qty 1 ends in a trash (remove) control,
            qty >= 2 ends in `−`; a sold-out card keeps the same height so a row of
            cards stays aligned. */}
        <div className="relative z-20 flex min-h-11 min-w-11 items-center">
          {orderHref !== undefined ? (
            // ADR-0015 §4 — web mode: the buy action leaves the browser.
            orderHref ? (
              <Button asChild className="w-full shrink-0">
                <a
                  href={orderHref}
                  rel="noopener noreferrer"
                  aria-label={`${t('storefront.webMode.orderInTelegram')} ${product.name}`}
                >
                  <Send className="size-4 shrink-0" aria-hidden="true" />
                  <span>{t('storefront.webMode.orderInTelegram')}</span>
                </a>
              </Button>
            ) : (
              <Button
                type="button"
                variant="secondary"
                className="w-full shrink-0"
                disabled
                aria-label={`${t('storefront.webMode.orderInTelegram')} ${product.name}`}
              >
                <Send className="size-4 shrink-0" aria-hidden="true" />
                <span>{t('storefront.webMode.orderInTelegram')}</span>
              </Button>
            )
          ) : outOfStock ? (
            <div className="flex min-h-11 w-full min-w-0 items-center gap-1.5">
              {/* `flex-1 min-w-0`, never `w-full shrink-0`: beside the notify bell
                  a full-width shrink-proof button pushes the bell ~50px past the
                  card edge, where the article's `overflow-hidden` clips it into a
                  stray fragment (the out-of-stock card clipping defect). */}
              {/* ui-light §3.1 — the disabled label must stay one line beside the
                  44 px bell inside a 2-col card (141 px of content at 375 px, 134 px
                  at 360 px): `text-caption` (12 px, the contract's floor) plus `px-2`
                  leaves ~7 px of slack for the English «Out of stock», and
                  `whitespace-nowrap` pins the row to 44 px so the neighbour bell no
                  longer reports a 22.19 px heightDelta. */}
              <Button
                type="button"
                variant="secondary"
                className="min-w-0 flex-1 whitespace-nowrap px-2 text-caption"
                disabled
                aria-label={`${t('storefront.outOfStockButton')} ${product.name}`}
              >
                <span>{t('storefront.outOfStockButton')}</span>
              </Button>
              {/* v0.6.0 §1 — compact «خبرم کن موجود شد»: icon only next to the
                  disabled buy button, full label on the PDP. Public web passes no
                  `notify`, so the bell never appears outside Telegram. */}
              {notify ? (
                <Button
                  type="button"
                  size="icon"
                  variant={notify.active ? 'secondary' : 'outline'}
                  aria-pressed={notify.active}
                  aria-label={`${notify.active ? t('storefront.backInStock.waiting') : t('storefront.backInStock.cta')} ${product.name}`}
                  onClick={notify.onToggle}
                  className="shrink-0"
                >
                  <Bell
                    className="size-4"
                    fill={notify.active ? 'currentColor' : 'none'}
                    aria-hidden="true"
                  />
                </Button>
              ) : null}
            </div>
          ) : hasVariants ? (
            /* v0.7.0 §2.4 — a variant product cannot be quick-added: the shopper has to
               pick an option first, so the action slot opens the PDP instead of mutating
               the cart. Same `h-11` slot, so the grid row does not shift. */
            <Button asChild className="w-full shrink-0">
              <Link
                to={productHref}
                aria-label={`${t('storefront.variantChooseAction')} ${product.name}`}
              >
                <span>{t('storefront.variantChooseAction')}</span>
              </Link>
            </Button>
          ) : !inCart ? (
            <Button
              type="button"
              className="w-full shrink-0"
              onClick={handleAdd}
              disabled={inactive}
              aria-label={`${t('storefront.addToCart')} ${product.name}`}
            >
              <Plus className="size-4 shrink-0" aria-hidden="true" />
              <span>{t('storefront.addToCart')}</span>
            </Button>
          ) : (
            <div className="flex h-11 w-full flex-row items-center justify-between rounded-control bg-muted">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={handleIncrement}
                disabled={atMax || inactive}
                aria-label={`${t('storefront.increaseQty')} ${product.name}`}
                className="shrink-0"
              >
                <Plus className="size-4" aria-hidden="true" />
              </Button>
              <span
                aria-live="polite"
                className="min-w-6 text-center text-body font-bold tabular-nums text-foreground"
              >
                {formatNumber(quantity, language)}
              </span>
              {quantity === 1 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleDecrement}
                  aria-label={`${t('storefront.removeItem')} ${product.name}`}
                  className="shrink-0 text-destructive"
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleDecrement}
                  aria-label={`${t('storefront.decreaseQty')} ${product.name}`}
                  className="shrink-0"
                >
                  <Minus className="size-4" aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
