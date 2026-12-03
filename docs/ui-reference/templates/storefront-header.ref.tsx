/**
 * REFERENCE ONLY — not part of the build.
 * Distilled from saleor/storefront (MIT):
 *   src/app/(storefront)/[locale]/[channel]/(main)/browse-header-frame.tsx
 *   src/ui/components/nav/components/mobile-menu.tsx
 *   src/ui/components/nav/components/search-bar.tsx
 *   src/ui/components/cart/cart-button.tsx
 * Next.js Suspense/Suspense-slot/server actions/next-intl removed.
 *
 * Structure kept: sticky bar → logo | inline search | actions (cart badge, menu).
 * The search collapses to an icon button below `md`, exactly opposite the
 * desktop nav — one row, never a second toolbar.
 */
import { Menu, Search, ShoppingBag } from "lucide-react";

interface StorefrontHeaderRefProps {
  shopName: string;
  cartCount: number;
  onOpenMenu?: () => void;
  onOpenCart?: () => void;
}

export function StorefrontHeaderRef({
  shopName,
  cartCount,
  onOpenMenu,
  onOpenCart,
}: StorefrontHeaderRefProps) {
  return (
    /* Sticky chrome = z-30 (§5). bg-card, 1px bottom border, h-14 (§4). */
    <header
      id="storefront-header"
      className="sticky top-0 z-30 border-b border-border bg-card"
    >
      <div className="mx-auto flex h-14 w-full max-w-md items-center justify-between gap-3 px-4 lg:max-w-5xl">
        {/* Logo / shop name. Text-only in the ref; swap for <img> or SVG. */}
        <a href="/" className="flex min-w-0 shrink-0 items-center gap-2">
          <span className="grid size-9 place-items-center rounded-lg bg-primary text-body font-bold text-primary-foreground">
            {shopName.slice(0, 1)}
          </span>
          <span className="truncate text-card-title text-foreground">{shopName}</span>
        </a>

        {/* Inline search — desktop only; 44px tall, rounded-control, muted fill. */}
        <form role="search" className="hidden min-w-0 flex-1 justify-center md:flex">
          <label className="relative block w-full max-w-sm">
            <span className="sr-only">جستجوی محصولات</span>
            <Search
              className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              type="search"
              name="q"
              placeholder="جستجو…"
              autoComplete="off"
              className="h-11 w-full rounded-control border border-transparent bg-muted ps-10 pe-4 text-input text-foreground transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            />
          </label>
        </form>

        {/* Actions: search (mobile) · cart · menu (mobile). All 44×44. */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="جستجو"
            className="inline-flex size-11 items-center justify-center rounded-control text-foreground transition-colors hover:bg-muted md:hidden"
          >
            <Search className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onOpenCart}
            aria-label={`سبد خرید، ${cartCount} کالا`}
            className="relative inline-flex size-11 items-center justify-center rounded-control text-foreground transition-colors hover:bg-muted"
          >
            <ShoppingBag className="size-5" strokeWidth={1.75} aria-hidden="true" />
            {cartCount > 0 ? (
              <span className="absolute -end-0.5 -top-0.5 grid size-4 place-items-center rounded-full bg-primary text-[10px] font-medium leading-none tabular-nums text-primary-foreground">
                {cartCount > 9 ? "9+" : cartCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="منو"
            className="inline-flex size-11 items-center justify-center rounded-control text-foreground transition-colors hover:bg-muted md:hidden"
          >
            <Menu className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}

/* ---------------------------------------------------------------------------
 * Saleor reading notes
 * ---------------------------------------------------------------------------
 * KEEP:
 *  - One flex row: logo (shrink-0) → search (flex-1, hidden md:flex) →
 *    actions (shrink-0). Search never wraps to a second line.
 *  - Cart badge absolutely positioned on the button, `9+` clamp, remount-keyed
 *    pop animation (not copied here — motion only in the real component).
 *  - Mobile menu trigger is a sheet opener, same 44px square as cart.
 * DROP:
 *  - Suspense-slot architecture (`HeaderNavSlot`, `HeaderActionsSlot`): SSR
 *    streaming concerns that do not apply to the Vite SPA.
 *  - `h-16` / `z-40` — this spec fixes the bar at h-14 and sticky chrome z-30.
 *  - `hover:bg-accent` / `rounded-md` — use hover:bg-muted / rounded-control.
 *  - `%` progress spinner in the cart badge: Telegram WebView already shows
 *    navigation feedback; keep the badge static.
 * ------------------------------------------------------------------------- */
