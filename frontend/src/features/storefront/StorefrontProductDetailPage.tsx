import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  ChevronDown,
  Download,
  Heart,
  Minus,
  Package,
  Plus,
  Send,
  Share2,
  ShoppingCart,
  X,
} from '@/shared/ui/icons';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useOutletContext, useParams } from 'react-router';
import { buildProductMiniAppLink } from '@/app/tma-entry';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatMoney, formatNumber, toNumber } from '@/shared/lib/format';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import { downloadImage, imageDownloadName } from '@/shared/lib/image-download';
// `storefront.webMode.*` (ADR-0015 §4) ships with the v0.3.5-a copy bundle.
import '@/shared/lib/i18n-v035a';
// v0.6.0 wishlist + back-in-stock copy — lazy bundle.
import '@/shared/lib/i18n-v060';
// v0.7.0 variant rail + per-option bell copy — lazy bundle.
import '@/shared/lib/i18n-v070-variants';
// v0.4.0 QA-sweep copy (gallery counter, out-of-stock bar, clear-cart confirm) — lazy bundle.
import '@/shared/lib/i18n-v070-storefront';
// v0.10.0 taxonomy specification copy — lazy bundle shared with merchant taxonomy UI.
import '@/shared/lib/i18n-v100-taxonomy';
import { swipeDirection } from '@/shared/lib/swipe';
import {
  canShareMessage,
  isInsideTelegram,
  sharePreparedMessage,
  shareProduct,
  triggerHaptic,
} from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { LightboxImage } from '@/shared/ui/lightbox-image';
import { ProductImageFrame } from './ProductImageFrame';
import { useOverlayCount } from '@/shared/ui/overlay-behaviour';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { ErrorState } from '@/shared/ui/state-views';
import { AvailabilityBadge } from '@/shared/ui/status-badge';
import { StickyActionBar } from '@/shared/ui/sticky-action-bar';
import type { components } from '@/types/api';
import type { StorefrontWebContext } from './StorefrontLayout';
import { useStorefrontCart } from './cart-context';
import { consumePreparedShareId, warmPreparedShare } from './prepared-share-cache';
import {
  storefrontProductKey,
  useBackInStock,
  useBackInStockStatus,
  useFavoriteProducts,
} from './wishlist';
import { FavoriteWebSheet } from './FavoriteWebSheet';

type StorefrontShop = components['schemas']['StorefrontShopDto'];

const MAX_PER_LINE = 1000;

/**
 * Boolean-ish spec values are stored as text by the merchant, so «yes» can arrive
 * as `true`, `yes`, `بله` … The comparison is case-insensitive and trimmed; any
 * other value stays plain text (never reinterpreted).
 */
const SPEC_TRUE_VALUES = new Set(['true', 'yes', 'y', '1', 'بله', 'دارد']);
const SPEC_FALSE_VALUES = new Set(['false', 'no', 'n', '0', 'خیر', 'ندارد']);

function specBoolean(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (SPEC_TRUE_VALUES.has(normalized)) {
    return true;
  }
  if (SPEC_FALSE_VALUES.has(normalized)) {
    return false;
  }
  return null;
}

/** Runs a prefetch off the critical path; returns the canceller. */
function scheduleIdle(callback: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(callback, { timeout: 1500 });
    return () => window.cancelIdleCallback?.(handle);
  }
  const handle = window.setTimeout(callback, 0);
  return () => window.clearTimeout(handle);
}

interface GallerySlide {
  id: string;
  url: string;
  alt: string;
}

/**
 * Product detail (PDP) — `templates/product-detail.ref.tsx` + DESIGN_SPEC §4/§5.
 *
 * Stacked mobile column, in this order: gallery → title → price → availability →
 * share → description disclosure → sticky add-to-cart bar. The two-column split is
 * desktop-only (`lg:`), so the 360–375 px WebView always sees one column.
 *
 * Behaviour is unchanged from v0.2.1: the query, the cart context contract and
 * the stock clamp rules are the same; only the presentation moved onto the token
 * layer. The bar renders `null` while an overlay is open (ADR-0004 §3.4 O-9), and
 * the page keeps `pb-[calc(9.5rem+var(--app-safe-bottom))]` (bottom nav 3.5rem +
 * buy bar ≈ 4.5rem + safe area + 1.5rem breathing room) so the last spec row
 * always clears both fixed bars. `StickyActionBar` takes no `data-*` props, so the
 * `product-buy-bar` marker sits on the bar's full-width content box — strictly
 * inside the fixed bar, which makes a Playwright overlap proof conservative.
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
  const shop = useOutletContext<StorefrontShop & StorefrontWebContext>();
  const { addItem, setQuantity, getQuantity } = useStorefrontCart();
  const overlayCount = useOverlayCount();

  const [activeSlide, setActiveSlide] = useState(0);

  // A different product must start on its own first image, not on the previous product's slide.
  useEffect(() => {
    setActiveSlide(0);
  }, [productId]);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // The lightbox can be opened from the primary image or from any entry of the
  // all-images popup, so its start position is its own state, never `activeSlide`.
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [allImagesOpen, setAllImagesOpen] = useState(false);
  const [stagedQuantity, setStagedQuantity] = useState(1);
  const [justAdded, setJustAdded] = useState(false);
  const [shareStatus, setShareStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  // Swipe bookkeeping lives in refs: it must not re-render the gallery mid-gesture.
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const swipedRef = useRef(false);

  const lang = normalizeLanguage(i18n.language);
  const isRtl = getDirection(lang) === 'rtl';
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;

  const productQuery = useQuery({
    queryKey: storefrontProductKey(shopSlug, productId),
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

  /**
   * Idle prefetch (B2). The prepare request runs off the critical path; the tap
   * only reads the map. Both effects are keyed by the loaded product so a
   * product swap warms the right entry.
   */
  const shareProductId = productQuery.data?.id ?? null;

  useEffect(() => {
    if (!shareProductId || !shopSlug || !isInsideTelegram() || !canShareMessage()) {
      return;
    }
    let cancelled = false;
    const cancel = scheduleIdle(() => {
      if (!cancelled) {
        void warmPreparedShare(shopSlug, shareProductId);
      }
    });
    return () => {
      cancelled = true;
      cancel();
    };
  }, [shopSlug, shareProductId]);

  /** An id prefetched before the WebView went to the background may have expired. */
  useEffect(() => {
    if (!shareProductId || !shopSlug || !isInsideTelegram() || !canShareMessage()) {
      return;
    }
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      void warmPreparedShare(shopSlug, shareProductId);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [shopSlug, shareProductId]);

  // 3.2 — clearance for the fixed buy bar comes from `--sticky-bar-height`, which
  // `StickyActionBar` publishes on the nearest scrolling ancestor (one ResizeObserver, so the
  // value tracks the copy and the locale). The page keeps no copy of that number: a measured
  // state here lagged a frame behind the bar and clipped the last badge, and a hand-picked
  // `pb-*` could not clear a two-line bar on a narrow phone.
  const buyBarRef = useRef<HTMLDivElement | null>(null);

  /**
   * v0.6.0 §1–§5 — wishlist + back-in-stock. Hooks stay above the loading/error
   * returns so the hook order never changes; `enabled` collapses every request in
   * public web mode and for a signed-out browser (zero `/favorites` traffic there).
   *
   * v0.4.1 §D-BIS-2 — `wishlistPending` is the shell's honest third state: in
   * Telegram, not web mode, and the initData sign-in still in flight. The bell is
   * then shown *disabled with an explanation* instead of a control whose tap is a
   * silent no-op, and no unauthenticated request is issued.
   */
  /** The shell owns the session; the page reads the resolved capability. */
  const wishlistEnabled = shop.wishlistEnabled === true && shop.webMode !== true;
  const wishlistPending = shop.wishlistPending === true;
  const favorites = useFavoriteProducts(shopSlug, wishlistEnabled);
  const wishlistProductId = productQuery.data?.id ?? '';
  // v0.4.1 §D-BIS-1 — the product payload already answers «is this customer on the
  // list?» (`isSubscribed`, §D.4 F2). It seeds the mirror, so a reload paints the
  // truth without waiting for route 6 — and a route 6 that 401s/404s can no longer
  // erase it (the hook maps «no answer» to `null`, see `useBackInStockStatus`).
  const backInStock = useBackInStock(shopSlug, wishlistEnabled, {
    productId: wishlistProductId,
    isSubscribed: productQuery.data?.isSubscribed,
  });
  // Route 6 stays as the refresh: it fires on mount only for an authenticated
  // in-Telegram session looking at a sold-out product.
  /**
   * v0.7.0 §2.6 — the chosen option. Deliberately *not* reset by an effect: a stale id
   * simply fails the `find` further down, so a route change to another product lands on
   * "no choice yet" without a render pass that flashes the previous variant's price.
   * Declared above the loading/error returns so the hook order never changes.
   */
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const variantList = productQuery.data?.variants ?? [];
  const selectedVariant =
    variantList.find((variant) => variant.id === selectedVariantId) ?? null;
  /**
   * v0.7.0 MEDIUM-1 — a fully sold-out variant product can never select a chip (a
   * sold-out option stays visible but disabled, §3.3), so the bell targets the first
   * (default) option instead of falling through to a dead «choose an option» CTA.
   * `bellVariantId` stays `null` for a simple product — the product-level fallback.
   */
  const allVariantsSoldOut =
    variantList.length > 0 && variantList.every((variant) => toNumber(variant.stock, 0) <= 0);
  const bellVariantId =
    selectedVariant?.id ?? (allVariantsSoldOut ? (variantList[0]?.id ?? null) : null);

  useBackInStockStatus(
    shopSlug,
    wishlistProductId,
    wishlistEnabled &&
      toNumber(selectedVariant ? selectedVariant.stock : productQuery.data?.stock, 0) <= 0,
    bellVariantId,
  );
  const [favoriteSheetOpen, setFavoriteSheetOpen] = useState(false);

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
  /**
   * ADR-0015 §4 — web mode: no cart, no quantity stepper, no «view cart». The
   * single buy control is the product deep link built by `app/tma-entry.ts` from
   * `/public/config`; `null` means the config has not answered yet.
   */
  const webMode = shop.webMode === true;
  const orderInTelegramHref = webMode
    ? (buildProductMiniAppLink(shopSlug, product.shortId) ?? shop.orderInTelegramHref ?? null)
    : null;
  /**
   * v0.7.0 §2.6 — the flat option rail. `null` means "no choice yet": even a product
   * with a single variant needs the tap, so the price on screen is always a price the
   * buyer can actually buy at. The server already returns the *active* variants in
   * `sortOrder`-then-label order, and that order is kept as-is here: re-sorting would
   * fight a reorder that is still in flight.
   */
  const orderedVariants = product.variants ?? [];
  const needsVariantChoice = orderedVariants.length > 0 && selectedVariant === null;
  /** The chosen option owns price, compare-at and stock; a simple product keeps the row. */
  const stock = Math.max(
    0,
    Math.trunc(toNumber(selectedVariant ? selectedVariant.stock : product.stock)),
  );
  const price = toNumber(selectedVariant ? selectedVariant.price : product.price);
  const compareAtRaw = selectedVariant ? selectedVariant.compareAtPrice : product.compareAtPrice;
  const compareAtPrice =
    compareAtRaw === null || compareAtRaw === undefined ? null : toNumber(compareAtRaw);
  const hasDiscount = compareAtPrice !== null && compareAtPrice > price;
  const discountPercent = hasDiscount
    ? Math.round(((compareAtPrice - price) / compareAtPrice) * 100)
    : 0;
  // Quantity is a *line* quantity: each option counts on its own (§2.7).
  const inCartQty = getQuantity(product.id, selectedVariant?.id ?? null);
  const remainingAddable = Math.max(0, stock - inCartQty);
  // A sold-out variant product is sold out as a whole once every option is drained.
  const outOfStock = (!needsVariantChoice && stock <= 0) || allVariantsSoldOut;
  /** 3.2 — a sold-out product's primary action is the notification toggle. */
  const waitingForStock = backInStock.isWaiting(product.id, bellVariantId);
  const atLineCap = inCartQty >= Math.min(stock, MAX_PER_LINE);
  const availabilityLabel = outOfStock
    ? t('storefront.outOfStock')
    : needsVariantChoice
      ? t('storefront.variantRequiredHint')
      : shop.showStockCount
        ? t('storefront.inStock', { count: formatNumber(stock, lang) })
        : t('storefront.inStockOnly');

  /**
   * Item 4 (v0.3.0-a1) — same predicate and copy keys as the product card. The
   * threshold arrives through the existing outlet context (no new fetch, no new
   * query key), and `0` disables the chip so a large shop can opt out.
   */
  const lowStockThreshold = Math.max(0, Math.trunc(toNumber(shop.lowStockThreshold, 0)));
  const lowStock =
    !needsVariantChoice && !outOfStock && lowStockThreshold > 0 && stock <= lowStockThreshold;
  const lowStockLabel = shop.showStockCount
    ? t('storefront.onlyNLeft', { count: formatNumber(stock, lang) })
    : t('storefront.limitedStock');
  const categoryPath = product.categoryPath ?? [];
  const specifications = product.specifications ?? [];
  const globalSpecificationGroups = product.globalSpecificationGroups ?? [];

  const productSlides: GallerySlide[] =
    product.images.length > 0
      ? product.images.map((image) => ({
          id: image.id,
          url: image.url,
          alt: image.altText ?? title,
        }))
      : shop.defaultProductImageUrl
        ? [{ id: 'shop-default', url: shop.defaultProductImageUrl, alt: title }]
        : [];
  /**
   * §3.3 — the chosen option's own picture leads the gallery the moment its chip is
   * tapped (`selectedVariant.imageUrl ?? product primary`), so the price, stock state
   * and image all answer the same tap. The duplicate product slide is dropped instead
   * of appearing twice.
   */
  const variantImageUrl = selectedVariant?.imageUrl ?? null;
  const slides: GallerySlide[] = variantImageUrl
    ? [
        { id: `variant-${selectedVariant?.id}`, url: variantImageUrl, alt: title },
        ...productSlides.filter((slide) => slide.url !== variantImageUrl),
      ]
    : productSlides;

  const lightboxImages = slides.map((slide) => ({ src: slide.url, alt: slide.alt }));
  /**
   * The route can swap products under the same component instance, so the stored index is
   * clamped to the current slide set: the aria-label, the counter and the lightbox index must
   * never name an image that does not exist (`currentSlide` alone was clamped by the lookup,
   * every other reader of the raw index was not — qasec L2).
   */
  const activeIndex = slides.length > 0 ? Math.min(activeSlide, slides.length - 1) : 0;
  const currentSlide = slides[activeIndex];

  /** Clamped slide step; the counter (`aria-live`) announces the result. */
  const moveSlide = (step: number) => {
    setActiveSlide((current) => Math.min(Math.max(current + step, 0), slides.length - 1));
    triggerHaptic('selection');
  };

  /** Opens the shared viewer at an explicit position (primary tap or popup pick). */
  const openLightbox = (index: number) => {
    setLightboxIndex(index);
    setLightboxOpen(true);
  };

  /** Bridge-first download; the file name always carries the product title. */
  const handleDownload = (src: string, index: number) => {
    downloadImage(src, imageDownloadName(title, src, index));
  };

  /**
   * Touch: the gallery never claims the vertical axis. The track is `touch-pan-y`,
   * no `preventDefault()` is issued, and only a ±40 px horizontally dominant
   * gesture switches slides — so a page scroll that starts on the image scrolls.
   */
  const handleGalleryPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start) {
      return;
    }
    const delta = swipeDirection(start, { x: event.clientX, y: event.clientY });
    if (delta === 0) {
      return;
    }
    // The click that follows a completed swipe must not also open the lightbox.
    swipedRef.current = true;
    moveSlide((isRtl ? delta === 1 : delta === -1) ? 1 : -1);
  };

  /** Keyboard parity for the swipe: the same direction-aware arrow mapping. */
  const handleGalleryKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const forwardKey = isRtl ? 'ArrowLeft' : 'ArrowRight';
      moveSlide(event.key === forwardKey ? 1 : -1);
    }
  };

  const quantity = inCartQty > 0 ? inCartQty : stagedQuantity;

  const handleStep = (delta: number) => {
    triggerHaptic('light');
    const ceiling = Math.min(stock, MAX_PER_LINE);
    const next = Math.max(1, Math.min(quantity + delta, ceiling));
    if (inCartQty > 0) {
      setQuantity(product.id, next, selectedVariant?.id ?? null);
      return;
    }
    setStagedQuantity(next);
  };

  const handleAdd = () => {
    if (needsVariantChoice || outOfStock || remainingAddable <= 0) {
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
        // The option's own picture wins, then the product's primary, then the shop default.
        imageUrl: variantImageUrl ?? primaryImage?.url ?? shop.defaultProductImageUrl ?? null,
        // §2.7 — a variant line carries the ids and the readable snapshot the cart and
        // the order need; a variant-less line keeps the pre-v0.7.0 shape exactly.
        ...(selectedVariant
          ? {
              variantId: selectedVariant.id,
              variantLabel: selectedVariant.label ?? null,
              variantOptions: (selectedVariant.options ?? []).map((option) => ({
                name: option.name ?? '',
                value: option.value ?? '',
              })),
              variantImageUrl,
            }
          : {}),
      },
      Math.min(stagedQuantity, remainingAddable),
    );
    setStagedQuantity(1);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 1800);
  };

  /**
   * Share target: the API owns the deep link (`miniAppProductUrl`, built from the
   * configured bot identity). Only a legacy payload that predates the field falls
   * back to the client-composed link, so a missing field never yields a dead share.
   */
  const shareLink =
    product.miniAppProductUrl?.trim() ||
    buildProductMiniAppLink(shopSlug, product.shortId) ||
    '';

  /** Native sheet → clipboard, outside Telegram. Both outcomes stay silent on failure. */
  const shareOutsideTelegram = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url: shareLink });
        return;
      } catch {
        // User dismissed the sheet or the API rejected the call — fall through to copy.
      }
    }

    try {
      await navigator.clipboard.writeText(shareLink);
      setShareStatus('copied');
    } catch {
      setShareStatus('failed');
    }
  };

  /**
   * Share chain (B2 — synchronous up to the bridge call).
   *
   * Inside Telegram the mobile WebView drops a navigation issued after an
   * `await` (the user gesture has expired), so this handler never waits: a fresh
   * prefetched id goes straight to `shareMessage`, and a missing / stale /
   * still-pending entry goes straight to `shareProduct`
   * (`t.me/share/url` → `openTelegramLink`). Both calls happen in the same tick
   * as the click; the re-warm for the next tap is fire-and-forget. Failures stay
   * silent — no toast, no `role="alert"`.
   */
  const handleShare = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!shareLink) {
      event.preventDefault();
      return;
    }
    triggerHaptic('light');
    setShareStatus('idle');

    if (isInsideTelegram()) {
      event.preventDefault();
      if (canShareMessage()) {
        const preparedId = consumePreparedShareId(product.id);
        const issued = preparedId ? sharePreparedMessage(preparedId, () => triggerHaptic('success')) : false;
        if (!issued) {
          // No fresh id, or the bridge refused the call: the legacy sheet must still open on
          // this same tap, otherwise the button is dead and the catch below hides why.
          shareProduct(shareLink, title);
        }
        void warmPreparedShare(shopSlug, product.id, true);
        return;
      }
      shareProduct(shareLink, title);
      return;
    }

    event.preventDefault();
    void shareOutsideTelegram();
  };


  return (
    <div
      data-testid="pdp-scroll-content"
      className="space-y-4"
      style={{
        // Bar height (published by `StickyActionBar`) + the 3.5rem storefront tab bar + the
        // device safe area. Reading the variable keeps the clearance honest without a fixed
        // offset that could overlap the bar.
        paddingBottom: 'calc(var(--sticky-bar-height, 6rem) + 3.5rem + var(--app-safe-bottom))',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        {/* 3.2 — the third back affordance in the owner preview (native Telegram Back +
            «بازگشت به پنل» banner + this chip) is now a compact icon-only link: it stays
            reachable for a customer, whose only other path is the native button, but it no
            longer stacks a second full-width chip next to the panel banner. */}
        <Button asChild variant="ghost" size="icon" aria-label={t('storefront.backToCatalog')}>
          <Link to={`/s/${shopSlug}`} data-testid="product-back-link">
            <BackIcon className="size-4" aria-hidden="true" />
          </Link>
        </Button>

        <div className="flex items-center gap-1.5">
          {/* v0.6.0 §1 — the heart sits next to share. In public web it opens the
              deep-link sheet instead of writing to an account that is not there. */}
          {wishlistEnabled || webMode ? (
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-pressed={favorites.isFavorite(product.id)}
              aria-label={`${favorites.isFavorite(product.id) ? t('storefront.wishlist.remove') : t('storefront.wishlist.add')} ${title}`}
              onClick={() => {
                if (webMode) {
                  setFavoriteSheetOpen(true);
                  return;
                }
                favorites.toggle(product.id, !favorites.isFavorite(product.id));
              }}
            >
              <Heart
                className={cn('size-4', favorites.isFavorite(product.id) && 'text-destructive')}
                fill={favorites.isFavorite(product.id) ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            </Button>
          ) : null}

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
      </div>

      {/* Gallery: one centred square on the neutral mat. With more than one image
          a thumbnail column sits on the start edge (right in RTL) and swaps the
          primary; above three images a dots button opens the all-images popup.
          Tap opens the viewer; swipe or arrow keys switch slides (the vertical
          pan always stays with the page).
          Wave 10 A-4 — the frame is a LOCKED square: `aspect-square` +
          `max-w/max-h-[260px]`, and every primary image is `absolute inset-0
          object-contain`, so a 9:20 tall upload letterboxes inside the frame and
          can never grow the gallery. Full size stays the lightbox's job. */}
      <div className="space-y-2">
        {currentSlide ? (
          <div
            className={`mx-auto grid w-full max-w-[346px] items-stretch gap-1.5 ${
              slides.length > 1 ? 'grid-cols-[5rem_minmax(0,1fr)]' : 'grid-cols-1'
            }`}
          >
            {/* ui-light-mode §3 — the rail is positioned out of the grid's
                intrinsic sizing: at 360 the hero is 240 tall while three 80px
                thumbnails + gaps want 252, so the row (and with it the rail) grew
                12px past the hero. Pinned to the row and clipped, the flex
                `shrink` below trims each tile instead. */}
            {slides.length > 1 ? (
              <div className="relative min-h-0" data-testid="product-gallery-thumbnails">
                <div className="absolute inset-0 flex flex-col gap-1.5 overflow-hidden">
                {slides.slice(1, 3).map((slide, offset) => (
                  <button
                    key={slide.id}
                    type="button"
                    onClick={() => {
                      setActiveSlide(offset + 1);
                      triggerHaptic('selection');
                    }}
                    aria-label={t('storefront.showImage', {
                      index: formatNumber(offset + 2, lang),
                    })}
                    data-testid="product-gallery-thumbnail"
                    className="relative block aspect-square w-full min-h-0 shrink overflow-hidden rounded-control border border-border bg-muted"
                  >
                    <img
                      src={slide.url}
                      alt=""
                      loading="lazy"
                      draggable={false}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  </button>
                ))}

                {slides.length > 3 ? (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('selection');
                      setAllImagesOpen(true);
                    }}
                    aria-label={t('storefront.showAllImages')}
                    aria-haspopup="dialog"
                    data-testid="product-gallery-more"
                    className="relative grid aspect-square w-full min-h-0 shrink place-items-center rounded-control border border-border bg-muted text-muted-foreground"
                  >
                    {/* 3.2 — how many photos are hidden behind this tile. The three dots said
                        «more» without saying how much; `dir="ltr"` keeps the sign in front of
                        the Persian digits instead of letting bidi move it behind them. */}
                    <span
                      dir="ltr"
                      className="text-caption font-medium tabular-nums"
                      data-testid="product-gallery-more-count"
                    >
                      {`+${formatNumber(slides.length - 3, lang)}`}
                    </span>
                  </button>
                ) : null}
                </div>
              </div>
            ) : null}

            {/* ui-light-mode §3 — `self-start` keeps the box on its own aspect
                ratio: as a stretched flex child at 360px it measured 240x250,
                a non-square hero (255x255 at 375). */}
            <div className="relative mx-auto aspect-square w-full max-w-[260px] max-h-[260px] self-start overflow-hidden rounded-card border border-border bg-muted">
              {/* ui-light-mode §3 — the track is pinned to the box rather than
                  filling it by content height: at 360px the square box is 240 wide
                  but the track measured 240x250, a non-square hero. */}
              <div
                role="group"
                aria-label={t('storefront.galleryLabel')}
                tabIndex={0}
                data-testid="product-gallery-track"
                onPointerDown={(event) => {
                  swipeStart.current = { x: event.clientX, y: event.clientY };
                  swipedRef.current = false;
                }}
                onPointerUp={handleGalleryPointerUp}
                onPointerCancel={() => {
                  swipeStart.current = null;
                }}
                onKeyDown={handleGalleryKeyDown}
                className="absolute inset-0 touch-pan-y overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (swipedRef.current) {
                      swipedRef.current = false;
                      return;
                    }
                    triggerHaptic('selection');
                    openLightbox(activeIndex);
                  }}
                  aria-label={t('storefront.galleryOpenImage', {
                    index: formatNumber(activeIndex + 1, lang),
                  })}
                  data-testid="product-gallery-slide"
                  className="block size-full cursor-pointer bg-muted"
                >
                  <ProductImageFrame
                    key={currentSlide.id}
                    src={currentSlide.url}
                    alt={currentSlide.alt}
                    loading="eager"
                    fit="contain"
                  />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex aspect-square w-full max-w-[260px] items-center justify-center rounded-card border border-border bg-muted">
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
            {/* 3.2 — «۱ از ۴», not «۴ / ۱»: a separator makes bidi reorder the two runs in an
                RTL paragraph; a word cannot be reordered. */}
            {t('storefront.galleryCounter', {
              current: formatNumber(activeIndex + 1, lang),
              total: formatNumber(slides.length, lang),
            })}
          </p>
        ) : null}
      </div>

      {/* Buy box: breadcrumb → title → price → availability → confirmation. */}
      <div className="space-y-3">
        <div className="space-y-1">
          {/* Item 1 — category breadcrumb from the product's `categoryPath`
              (root-first, bounded to 3 by the server). Ancestors are plain text:
              this wave ships no category route, so no anchor is invented. The
              row is a single nowrap line that truncates long names; anything
              sharper would push the price row. */}
          {categoryPath.length > 0 ? (
            <nav aria-label={t('storefront.breadcrumbLabel')} className="min-w-0">
              <ol className="flex min-w-0 items-center gap-1 overflow-hidden">
                {categoryPath.map((category, index) => {
                  const crumb = lang === 'en' && category.nameEn ? category.nameEn : category.name;
                  const isLast = index === categoryPath.length - 1;
                  return (
                    <li key={category.id} className="flex min-w-0 items-center gap-1">
                      {index > 0 ? (
                        <span aria-hidden="true" className="text-caption text-muted-foreground">
                          /
                        </span>
                      ) : null}
                      <span
                        className={
                          isLast
                            ? 'truncate text-label text-foreground'
                            : 'truncate text-caption text-muted-foreground'
                        }
                      >
                        {crumb}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </nav>
          ) : null}
          <h1 className="text-page-title text-foreground">{title}</h1>
          {hasDiscount ? (
            <p className="text-caption tabular-nums text-muted-foreground line-through">
              <span className="sr-only">{t('storefront.previousPrice')}: </span>
              <bdi>{formatMoney(compareAtPrice, shop.currency, lang)}</bdi>
            </p>
          ) : null}
          {/* v0.7.0 §2.6 — one flat chip rail, no dropdown: every option is visible and
              keyboard-reachable (`radiogroup` + arrow-less Tab order is enough for a flat
              set of ≤ a dozen options). A sold-out option stays visible but disabled, so
              the buyer can see it exists without being able to add it. */}
          {orderedVariants.length > 0 ? (
            <div
              role="radiogroup"
              aria-label={t('variants.optionChoice')}
              className="flex flex-wrap gap-2"
            >
              {orderedVariants.map((variant) => {
                const active = variant.id === selectedVariant?.id;
                const soldOut = Math.max(0, Math.trunc(toNumber(variant.stock))) <= 0;
                const caption =
                  (variant.options ?? [])
                    .map((option) => option.value?.trim())
                    .filter((value): value is string => Boolean(value))
                    .join(' / ') ||
                  variant.label ||
                  '—';
                return (
                  <button
                    key={variant.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={soldOut}
                    onClick={() => {
                      triggerHaptic('selection');
                      setSelectedVariantId(variant.id);
                    }}
                    className={
                      active
                        ? 'min-h-11 rounded-control border border-primary bg-primary/10 px-3 text-label text-foreground disabled:opacity-50'
                        : 'min-h-11 rounded-control border border-border bg-card px-3 text-label text-foreground disabled:opacity-50'
                    }
                  >
                    <span>{caption}</span>
                    {soldOut ? (
                      <span className="ms-1 text-caption text-muted-foreground">
                        {t('storefront.outOfStock')}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p>
              <bdi className="text-kpi tabular-nums text-foreground">
                {formatMoney(price, shop.currency, lang)}
              </bdi>
            </p>
            {hasDiscount ? (
              <Badge variant="destructive" className="shrink-0 whitespace-nowrap tabular-nums">
                {t('storefront.discountBadge', {
                  percent: formatNumber(discountPercent, lang),
                })}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 3.2 — «ناموجود» belongs in exactly one place. With the buy bar carrying the
              back-in-stock CTA (or the disabled «ناموجود» button on public web), the badge
              only speaks for the in-stock case; the note below owns the sold-out copy. */}
          {outOfStock ? null : <AvailabilityBadge available label={availabilityLabel} />}
          {lowStock ? (
            <Badge
              variant="warning"
              className="whitespace-nowrap"
              data-testid="pdp-low-stock-badge"
            >
              <span className="tabular-nums">{lowStockLabel}</span>
            </Badge>
          ) : null}
          {inCartQty > 0 ? (
            <Badge variant="default" className="whitespace-nowrap">
              {t('storefront.inCart', { count: formatNumber(inCartQty, lang) })}
            </Badge>
          ) : null}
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

        {/* v0.6.0 §1 — the rolled-back heart explains itself in the same live
            region pattern the rest of the page uses. */}
        {favorites.failure ? (
          <p role="status" aria-live="polite" className="text-caption text-destructive">
            {t('storefront.wishlist.failed')}
          </p>
        ) : null}

        {outOfStock ? (
          <div className="space-y-1 rounded-card border border-border bg-muted p-4">
            <p className="text-card-title text-foreground">
              {wishlistEnabled ? t('storefront.outOfStock') : t('storefront.outOfStockDesc')}
            </p>
            {/* One «ناموجود» per viewport: when the buy bar shows the disabled «ناموجود»
                button (public web, no account to notify), the note drops its own title and
                keeps only the explanation. The subscribe/revoke control and its rolled-back
                error live in the bar now, next to the thumb that starts them. */}
            {wishlistEnabled ? (
              <p className="text-body text-muted-foreground">{t('storefront.outOfStockDesc')}</p>
            ) : null}
          </div>
        ) : null}

        {/* Description disclosure. It is independent of the specification rows and
            renders only when the product actually has copy — an empty bordered
            box is never rendered. Native `<details>/<summary>` keeps the 44 px
            disclosure grammar at 0 kB of extra JS (the Radix accordion measured
            +8.1 kB gzip in this chunk and broke the §7 total-JS ceiling). */}
        {product.description ? (
          <div className="overflow-hidden rounded-card border border-border bg-card px-4">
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
          </div>
        ) : null}

        {/* Item 2 (v0.3.0-a1) + b7 §2.6 — merchant-authored spec sheet, BELOW the
            description and only when there is at least one row. Digikala-style
            header-less table: the key sits on the RTL start column over a tinted
            band, the value wraps on the card surface, one hairline per row. There
            is no «کلید/مقدار» header anywhere. Each value is a text node inside
            `<bdi>` (never `dangerouslySetInnerHTML`), and boolean-ish values render
            a `Check` / `X` icon with an `sr-only` label instead of raw ✅/❌. */}
        {specifications.length > 0 || globalSpecificationGroups.length > 0 ? (
          <section
            data-testid="pdp-spec-sheet"
            className="overflow-hidden rounded-card border border-border bg-card pt-3"
          >
            <h2 className="px-4 pb-2 text-card-title text-foreground">
              {t('storefront.specificationsTitle')}
            </h2>
            {globalSpecificationGroups.length > 0 ? (
              <div
                data-testid="pdp-global-specifications"
                role="group"
                aria-label={t('taxonomy.specifications')}
                className="space-y-3 px-4 pb-3"
              >
                {globalSpecificationGroups.map((group, groupIndex) => (
                  <section key={`${group.groupFa}-${groupIndex}`}>
                    <h3 className="pb-1 text-label text-foreground">{group.groupFa}</h3>
                    <dl className="divide-y divide-border">
                      {group.items.map((item) => {
                        const label = item.optionLabelFa?.trim() || item.displayValue?.trim() || '';
                        const unitSymbol = item.unitSymbol?.trim();
                        const value =
                          unitSymbol && label && !label.endsWith(unitSymbol)
                            ? `${label} ${unitSymbol}`
                            : label;
                        if (!value) {
                          return null;
                        }
                        return (
                          <div
                            key={item.attributeCode}
                            className="grid grid-cols-[38%_1fr] gap-x-3 py-2.5 text-sm"
                          >
                            <dt className="text-foreground">{item.titleFa}</dt>
                            <dd className="break-words text-muted-foreground">
                              <bdi>{value}</bdi>
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </section>
                ))}
              </div>
            ) : null}
            {specifications.length > 0 ? (
              <table className="w-full table-fixed border-collapse text-start">
                <tbody>
                  {specifications.map((specification, index) => {
                    const isLast = index === specifications.length - 1;
                    const value = specification.values?.length
                      ? specification.values.join('، ')
                      : specification.value;
                    const booleanValue = specBoolean(value);
                    return (
                      <tr key={`${specification.key}-${index}`} className="align-top">
                        <th
                          scope="row"
                          className={cn(
                            'w-[38%] bg-muted/50 ps-3 pe-2 py-2.5 text-start align-top text-sm font-normal text-foreground',
                            !isLast && 'border-b border-border',
                          )}
                        >
                          <bdi>{specification.key}</bdi>
                        </th>
                        <td
                          className={cn(
                            'w-[62%] py-2.5 pe-3 align-top text-sm whitespace-normal break-words text-muted-foreground',
                            !isLast && 'border-b border-border',
                          )}
                        >
                          {booleanValue === null ? (
                            <bdi>{value}</bdi>
                          ) : (
                            <span className="inline-flex items-center">
                              {booleanValue ? (
                                <Check
                                  className="size-4 shrink-0 text-success-foreground"
                                  strokeWidth={1.75}
                                  aria-hidden="true"
                                />
                              ) : (
                                <X
                                  className="size-4 shrink-0 text-muted-foreground"
                                  strokeWidth={1.75}
                                  aria-hidden="true"
                                />
                              )}
                              <span className="sr-only">
                                {booleanValue
                                  ? t('merchant.catalog.specYes')
                                  : t('merchant.catalog.specNo')}
                              </span>
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : null}
          </section>
        ) : null}
      </div>

      <StickyActionBar
        hidden={overlayCount > 0}
        className="bottom-[calc(3.5rem+var(--app-safe-bottom))] lg:bottom-0"
      >
        <div ref={buyBarRef} data-testid="product-buy-bar" className="flex w-full flex-col gap-2">
          {/* 3.2 — one price per viewport when the item is sold out: the buy box above owns it,
              and the bar carries only the notification action. */}
          {outOfStock ? null : (
            <div className="flex items-center justify-between gap-3">
              <p className="min-w-0 truncate text-caption tabular-nums text-muted-foreground">
                {formatMoney(price, shop.currency, lang)}
              </p>

              {webMode ? null : (
                <div className="flex shrink-0 flex-row items-center rounded-full bg-muted">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="shrink-0"
                    aria-label={t('storefront.increaseQty')}
                    disabled={atLineCap || quantity >= Math.min(stock, MAX_PER_LINE)}
                    onClick={() => handleStep(1)}
                  >
                    <Plus className="size-4" aria-hidden="true" />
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
                    className="shrink-0"
                    aria-label={t('storefront.decreaseQty')}
                    disabled={quantity <= 1}
                    onClick={() => handleStep(-1)}
                  >
                    <Minus className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
          )}

          {outOfStock ? (
            wishlistEnabled ? (
              /* 3.2 — the primary action of a sold-out product is the notification, not a dead
                 button: «خبرم کن موجود شد» ⇄ «در صف اطلاع‌رسانی — لغو» (second tap revokes,
                 optimistic with rollback). Public web keeps the disabled «ناموجود» button
                 because a browser visitor has no account to notify. */
              <Button
                type="button"
                variant={waitingForStock ? 'secondary' : 'default'}
                aria-pressed={waitingForStock}
                aria-label={
                  waitingForStock
                    ? `${t('storefront.backInStock.cancel')} ${title}`
                    : `${t('storefront.backInStock.cta')} ${title}`
                }
                onClick={() =>
                  backInStock.toggle(product.id, !waitingForStock, bellVariantId)
                }
                className="w-full"
                data-testid="pdp-back-in-stock"
              >
                {waitingForStock ? (
                  <Check className="size-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Bell className="size-4 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {waitingForStock
                    ? t('storefront.backInStock.waitingAction')
                    : t('storefront.backInStock.cta')}
                </span>
              </Button>
            ) : wishlistPending ? (
              /* v0.4.1 §D-BIS-2 — in Telegram, but the initData sign-in has not
                 answered yet. The bell is *shown* (never a silent no-op tap, never a
                 request without a token) but inert, and it points at the explanation
                 below it through `aria-describedby`, so a screen-reader user hears the
                 reason instead of a disabled button with no context. */
              <>
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled
                  aria-disabled="true"
                  aria-describedby="pdp-back-in-stock-pending-hint"
                  aria-label={`${t('storefront.backInStock.cta')} ${title}`}
                  data-testid="pdp-back-in-stock-pending"
                >
                  <Bell className="size-4 shrink-0" aria-hidden="true" />
                  <span>{t('storefront.backInStock.cta')}</span>
                </Button>
                <p
                  id="pdp-back-in-stock-pending-hint"
                  className="text-caption text-muted-foreground"
                >
                  {t('storefront.backInStock.sessionPending')}
                </p>
              </>
            ) : (
              <Button type="button" variant="secondary" disabled className="w-full">
                {t('storefront.outOfStockButton')}
              </Button>
            )
          ) : webMode ? (
            orderInTelegramHref ? (
              <Button asChild className="w-full">
                <a
                  href={orderInTelegramHref}
                  rel="noopener noreferrer"
                  data-testid="product-order-telegram"
                >
                  <Send className="size-4" aria-hidden="true" />
                  <span>{t('storefront.webMode.orderInTelegram')}</span>
                </a>
              </Button>
            ) : (
              <Button type="button" variant="secondary" disabled className="w-full">
                <Send className="size-4" aria-hidden="true" />
                <span>{t('storefront.webMode.orderInTelegram')}</span>
              </Button>
            )
          ) : inCartQty > 0 ? (
            <Button asChild className="w-full">
              <Link to={`/s/${shopSlug}/cart`}>
                <ShoppingCart className="size-4" aria-hidden="true" />
                <span>
                  {t('storefront.viewCart')} ({formatNumber(inCartQty, lang)})
                </span>
              </Link>
            </Button>
          ) : needsVariantChoice ? (
            /* §2.6 — no option chosen yet. The primary action is disabled with the reason
               in its label instead of silently doing nothing on tap. */
            <Button type="button" disabled className="w-full">
              <Package className="size-4" aria-hidden="true" />
              <span>{t('storefront.variantRequiredHint')}</span>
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
          {/* The revoke that the server refused rolls back and says so where the merchant's
              thumb is, not up in the buy box. */}
          {outOfStock && backInStock.failure ? (
            <p role="status" aria-live="polite" className="text-caption text-destructive">
              {t(`storefront.backInStock.${backInStock.failure.message}`)}
            </p>
          ) : null}
        </div>
      </StickyActionBar>

      {/* Every image in one grid, each with its own download control. Picking one
          hands the position to the shared viewer (the gallery's primary does not
          jump, so closing the viewer returns to exactly where the shopper was). */}
      <ModalDialog
        open={allImagesOpen}
        onClose={() => setAllImagesOpen(false)}
        title={t('storefront.allImages')}
        description={title}
      >
        <ul className="grid grid-cols-3 gap-2">
          {slides.map((slide, index) => (
            <li key={slide.id} className="flex flex-col gap-1">
              <button
                type="button"
                onClick={() => {
                  setAllImagesOpen(false);
                  openLightbox(index);
                }}
                aria-label={t('storefront.galleryOpenImage', {
                  index: formatNumber(index + 1, lang),
                })}
                data-testid="product-gallery-all-image"
                className="block aspect-square w-full overflow-hidden rounded-control border border-border bg-muted"
              >
                <img src={slide.url} alt="" loading="lazy" className="size-full object-cover" />
              </button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="w-full"
                aria-label={t('common.downloadImage', { index: formatNumber(index + 1, lang) })}
                onClick={() => handleDownload(slide.url, index)}
              >
                <Download className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      </ModalDialog>

      <LightboxImage
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        images={lightboxImages}
        initialIndex={lightboxIndex}
        title={title}
        showThumbnails={lightboxImages.length > 1}
        onDownload={(image, index) => handleDownload(image.src, index)}
      />

      {/* Public web: same boundary sheet as the catalogue grid. */}
      <FavoriteWebSheet
        open={favoriteSheetOpen}
        onClose={() => setFavoriteSheetOpen(false)}
        href={shop.orderInTelegramHref ?? null}
      />
    </div>
  );
}
