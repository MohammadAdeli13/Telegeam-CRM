import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Minus,
  Package,
  Plus,
  Share2,
  ShoppingCart,
} from 'lucide-react';
import { useState, type MouseEvent, type UIEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useOutletContext, useParams } from 'react-router';
import { buildProductMiniAppLink } from '@/app/tma-entry';
import { apiClient } from '@/shared/api/client';
import { formatMoney, formatNumber, toNumber } from '@/shared/lib/format';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import { isInsideTelegram, shareProduct, triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { LightboxImage } from '@/shared/ui/lightbox-image';
import { useOverlayCount } from '@/shared/ui/overlay-behaviour';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { ErrorState } from '@/shared/ui/state-views';
import { StickyActionBar } from '@/shared/ui/sticky-action-bar';
import type { components } from '@/types/api';
import { useStorefrontCart } from './cart-context';

type StorefrontShop = components['schemas']['StorefrontShopDto'];

const MAX_PER_LINE = 1000;

interface GallerySlide {
  id: string;
  url: string;
  alt: string;
}

/**
 * TASKS v0.2.5 row 2.3 — product detail.
 *
 * Presentation only: the query, the cart context contract and the stock clamp rules are
 * the v0.2.1 ones. What is new is the full-bleed `scroll-snap` gallery (one image per
 * viewport, no direction-dependent maths), the `LightboxImage` zoom target, the native
 * share action built from `buildProductMiniAppLink`, and the `StickyActionBar` primary
 * action. The bar renders `null` while an overlay is open (ADR-0004 §3.4 O-9).
 */
export function StorefrontProductDetailPage() {
  const { t, i18n } = useTranslation();
  const { shopSlug = '', productId = '' } = useParams();
  const shop = useOutletContext<StorefrontShop>();
  const { addItem, setQuantity, getQuantity } = useStorefrontCart();
  const overlayCount = useOverlayCount();

  const [activeSlide, setActiveSlide] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [stagedQuantity, setStagedQuantity] = useState(1);
  const [justAdded, setJustAdded] = useState(false);

  const lang = normalizeLanguage(i18n.language);
  const isRtl = getDirection(lang) === 'rtl';
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;

  const productQuery = useQuery({
    queryKey: ['storefront-product', shopSlug, productId],
    enabled: Boolean(shopSlug && productId),
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET(
        '/api/v1/storefront/{shopSlug}/products/{id}',
        { params: { path: { shopSlug, id: productId } } },
      );
      if (response.status === 404) {
        return null;
      }
      if (error || !data) {
        throw new Error('Failed to load product');
      }
      return data;
    },
  });

  if (productQuery.isLoading) {
    return <SkeletonGroup variant="detail" label={t('app.loading')} />;
  }

  if (productQuery.isError) {
    return <ErrorState onRetry={() => void productQuery.refetch()} />;
  }

  const product = productQuery.data;
  if (!product) {
    return (
      <div className="mx-auto max-w-lg py-6">
        <ErrorState
          title={t('storefront.productNotFoundTitle')}
          message={t('storefront.productNotFoundDesc')}
          action={
            <Button asChild variant="outline">
              <Link to={`/s/${shopSlug}`}>{t('storefront.backToCatalog')}</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const title = lang === 'en' && product.nameEn ? product.nameEn : product.name;
  const stock = Math.max(0, Math.trunc(toNumber(product.stock)));
  const price = toNumber(product.price);
  const inCartQty = getQuantity(product.id);
  const remainingAddable = Math.max(0, stock - inCartQty);
  const outOfStock = stock <= 0;
  const atLineCap = inCartQty >= Math.min(stock, MAX_PER_LINE);

  const slides: GallerySlide[] =
    product.images.length > 0
      ? product.images.map((image) => ({
          id: image.id,
          url: image.url,
          alt: image.altText ?? title,
        }))
      : shop.defaultProductImageUrl
        ? [{ id: 'shop-default', url: shop.defaultProductImageUrl, alt: title }]
        : [];

  const lightboxImages = slides.map((slide) => ({ src: slide.url, alt: slide.alt }));

  /**
   * Direction-agnostic active slide: the child whose centre is closest to the centre of
   * the scroll port. Works identically for LTR and RTL because it compares geometry,
   * never a signed `scrollLeft`.
   */
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const track = event.currentTarget;
    const port = track.getBoundingClientRect();
    const centre = port.left + port.width / 2;
    let closest = activeSlide;
    let closestDistance = Number.POSITIVE_INFINITY;

    Array.from(track.children).forEach((child, index) => {
      const rect = child.getBoundingClientRect();
      const distance = Math.abs(rect.left + rect.width / 2 - centre);
      if (distance < closestDistance) {
        closestDistance = distance;
        closest = index;
      }
    });

    if (closest !== activeSlide) {
      setActiveSlide(closest);
    }
  };

  const quantity = inCartQty > 0 ? inCartQty : stagedQuantity;

  const handleStep = (delta: number) => {
    triggerHaptic('light');
    const ceiling = Math.min(stock, MAX_PER_LINE);
    const next = Math.max(1, Math.min(quantity + delta, ceiling));
    if (inCartQty > 0) {
      setQuantity(product.id, next);
      return;
    }
    setStagedQuantity(next);
  };

  const handleAdd = () => {
    if (outOfStock || remainingAddable <= 0) {
      return;
    }
    const primaryImage = product.images.find((image) => image.isPrimary) ?? product.images[0];
    triggerHaptic('success');
    addItem(
      {
        productId: product.id,
        name: product.name,
        nameEn: product.nameEn,
        unitPrice: price,
        stock,
        imageUrl: primaryImage?.url ?? shop.defaultProductImageUrl ?? null,
      },
      Math.min(stagedQuantity, remainingAddable),
    );
    setStagedQuantity(1);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 1800);
  };

  const shareLink = buildProductMiniAppLink(shopSlug, product.shortId);

  /**
   * The share control is a real `<a>` whose `href` *is* the product Mini App link, so a
   * user without JS still lands on the product. Inside Telegram the tap is redirected to
   * Telegram's own share sheet; elsewhere the native share sheet is used when the browser
   * exposes it. No `t.me` URL is composed here — `buildProductMiniAppLink` owns the shape.
   */
  const handleShare = (event: MouseEvent<HTMLAnchorElement>) => {
    triggerHaptic('light');
    if (isInsideTelegram()) {
      event.preventDefault();
      shareProduct(shareLink, title);
      return;
    }
    if (typeof navigator.share === 'function') {
      event.preventDefault();
      void navigator.share({ title, url: shareLink }).catch(() => undefined);
    }
  };

  const lineTotal = price * Math.max(quantity, 1);

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Button asChild variant="ghost" size="sm" className="px-2">
          <Link to={`/s/${shopSlug}`}>
            <BackIcon className="size-4" aria-hidden="true" />
            <span>{t('storefront.backToCatalog')}</span>
          </Link>
        </Button>

        <Button asChild variant="outline" size="sm">
          <a
            href={shareLink}
            onClick={handleShare}
            aria-label={t('storefront.shareProduct')}
            data-testid="product-share-link"
          >
            <Share2 className="size-4" aria-hidden="true" />
            <span>{t('storefront.shareProduct')}</span>
          </a>
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Full-bleed on phones (the layout gutter is cancelled), inside the column on md+. */}
        <div className="space-y-2.5">
          {slides.length > 0 ? (
            <Card className="-mx-4 overflow-hidden rounded-none p-0 sm:rounded-xl md:mx-0">
              <div
                role="group"
                aria-label={t('storefront.galleryLabel')}
                tabIndex={0}
                data-testid="product-gallery-track"
                onScroll={handleScroll}
                className="no-scrollbar flex snap-x snap-mandatory touch-pan-x overflow-x-auto overscroll-x-contain"
              >
                {slides.map((slide, index) => (
                  <div key={slide.id} className="w-full shrink-0 snap-center">
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('selection');
                        setActiveSlide(index);
                        setLightboxOpen(true);
                      }}
                      aria-label={t('storefront.galleryOpenImage', {
                        index: formatNumber(index + 1, lang),
                      })}
                      data-testid="product-gallery-slide"
                      className="block aspect-[4/5] w-full cursor-pointer bg-surface-elevated"
                    >
                      <img
                        src={slide.url}
                        alt={slide.alt}
                        loading={index === 0 ? 'eager' : 'lazy'}
                        draggable={false}
                        className="size-full object-cover"
                      />
                    </button>
                  </div>
                ))}
              </div>
            </Card>
          ) : (
            <Card className="flex aspect-[4/5] items-center justify-center bg-surface-elevated">
              <div className="flex flex-col items-center justify-center gap-2 text-muted-foreground">
                <Package className="size-10 opacity-60" aria-hidden="true" />
                <span className="type-caption opacity-70">{t('storefront.noImagePlaceholder')}</span>
              </div>
            </Card>
          )}

          {slides.length > 1 ? (
            <p
              aria-live="polite"
              className="tabular-nums text-center type-caption text-muted-foreground"
            >
              {formatNumber(activeSlide + 1, lang)} / {formatNumber(slides.length, lang)}
            </p>
          ) : null}
        </div>

        {/* Details */}
        <Card className="flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="space-y-1">
              <h1 className="type-title text-start text-foreground">{title}</h1>
              <p className="tabular-nums text-xl font-bold text-primary">
                {formatMoney(price, shop.currency, lang)}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={outOfStock ? 'destructive' : 'success'}>
                {outOfStock
                  ? t('storefront.outOfStock')
                  : t('storefront.inStock', { count: formatNumber(stock, lang) })}
              </Badge>
              {inCartQty > 0 ? (
                <Badge variant="default">
                  {t('storefront.inCart', { count: formatNumber(inCartQty, lang) })}
                </Badge>
              ) : null}
            </div>

            {/* Confirmation is announced, not only implied by the bar switching to «سبد خرید». */}
            <p role="status" aria-live="polite" className="type-caption text-success">
              {justAdded ? t('storefront.addedToCart') : ''}
            </p>

            {product.description ? (
              <div className="space-y-1 border-t border-border pt-3">
                <h2 className="type-caption font-semibold text-muted-foreground">
                  {t('storefront.productDetails')}
                </h2>
                <p className="whitespace-pre-line text-sm text-foreground">{product.description}</p>
              </div>
            ) : null}
          </div>

          {outOfStock ? null : (
            <div className="space-y-2 border-t border-border pt-3">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="product-quantity" className="text-sm font-medium text-foreground">
                  {t('storefront.quantityLabel')}
                </label>
                <div className="flex items-center gap-1 rounded-lg border border-border-strong bg-background p-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('storefront.decreaseQty')}
                    disabled={quantity <= 1}
                    onClick={() => handleStep(-1)}
                  >
                    <Minus className="size-4" aria-hidden="true" />
                  </Button>
                  <output
                    id="product-quantity"
                    className="tabular-nums min-w-8 text-center text-sm font-bold text-foreground"
                  >
                    {formatNumber(quantity, lang)}
                  </output>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('storefront.increaseQty')}
                    disabled={atLineCap || quantity >= Math.min(stock, MAX_PER_LINE)}
                    onClick={() => handleStep(1)}
                  >
                    <Plus className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="text-muted-foreground">{t('orders.total')}</span>
                <span className="tabular-nums font-bold text-foreground">
                  {formatMoney(lineTotal, shop.currency, lang)}
                </span>
              </div>
            </div>
          )}
        </Card>
      </div>

      <StickyActionBar
        hidden={overlayCount > 0}
        label={t('common.actions')}
        className="bottom-[calc(3.5rem+env(safe-area-inset-bottom))] lg:bottom-0"
      >
        <div className="min-w-0">
          <p className="type-caption text-muted-foreground">{title}</p>
          <p className="tabular-nums text-base font-bold text-foreground">
            {formatMoney(lineTotal, shop.currency, lang)}
          </p>
        </div>

        {outOfStock ? (
          <Button type="button" variant="secondary" disabled className="shrink-0">
            {t('storefront.outOfStockButton')}
          </Button>
        ) : inCartQty > 0 ? (
          <Button asChild className="shrink-0">
            <Link to={`/s/${shopSlug}/cart`}>
              <ShoppingCart className="size-4" aria-hidden="true" />
              <span>
                {t('storefront.viewCart')} ({formatNumber(inCartQty, lang)})
              </span>
            </Link>
          </Button>
        ) : (
          <Button
            type="button"
            onClick={handleAdd}
            disabled={remainingAddable <= 0}
            className="shrink-0"
          >
            <ShoppingCart className="size-4" aria-hidden="true" />
            <span>{t('storefront.addToCart')}</span>
          </Button>
        )}
      </StickyActionBar>

      <LightboxImage
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        images={lightboxImages}
        initialIndex={activeSlide}
        title={title}
      />
    </div>
  );
}
