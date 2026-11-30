/**
 * ADR-0004 §3.5 — category slug generator (UX-02).
 *
 * The slug is an opaque display key (`cat-` + 6 lowercase base36 characters). It is
 * generated on create only and never rendered (S-8). Retries happen **only** on the
 * server's `slug_taken` code, because retrying any other failure could create two
 * categories (S-3).
 */

export const CATEGORY_SLUG_PATTERN = /^cat-[a-z0-9]{6}$/;
export const CATEGORY_SLUG_PREFIX = 'cat-';
export const CATEGORY_SLUG_BODY_LENGTH = 6;
/** S-3: total attempts, not retries — the initial call plus two retries. */
export const MAX_SLUG_ATTEMPTS = 3;

/** S-1: lowercase base36 alphabet, in the order the draw indexes into it. */
const SLUG_BODY_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Random draws tried before the deterministic fallback (a constant `random` cannot spin). */
const UNIQUE_SLUG_DRAWS = 16;

export interface CategoryCreateBody {
  name: string;
  nameEn: string | null;
  slug: string;
  sortOrder: number;
  isActive: boolean;
}

export interface CreateCategoryWithGeneratedSlugArgs {
  name: string;
  nameEn: string | null;
  sortOrder: number;
  isActive: boolean;
  /**
   * Sends one create request with the generated slug.
   *
   * Resolve `{}` on success, resolve `{ code: 'slug_taken' }` for a handled duplicate,
   * and reject for anything that must surface unchanged (network, validation, forbidden).
   * A rejection carrying `code === 'slug_taken'` is treated as a duplicate too.
   */
  create: (body: CategoryCreateBody) => Promise<{ code?: string }>;
  /** S-2: injectable randomness, `Math.random` by default. */
  random?: () => number;
}

/**
 * S-1/S-2: draws `CATEGORY_SLUG_BODY_LENGTH` characters from the base36 alphabet.
 * `random` is treated as a `[0, 1)` uniform source; out-of-range draws are clamped so
 * a hostile or sloppy injector can never produce a character outside the alphabet.
 */
export function generateCategorySlug(random: () => number = Math.random): string {
  let body = '';
  for (let index = 0; index < CATEGORY_SLUG_BODY_LENGTH; index += 1) {
    const draw = random();
    const bounded = Number.isFinite(draw) ? Math.min(Math.max(draw, 0), 0.9999999999) : 0;
    body += SLUG_BODY_ALPHABET.charAt(Math.floor(bounded * SLUG_BODY_ALPHABET.length));
  }
  return `${CATEGORY_SLUG_PREFIX}${body}`;
}

/** S-3: `code === 'slug_taken'` is the only retryable failure. */
export function isCategorySlugTakenError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  return (error as { code?: unknown }).code === 'slug_taken';
}

/**
 * S-4: returns a slug that has not been attempted yet in this create operation.
 * If the injected `random` keeps producing duplicates, a deterministic base36 walk
 * guarantees progress instead of looping forever.
 */
function nextUniqueSlug(attempted: Set<string>, random: () => number): string {
  for (let draw = 0; draw < UNIQUE_SLUG_DRAWS; draw += 1) {
    const candidate = generateCategorySlug(random);
    if (!attempted.has(candidate)) {
      attempted.add(candidate);
      return candidate;
    }
  }

  for (let offset = 0; offset < SLUG_BODY_ALPHABET.length * 4; offset += 1) {
    const body = (attempted.size + offset)
      .toString(36)
      .padStart(CATEGORY_SLUG_BODY_LENGTH, '0')
      .slice(-CATEGORY_SLUG_BODY_LENGTH);
    const candidate = `${CATEGORY_SLUG_PREFIX}${body}`;
    if (!attempted.has(candidate)) {
      attempted.add(candidate);
      return candidate;
    }
  }

  throw new Error('Unable to generate a unique category slug');
}

/**
 * Creates a category with a freshly generated slug, retrying up to `MAX_SLUG_ATTEMPTS`
 * total attempts on `slug_taken` only. Any other failure propagates unchanged.
 */
export async function createCategoryWithGeneratedSlug({
  name,
  nameEn,
  sortOrder,
  isActive,
  create,
  random = Math.random,
}: CreateCategoryWithGeneratedSlugArgs): Promise<{ slug: string } | { exhausted: true }> {
  const attempted = new Set<string>();

  for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt += 1) {
    const slug = nextUniqueSlug(attempted, random);

    let result: { code?: string } | undefined;
    try {
      result = await create({ name, nameEn, slug, sortOrder, isActive });
    } catch (error) {
      if (!isCategorySlugTakenError(error)) {
        throw error;
      }
      continue;
    }

    if (result?.code === undefined) {
      return { slug };
    }

    if (!isCategorySlugTakenError(result)) {
      // A handled rejection that is not a collision must not be retried (S-3).
      const failure = new Error(result.code) as Error & { code?: string };
      failure.code = result.code;
      throw failure;
    }
  }

  return { exhausted: true };
}
