import { cn } from '@/shared/lib/cn';
import { Heart } from '@/shared/ui/icons';

/**
 * The wishlist heart — a 44 px round control that floats over the product photo's
 * end-top corner (v0.6.0 §1).
 *
 * It is deliberately a plain `<button>`, not a `Button`: the card's stretched
 * link owns the whole tile (`z-10`), so this control needs its own `z-30` wrapper
 * and `pointer-events` of its own. `preventDefault`/`stopPropagation` keep the
 * tap from opening the product underneath.
 *
 * Kept in its own module so the card does not pull the query layer in.
 */
export function FavoriteHeart({
  pressed,
  label,
  onToggle,
  className,
}: {
  pressed: boolean;
  label: string;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        'pointer-events-auto grid size-11 place-items-center rounded-full border border-border bg-card/90 text-foreground shadow-sm backdrop-blur-sm',
        'transition-transform duration-150 active:scale-95 motion-reduce:transform-none motion-reduce:transition-none',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
        pressed && 'text-destructive',
        className,
      )}
    >
      <Heart className="size-5" fill={pressed ? 'currentColor' : 'none'} aria-hidden="true" />
    </button>
  );
}
