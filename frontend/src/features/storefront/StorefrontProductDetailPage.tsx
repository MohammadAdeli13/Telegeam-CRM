import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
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
 * Product detail (PDP) — `templates/product-detail.ref.tsx` + DESIGN_SPEC §4/§5.
 *
 * Stacked mobile column, in this order: gallery → title → price → availability →
 * share → attributes disclosure → sticky add-to-cart bar. The two-column split is
 * desktop-only (`lg:`), so the 360–375 px WebView always sees one column.
 *
 * Behaviour is unchanged from v0.2.1: the query, the cart context contract and
 * the stock clamp rules are the same; only the presentation moved onto the token
 * layer. The bar renders `null` while an overlay is open (ADR-0004 §3.4 O-9), and
 * the page keeps `pb-24` so the fixed bar never covers the last accordion row.
 *
 * The share control is a real `<a>` whose `href` *is* the product Mini App link,
 * so a user without JS still lands on the product. Inside Telegram the tap opens
 * Telegram's share sheet; elsewhere the native share sheet is used when
 * available, then the clipboard, and the outcome is announced through an
 * aria-live `role="status"` line — never a raw server string, never `role="alert"`.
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
  const [shareStatus, setShareStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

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
    // A deliberate not-found screen: no `role="alert"` — this is a normal result,
    // not a failure the shopper should be alarmed about.
    return (
      <section
        data-testid="product-not-found"
        className="mx-auto flex max-w-md flex-col items-center gap-3 py-10 text-center"
      >
        <span className="grid size-12 place-items-center rounded-card bg-muted text-muted-foreground">
          <Package className="size-6" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <h1 className="text-page-title text-foreground">{t('storefront.productNotFoundTitle')}</h1>
        <p className="text-body text-muted-foreground">{t('storefront.productNotFoundDesc')}</p>
        <Button asChild variant="outline">
          <Link to={`/s/${shopSlug}`}>{t('storefront.backToCatalog')}</Link>
        </Button>
      </section>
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
   * Share chain: Telegram share sheet → native share sheet → clipboard. Every
   * branch ends in a localised confirmation; the URL itself is composed only by
   * `buildProductMiniAppLink`.
   */
  const handleShare = async (event: MouseEvent<HTMLAnchorElement>) => {
    triggerHaptic('light');
    setShareStatus('idle');

    if (isInsideTelegram()) {
      event.preventDefault();
      shareProduct(shareLink, title);
      return;
    }

    if (typeof navigator.share === 'function') {
      event.preventDefault();
      try {
        await navigator.share({ title, url: shareLink });
        return;
      } catch {
        // User dismissed the sheet or the API rejected the call — fall through to copy.
      }
    }

    event.preventDefault();
    try {
      await navigator.clipboard.writeText(shareLink);
      setShareStatus('copied');
    } catch {
      setShareStatus('failed');
    }
  };

  return (
    <div className="space-y-4 pb-24">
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
            onClick={(event) => {
              void handleShare(event);
            }}
            aria-label={t('storefront.shareProduct')}
            data-testid="product-share-link"
          >
            <Share2 className="size-4" aria-hidden="true" />
            <span>{t('storefront.shareProduct')}</span>
          </a>
        </Button>
      </div>

      {/* Gallery: one snapped slide per image, each a 44 px button opening the lightbox. */}
      <div className="space-y-2">
        {slides.length > 0 ? (
          <div className="overflow-hidden rounded-card border border-border bg-muted">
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
                    className="block aspect-[4/5] w-full cursor-pointer bg-muted"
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
          </div>
        ) : (
          <div className="flex aspect-[4/5] items-center justify-center rounded-card border border-border bg-muted">
            <div className="flex flex-col items-center justify-center gap-2 text-muted-foreground">
              <Package className="size-6" strokeWidth={1.75} aria-hidden="true" />
              <span className="text-caption">{t('storefront.noImagePlaceholder')}</span>
            </div>
          </div>
        )}

        {slides.length > 1 ? (
          <p
            aria-live="polite"
            className="text-center text-caption tabular-nums text-muted-foreground"
          >
            {formatNumber(activeSlide + 1, lang)} / {formatNumber(slides.length, lang)}
          </p>
        ) : null}
      </div>

      {/* Buy box: title → price → availability → confirmation. */}
      <div className="space-y-3">
        <div className="space-y-1">
          <h1 className="text-page-title text-foreground">{title}</h1>
          <p className="text-kpi tabular-nums text-foreground">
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
          <span
            dir="ltr"
            className="inline-block text-caption tabular-nums text-muted-foreground [unicode-bidi:isolate]"
          >
            #{product.shortId}
          </span>
        </div>

        {justAdded ? (
          <p role="status" aria-live="polite" className="text-caption text-success-foreground">
            {t('storefront.addedToCart')}
          </p>
        ) : null}
        {shareStatus !== 'idle' ? (
          <p role="status" aria-live="polite" className="text-caption text-muted-foreground">
            {shareStatus === 'copied' ? t('storefront.shareCopied') : t('storefront.shareFailed')}
          </p>
        ) : null}

        {outOfStock ? (
          <div className="rounded-card border border-border bg-muted p-4">
            <p className="text-card-title text-foreground">{t('storefront.outOfStock')}</p>
            <p className="text-body text-muted-foreground">{t('storefront.outOfStockDesc')}</p>
          </div>
        ) : null}

        {/* Attributes disclosure — last block, per the reference layout. Native
            `<details>/<summary>` (the template's own choice): a 44 px disclosure row
            with the same type/chevron grammar as the token-layer accordion, at 0 kB
            of extra JS — the Radix `components/ui/accordion` copy measured +8.1 kB
            gzip in this chunk and broke the DESIGN_SPEC §7 total-JS ceiling. */}
        <div className="divide-y divide-border overflow-hidden rounded-card border border-border bg-card px-4">
          {product.description ? (
            <details className="group" open>
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 py-3 text-start text-card-title text-foreground">
                {t('storefront.productDetails')}
                <ChevronDown
                  className="size-4 shrink-0 text-muted-foreground transition-transform duration-[250ms] ease-out group-open:rotate-180 motion-reduce:transition-none"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </summary>
              <p className="pb-3 whitespace-pre-line text-body leading-[1.65] text-muted-foreground">
                {product.description}
              </p>
            </details>
          ) : null}

          <details className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 py-3 text-start text-card-title text-foreground">
              {t('storefront.specifications')}
              <ChevronDown
                className="size-4 shrink-0 text-muted-foreground transition-transform duration-[250ms] ease-out group-open:rotate-180 motion-reduce:transition-none"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </summary>
            <dl className="grid grid-cols-[88px_1fr] gap-y-2.5 pb-3 text-body">
              <dt className="text-muted-foreground">{t('storefront.skuLabel')}</dt>
              <dd className="text-foreground">
                <span dir="ltr" className="inline-block tabular-nums [unicode-bidi:isolate]">
                  #{product.shortId}
                </span>
              </dd>
              <dt className="text-muted-foreground">{t('common.status')}</dt>
              <dd className="text-foreground">
                {outOfStock
                  ? t('storefront.outOfStock')
                  : t('storefront.inStock', { count: formatNumber(stock, lang) })}
              </dd>
            </dl>
          </details>
        </div>
      </div>

      <StickyActionBar
        hidden={overlayCount > 0}
        className="bottom-[calc(3.5rem+env(safe-area-inset-bottom))] lg:bottom-0"
      >
        <div className="flex w-full flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 truncate text-caption tabular-nums text-muted-foreground">
              {formatMoney(price, shop.currency, lang)}
            </p>

            {outOfStock ? null : (
              <div className="flex shrink-0 items-center rounded-full bg-muted">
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
                  aria-live="polite"
                  className="min-w-6 text-center text-body font-bold tabular-nums text-foreground"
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
            )}
          </div>

          {outOfStock ? (
            <Button type="button" variant="secondary" disabled className="w-full">
              {t('storefront.outOfStockButton')}
            </Button>
          ) : inCartQty > 0 ? (
            <Button asChild className="w-full">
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
              className="w-full"
            >
              <ShoppingCart className="size-4" aria-hidden="true" />
              <span>{t('storefront.addToCart')}</span>
            </Button>
          )}
        </div>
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
