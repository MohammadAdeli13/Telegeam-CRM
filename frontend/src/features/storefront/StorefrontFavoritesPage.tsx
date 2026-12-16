import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { toNumber } from '@/shared/lib/format';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { Heart, Store, Trash2 } from '@/shared/ui/icons';
import { SegmentedControl } from '@/shared/ui/segmented-control';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';
import { ProductCardV2 } from './ProductCardV2';
import { useStorefrontCart } from './cart-context';
import type { StorefrontWebContext } from './StorefrontLayout';
import { useBackInStock, useFavoriteProductList, useFavoriteShops } from './wishlist';
import '@/shared/lib/i18n-v060';

type StorefrontShop = components['schemas']['StorefrontShopDto'];
type FavoriteSegment = 'products' | 'shops';

/**
 * `/s/:shopSlug/favorites` — v0.6.0 §1.
 *
 * Two segments over *two different* resources, which is why they are separate
 * queries rather than one list with a filter: «محصولات این فروشگاه» is route 1
 * (shop-scoped, `productIds` also hydrates every heart) and «فروشگاههای محبوب من»
 * is route 8 (user-scoped, the only place a shop logo appears).
 *
 * The page is reachable only from the Saved tab, which exists only in Telegram;
 * a direct link from a browser lands on the explanatory empty state and issues
 * zero authenticated requests, because both hooks are disabled there.
 *
 * Layout is the catalogue's 2-column grid at the phone widths the tab bar
 * targets, and the card owns its own quick-add / stepper / notify affordances —
 * this page never re-implements a buy action.
 */
export function StorefrontFavoritesPage() {
  const { t, i18n } = useTranslation();
  const shop = useOutletContext<StorefrontShop & StorefrontWebContext>();
  const { session } = useAuth();
  const { addItem, setQuantity, getQuantity } = useStorefrontCart();
  const [segment, setSegment] = useState<FavoriteSegment>('products');

  const enabled = Boolean(session) && shop.wishlistEnabled === true && !shop.webMode;
  const lang = normalizeLanguage(i18n.language);
  const titleOf = (product: { name: string; nameEn?: string | null }) =>
    lang === 'en' && product.nameEn ? product.nameEn : product.name;

  const products = useFavoriteProductList(shop.slug, enabled);
  const favoriteShops = useFavoriteShops(enabled);
  const backInStock = useBackInStock(shop.slug, enabled);

  const backToShop = (
    <Button asChild variant="secondary">
      <Link to={`/s/${shop.slug}`}>{t('storefront.favorites.backToShop')}</Link>
    </Button>
  );

  if (!enabled) {
    return (
      <div className="space-y-4">
        <h1 className="text-section-title text-foreground">{t('storefront.favorites.title')}</h1>
        <EmptyState
          title={t('storefront.wishlist.webTitle')}
          description={t('storefront.wishlist.webBody')}
          icon={<Heart className="size-6" strokeWidth={1.75} aria-hidden="true" />}
          action={backToShop}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-section-title text-foreground">{t('storefront.favorites.title')}</h1>

      <SegmentedControl<FavoriteSegment>
        value={segment}
        onChange={setSegment}
        ariaLabel={t('storefront.favorites.segmentsLabel')}
        options={[
          { value: 'products', label: t('storefront.favorites.productsTab') },
          { value: 'shops', label: t('storefront.favorites.shopsTab') },
        ]}
      />

      {products.failure ? (
        <p role="status" aria-live="polite" className="text-caption text-destructive">
          {t('storefront.wishlist.failed')}
        </p>
      ) : null}
      {favoriteShops.failure ? (
        <p role="status" aria-live="polite" className="text-caption text-destructive">
          {t('storefront.shopSave.failed')}
        </p>
      ) : null}

      {segment === 'products' ? (
        products.isLoading ? (
          <LoadingState rows={4} />
        ) : products.isError ? (
          <ErrorState
            message={t('storefront.favorites.loadFailed')}
            onRetry={() => void products.refetch()}
          />
        ) : products.items.length === 0 ? (
          <EmptyState
            title={t('storefront.favorites.emptyProductsTitle')}
            description={t('storefront.favorites.emptyProductsBody')}
            icon={<Heart className="size-6" strokeWidth={1.75} aria-hidden="true" />}
            action={backToShop}
          />
        ) : (
          <ul className="grid grid-cols-2 gap-3">
            {products.items.map((product) => {
              const stock = toNumber(product.stock);
              const price = toNumber(product.price);
              const imageUrl = product.primaryImageUrl ?? null;
              const compareAtPrice =
                product.compareAtPrice == null ? null : toNumber(product.compareAtPrice);
              const quantity = getQuantity(product.id);
              const title = titleOf(product);
              return (
                <li key={product.id} className="min-w-0">
                  <ProductCardV2
                    product={{
                      id: product.id,
                      name: title,
                      price,
                      compareAtPrice,
                      currency: shop.currency,
                      imageUrl,
                      stock,
                      hasVariants: product.hasVariants,
                      activeVariantCount: product.activeVariantCount,
                    }}
                    productHref={`/s/${shop.slug}/products/${product.id}`}
                    language={lang}
                    quantityInCart={quantity}
                    showStockCount={shop.showStockCount}
                    lowStockThreshold={toNumber(shop.lowStockThreshold, 0)}
                    onAdd={() => {
                      addItem({
                        productId: product.id,
                        name: product.name,
                        nameEn: product.nameEn ?? null,
                        unitPrice: price,
                        stock,
                        imageUrl,
                      });
                    }}
                    onIncrement={() => setQuantity(product.id, quantity + 1)}
                    onDecrement={() => setQuantity(product.id, quantity - 1)}
                    favorite={{
                      active: true,
                      onToggle: () => products.remove(product.id),
                    }}
                    notify={
                      stock <= 0
                        ? {
                            active: backInStock.isWaiting(product.id),
                            onToggle: () =>
                              backInStock.toggle(product.id, !backInStock.isWaiting(product.id)),
                          }
                        : undefined
                    }
                  />
                </li>
              );
            })}
          </ul>
        )
      ) : favoriteShops.isLoading ? (
        <LoadingState rows={4} />
      ) : favoriteShops.isError ? (
        <ErrorState
          message={t('storefront.favorites.loadFailed')}
          onRetry={() => void favoriteShops.refetch()}
        />
      ) : favoriteShops.shops.length === 0 ? (
        <EmptyState
          title={t('storefront.favorites.emptyShopsTitle')}
          description={t('storefront.favorites.emptyShopsBody')}
          icon={<Store className="size-6" strokeWidth={1.75} aria-hidden="true" />}
          action={backToShop}
        />
      ) : (
        <ul className="space-y-3">
          {favoriteShops.shops.map((saved) => (
            <li key={saved.id}>
              <Card className="flex items-center gap-3">
                <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-control bg-muted">
                  {saved.logoUrl ? (
                    <img
                      src={saved.logoUrl}
                      alt=""
                      className="size-full object-cover"
                      loading="lazy"
                      decoding="async"
                    />
                  ) : (
                    <Store
                      className="size-5 text-muted-foreground"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                </span>
                <Link
                  to={`/s/${saved.slug}`}
                  className="group flex min-h-11 min-w-0 flex-1 flex-col justify-center"
                >
                  <span className="truncate text-card-title text-foreground group-hover:underline">
                    {saved.name}
                  </span>
                  <span className="truncate text-caption text-muted-foreground">{saved.slug}</span>
                </Link>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`${t('storefront.favorites.remove')} ${saved.name}`}
                  onClick={() => favoriteShops.remove(saved.slug)}
                >
                  <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
