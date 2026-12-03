/**
 * REFERENCE ONLY — not part of the build.
 * Distilled from saleor/storefront (MIT): src/ui/components/cart/cart-drawer.tsx
 * next-intl / GraphQL / server actions removed; classes re-mapped to tokens.
 *
 * Structure kept: sheet header → free-shipping progress → scrollable line list
 * → pinned summary footer → trust row. Every price is tabular-nums.
 */
import { Minus, Plus, Trash2, X } from "lucide-react";

interface CartLineRef {
  id: string;
  name: string;
  variantLabel?: string;
  image: string;
  quantity: number;
  lineTotal: string;
  compareAtTotal?: string;
}

interface CartSummaryRefProps {
  lines: CartLineRef[];
  subtotal: string;
  total: string;
  freeShippingRemaining?: string;
  freeShippingProgress?: number; // 0–100
  onCheckout?: () => void;
  onClose?: () => void;
  onQuantityChange?: (id: string, quantity: number) => void;
  onRemove?: (id: string) => void;
}

export function CartSummaryRef({
  lines,
  subtotal,
  total,
  freeShippingRemaining,
  freeShippingProgress = 0,
  onCheckout,
  onClose,
  onQuantityChange,
  onRemove,
}: CartSummaryRefProps) {
  const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0);
  const qualified = !freeShippingRemaining;

  return (
    /* Bottom sheet on phones, side panel from md up. z-40 = overlay layer (§5). */
    <div className="fixed inset-0 z-40">
      {/* Scrim */}
      <button
        type="button"
        aria-label="بستن"
        onClick={onClose}
        className="absolute inset-0 bg-foreground/40"
      />

      <section
        role="dialog"
        aria-modal="true"
        aria-label="سبد خرید"
        className="absolute inset-x-0 bottom-0 flex max-h-[85dvh] flex-col rounded-t-card border border-border bg-card md:inset-y-0 md:inset-x-auto md:end-0 md:max-h-none md:w-[400px] md:rounded-none md:rounded-s-2xl"
      >
        {/* Header — 56px, matches the top app bar rhythm. */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4">
          <div className="flex items-center gap-2">
            <h2 className="text-section-title text-foreground">سبد خرید</h2>
            <span className="text-caption tabular-nums text-muted-foreground">({itemCount})</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex size-11 items-center justify-center rounded-control text-muted-foreground hover:bg-muted"
          >
            <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">بستن سبد</span>
          </button>
        </header>

        {/* Free-shipping progress: label + 6px bar, single source of truth. */}
        {lines.length > 0 && freeShippingRemaining ? (
          <div className="shrink-0 border-b border-border bg-muted/50 px-4 py-3">
            <p className="mb-2 text-caption text-foreground">
              {freeShippingRemaining} تا ارسال رایگان
            </p>
            <div className="h-1.5 overflow-hidden rounded-full bg-border">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-[250ms] ease-out motion-reduce:transition-none"
                style={{ width: `${Math.min(Math.max(freeShippingProgress, 0), 100)}%` }}
              />
            </div>
          </div>
        ) : null}

        {/* Line list — the only scrollable region. */}
        <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain">
          {lines.map((line) => (
            <li key={line.id} className="px-4 py-4">
              <div className="flex gap-3">
                <a
                  href="#"
                  className="relative size-20 shrink-0 overflow-hidden rounded-lg bg-muted"
                  aria-label={line.name}
                >
                  <img src={line.image} alt="" loading="lazy" className="size-full object-cover" />
                </a>

                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="line-clamp-1 text-card-title text-foreground">{line.name}</p>
                      {line.variantLabel ? (
                        <p className="mt-1 line-clamp-1 text-caption text-muted-foreground">
                          {line.variantLabel}
                        </p>
                      ) : null}
                    </div>
                    {/* 44px hit area even though the glyph is 16px. */}
                    <button
                      type="button"
                      onClick={() => onRemove?.(line.id)}
                      className="inline-flex size-11 shrink-0 items-center justify-center rounded-control text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      <span className="sr-only">حذف {line.name}</span>
                    </button>
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-3">
                    {/* Stepper: 44px tall container, 3 zones. */}
                    <div className="inline-flex h-11 items-center rounded-control border border-input">
                      <button
                        type="button"
                        disabled={line.quantity <= 1}
                        onClick={() => onQuantityChange?.(line.id, line.quantity - 1)}
                        className="inline-flex size-11 items-center justify-center text-foreground disabled:opacity-40"
                        aria-label="کاهش تعداد"
                      >
                        <Minus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <span className="w-8 text-center text-body tabular-nums text-foreground">
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onQuantityChange?.(line.id, line.quantity + 1)}
                        className="inline-flex size-11 items-center justify-center text-foreground"
                        aria-label="افزایش تعداد"
                      >
                        <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>

                    <div className="text-end">
                      <p className="text-body font-semibold tabular-nums text-foreground">
                        {line.lineTotal}
                      </p>
                      {line.compareAtTotal ? (
                        <p className="text-caption tabular-nums text-muted-foreground line-through">
                          {line.compareAtTotal}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>

        {/* Pinned footer: totals, CTA, trust. Never scrolls out of reach. */}
        {lines.length > 0 ? (
          <footer className="shrink-0 border-t border-border bg-card pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <dl className="space-y-2 px-4 py-3 text-body">
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">جمع سبد</dt>
                <dd className="tabular-nums text-foreground">{subtotal}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">ارسال</dt>
                <dd className="text-foreground">{qualified ? "رایگان" : "در مرحله پرداخت"}</dd>
              </div>
              <div className="flex items-center justify-between border-t border-border pt-2 text-card-title">
                <dt className="text-foreground">مبلغ قابل پرداخت</dt>
                <dd className="font-bold tabular-nums text-foreground">{total}</dd>
              </div>
            </dl>

            <div className="space-y-3 px-4 pb-3">
              <button
                type="button"
                onClick={onCheckout}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-control bg-primary text-input font-semibold text-primary-foreground transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none"
              >
                ادامه خرید
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-12 w-full items-center justify-center rounded-control border border-border bg-card text-body font-medium text-foreground"
              >
                ادامه خرید محصولات
              </button>
            </div>

            <div className="flex items-center justify-center gap-6 border-t border-border px-4 py-3 text-caption text-muted-foreground">
              <span>ارسال رایگان بالای سقف تعیین‌شده</span>
              <span>۷ روز بازگشت</span>
            </div>
          </footer>
        ) : null}
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Saleor reading notes
 * ---------------------------------------------------------------------------
 * KEEP:
 *  - Three-zone flex column: header (shrink-0) / list (flex-1 min-h-0
 *    overflow-y-auto) / footer (shrink-0). The min-h-0 is what actually makes
 *    the list scroll instead of pushing the CTA off-screen.
 *  - Free-shipping progress computed once and reused by the bar + shipping row.
 *  - `divide-y divide-border` instead of per-row borders.
 *  - Stepper is bordered, 44px; delete is ghost + destructive hover.
 * DROP:
 *  - `sheet.tsx` Radix import, `t("…")` i18n keys, `bumpChromeVersion`.
 *  - `px-6` (24px) — this repo's card gutter is 16px (§4).
 *  - `left/right`, `-mr-2` — logical `end-*`, `me-*` only.
 * ------------------------------------------------------------------------- */
