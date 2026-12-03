/**
 * REFERENCE ONLY — not part of the build.
 * Distilled from saleor/storefront (MIT): src/ui/components/plp/product-card-base.tsx
 * Next.js Image / Link / GraphQL types removed; class names re-mapped to this
 * repo's DESIGN_SPEC tokens (see ../DESIGN_SPEC.md §6.8).
 *
 * Saleor structure kept: media tile → stretched link → info footer.
 * Saleor details intentionally dropped: hover-image crossfade, colour swatches,
 * discount label logic, link-pending dimming, quick-add overlay.
 *
 * Key layout contract:
 *  - <article> is `relative isolate` so the stretched link and the action slot
 *    stack inside the card without leaking z-index.
 *  - media + badges are `pointer-events-none`; the link is the only hit target
 *    for "open product".
 *  - the CTA lives in a `relative z-20` wrapper so it wins over the z-10 link.
 */

type StockState = "in" | "low" | "out";

interface ProductCardRefProps {
  href: string;
  name: string;
  price: string;
  compareAtPrice?: string;
  image: string;
  imageAlt?: string;
  /** "Sale" | "New" | "Low stock" — text label, never colour alone. */
  badge?: string;
  stock?: StockState;
  onAddToCart?: () => void;
}

const STOCK_LABEL: Record<StockState, string> = {
  in: "موجود",
  low: "موجودی کم",
  out: "ناموجود",
};

export function ProductCardRef({
  href,
  name,
  price,
  compareAtPrice,
  image,
  imageAlt,
  badge,
  stock = "in",
  onAddToCart,
}: ProductCardRefProps) {
  const outOfStock = stock === "out";

  return (
    <article className="group relative isolate flex flex-col overflow-hidden rounded-card border border-border bg-card">
      {/* Media tile — decorative only, never steals the tap. */}
      <div className="pointer-events-none relative aspect-[4/5] w-full select-none overflow-hidden bg-muted">
        <img
          src={image}
          alt={imageAlt ?? name}
          loading="lazy"
          decoding="async"
          className="size-full object-cover transition-transform duration-150 ease-out group-hover:scale-[1.03] motion-reduce:transition-none"
        />
        {badge ? (
          <span className="absolute start-3 top-3 rounded-lg bg-warning-soft px-2 py-0.5 text-caption font-medium text-warning-foreground">
            {badge}
          </span>
        ) : null}
      </div>

      {/* Stretched link: one hit target for the whole media + text block. */}
      <a href={href} className="absolute inset-0 z-10 rounded-card" aria-label={name}>
        <span className="sr-only">{name}</span>
      </a>

      {/* Info footer. `mt-auto` keeps prices aligned across a row of unequal titles. */}
      <div className="flex flex-1 flex-col gap-1.5 p-3">
        <h3 className="line-clamp-2 text-card-title text-foreground">{name}</h3>

        <p className="text-caption text-muted-foreground">
          <span
            dir="ltr"
            className="inline-block tabular-nums [unicode-bidi:isolate]"
          >
            {STOCK_LABEL[stock]}
          </span>
        </p>

        <div className="mt-auto flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-body font-bold tabular-nums text-foreground">{price}</span>
          {compareAtPrice ? (
            <span className="text-caption tabular-nums text-muted-foreground line-through">
              {compareAtPrice}
            </span>
          ) : null}
        </div>

        {/* Action slot: z-20 beats the stretched link. 44px min height. */}
        <div className="relative z-20 mt-1">
          <button
            type="button"
            disabled={outOfStock}
            onClick={onAddToCart}
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-control bg-primary px-3 text-body font-semibold text-primary-foreground transition-transform duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground motion-reduce:transition-none"
          >
            {outOfStock ? "ناموجود" : "افزودن به سبد"}
          </button>
        </div>
      </div>
    </article>
  );
}

/* ---------------------------------------------------------------------------
 * Saleor reading notes (what to copy vs. what to drop)
 * ---------------------------------------------------------------------------
 * KEEP:
 *  - `article > media(aspect ratio, overflow-hidden, bg tile) > info` order.
 *  - Full-card link drawn as an absolute inset-0 sibling, NOT as a wrapper
 *    around the whole card (nested buttons inside an <a> are invalid HTML).
 *  - Badges inside the media tile with `pointer-events-none`.
 *  - `tabular-nums` + `line-through` muted compare-at price.
 * DROP:
 *  - aspect-[3/4] editorial ratio — this repo standardises on 4/5 (§6.8).
 *  - `bg-secondary` / `rounded-card` custom names — use bg-muted / rounded-card.
 *  - `left-3` / `md:group-hover` desktop-only affordances: mobile-first here.
 *  - Hover image swap: doubles image weight for a mobile WebView.
 * ------------------------------------------------------------------------- */
