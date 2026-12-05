/**
 * REFERENCE ONLY — not part of the build.
 * Distilled from saleor/storefront (MIT):
 *   src/templates/pdp/product-layout.tsx
 *   src/ui/components/pdp/gallery-layout.ts  (PDP_LAYOUT_CLASSES.standard)
 *   src/ui/components/pdp/add-to-cart.tsx
 *   src/ui/components/pdp/product-attributes.tsx
 *   src/ui/components/pdp/sticky-bar.tsx
 * Next.js / next-intl / GraphQL removed; classes re-mapped to DESIGN_SPEC tokens.
 *
 * Structure kept: mobile-first stacked column → 2-column split at lg,
 * gallery sticky on desktop, buy box directly under the title, attributes
 * accordion last, sticky add-to-cart bar on mobile after scroll.
 */
import { ChevronDown } from "lucide-react";

interface ProductDetailRefProps {
  name: string;
  brand?: string;
  price: string;
  compareAtPrice?: string;
  images: string[];
  stockLabel: string;
  description: string;
  attributes: Array<{ label: string; value: string }>;
  onAddToCart?: () => void;
  onBack?: () => void;
}

export function ProductDetailRef({
  name,
  brand,
  price,
  compareAtPrice,
  images,
  stockLabel,
  description,
  attributes,
  onAddToCart,
  onBack,
}: ProductDetailRefProps) {
  return (
    /* min-h-dvh, never 100vh — WebView chrome eats 100vh (§4). */
    <div className="flex min-h-dvh flex-col bg-background">
      {/* Breadcrumb: one line, active leaf in brand blue. Hidden on the phone. */}
      <nav aria-label="مسیر" className="hidden px-4 pt-3 text-caption text-muted-foreground sm:block">
        <a href="/" className="hover:text-foreground">فروشگاه</a>
        <span aria-hidden="true" className="mx-2">/</span>
        <span className="font-medium text-primary-text">{name}</span>
      </nav>

      <main className="mx-auto w-full max-w-md flex-1 px-4 py-4 lg:max-w-5xl lg:py-10">
        {/* Stacked on mobile; 2 columns at lg with a sticky gallery. */}
        <div className="grid gap-6 lg:grid-cols-2 lg:items-start lg:gap-12">
          {/* Gallery column */}
          <div className="min-w-0 lg:sticky lg:top-20 lg:self-start">
            <div className="overflow-hidden rounded-card border border-border bg-muted">
              <img
                src={images[0]}
                alt={name}
                className="aspect-[4/5] w-full object-cover"
                decoding="async"
              />
            </div>
            {images.length > 1 ? (
              <ul className="no-scrollbar mt-3 flex gap-2 overflow-x-auto">
                {images.slice(1).map((src, i) => (
                  <li key={src} className="shrink-0">
                    <button
                      type="button"
                      aria-label={`تصویر ${i + 2}`}
                      className="block size-16 overflow-hidden rounded-lg border border-border bg-muted"
                    >
                      <img src={src} alt="" className="size-full object-cover" loading="lazy" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {/* Info / buy-box column */}
          <div className="flex flex-col gap-3">
            {brand ? (
              <p className="text-caption uppercase tracking-wide text-muted-foreground">{brand}</p>
            ) : null}

            <h1 className="text-page-title text-foreground">{name}</h1>

            {/* Price block: 24px+ semibold, tabular numbers. */}
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-kpi text-primary-text">{price}</span>
              {compareAtPrice ? (
                <span className="text-body tabular-nums text-muted-foreground line-through">
                  {compareAtPrice}
                </span>
              ) : null}
            </div>

            <p className="text-caption text-muted-foreground">{stockLabel}</p>

            {/* Full-width primary CTA, 56px tall. */}
            <button
              type="button"
              onClick={onAddToCart}
              className="mt-1 inline-flex h-14 w-full items-center justify-center gap-2 rounded-control bg-primary text-input font-semibold text-primary-foreground transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none"
            >
              افزودن به سبد
            </button>

            {/* Trust row: icon + label, 12px muted. */}
            <div className="flex items-center justify-center gap-6 pt-1 text-caption text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">پرداخت امن</span>
              <span className="inline-flex items-center gap-1.5">ارسال رایگان</span>
            </div>

            {/* Attributes accordion — native <details> keeps the ref dependency-free. */}
            <div className="mt-2 divide-y divide-border rounded-card border border-border bg-card">
              <details open className="group px-4">
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between py-3 text-card-title text-foreground">
                  توضیحات
                  <ChevronDown
                    className="size-5 text-muted-foreground transition-transform duration-[250ms] group-open:rotate-180 motion-reduce:transition-none"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </summary>
                <p className="pb-4 text-body leading-[1.65] text-muted-foreground">{description}</p>
              </details>

              <details className="group px-4">
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between py-3 text-card-title text-foreground">
                  مشخصات
                  <ChevronDown
                    className="size-5 text-muted-foreground transition-transform duration-[250ms] group-open:rotate-180 motion-reduce:transition-none"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </summary>
                <dl className="grid grid-cols-[88px_1fr] gap-y-2.5 pb-4 text-body">
                  {attributes.map((attr) => (
                    <div key={attr.label} className="col-span-2 grid grid-cols-[88px_1fr] gap-x-3">
                      <dt className="text-muted-foreground">{attr.label}</dt>
                      <dd className="text-foreground">{attr.value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </div>
          </div>
        </div>

        {/* Sticky mobile CTA — counterpart of Saleor's <StickyBar/>.
            Hidden on desktop, appears after the inline CTA scrolls away.
            Reserve pb-24 on the page so the last block is never covered. */}
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 lg:hidden">
          <div className="mx-auto flex max-w-md items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="truncate text-body font-medium text-foreground">{name}</p>
              <p className="text-caption tabular-nums text-muted-foreground">{price}</p>
            </div>
            <button
              type="button"
              onClick={onAddToCart}
              className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-control bg-primary px-4 text-body font-semibold text-primary-foreground"
            >
              افزودن
            </button>
          </div>
        </div>

        {onBack ? (
          <button type="button" onClick={onBack} className="sr-only">
            بازگشت
          </button>
        ) : null}
      </main>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Saleor reading notes
 * ---------------------------------------------------------------------------
 * KEEP:
 *  - `grid gap-8 lg:grid-cols-2` + `lg:sticky lg:top-*` gallery only; the info
 *    column scrolls past it (better than sticky buy-box on short phones).
 *  - Buy box = title → price → CTA → trust row → accordion, in that order.
 *  - Attributes accordion sits BELOW the CTA, never above it.
 *  - Sticky mobile bar is `fixed bottom-0` with safe-area padding.
 * DROP:
 *  - `container-content` / `container-super-wide` named widths — use max-w-md.
 *  - z-50 on the sticky bar — sticky chrome is z-30 in this scale (§5).
 *  - `left-0 right-0` → `inset-x-0`; `text-right` → `text-end`.
 *  - Saleor's four gallery layouts (immersive/mosaic/columns): pick ONE here.
 * ------------------------------------------------------------------------- */
